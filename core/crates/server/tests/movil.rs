//! De punta a punta como lo haría el móvil: TLS fijado por huella, emparejado PAKE atado al canal,
//! peticiones firmadas con P-256, conversación en directo por SSE y una tarjeta aprobada.

use std::sync::Arc;
use std::time::Duration;

use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use excubia_pake::{Code, Role, Session};
use excubia_pin::{client_config, PakeLink, PinSet};
use excubia_server::{start, Hub};
use p256::ecdsa::signature::Signer;
use p256::ecdsa::{DerSignature, SigningKey};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio_rustls::client::TlsStream;
use tokio_rustls::rustls::pki_types::ServerName;
use tokio_rustls::TlsConnector;

async fn connect(link: &PakeLink) -> TlsStream<TcpStream> {
    let config = client_config(PinSet::new(link.host, None)).expect("client config");
    let tcp = TcpStream::connect(link.addresses[0]).await.expect("tcp");
    TlsConnector::from(Arc::new(config))
        .connect(ServerName::try_from("excubia").unwrap(), tcp)
        .await
        .expect("tls")
}

fn binding(tls: &TlsStream<TcpStream>) -> [u8; 32] {
    let mut out = [0u8; 32];
    tls.get_ref().1.export_keying_material(&mut out, b"EXPORTER-Channel-Binding", None).expect("exporter");
    out
}

/// HTTP/1.1 mínimo con keep-alive (el emparejado necesita las dos peticiones en la misma conexión).
async fn request(tls: &mut TlsStream<TcpStream>, method: &str, path: &str, headers: &[(String, String)], body: &[u8]) -> (u16, Value) {
    let mut req = format!("{method} {path} HTTP/1.1\r\nhost: excubia\r\ncontent-length: {}\r\n", body.len());
    for (k, v) in headers {
        req.push_str(&format!("{k}: {v}\r\n"));
    }
    req.push_str("content-type: application/json\r\n\r\n");
    tls.write_all(req.as_bytes()).await.unwrap();
    tls.write_all(body).await.unwrap();
    let mut buf = Vec::new();
    let mut byte = [0u8; 1];
    while !buf.ends_with(b"\r\n\r\n") {
        tls.read_exact(&mut byte).await.unwrap();
        buf.push(byte[0]);
    }
    let head = String::from_utf8(buf).unwrap();
    let status: u16 = head[9..12].parse().unwrap();
    let len = head
        .lines()
        .find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length: ").map(|v| v.trim().parse::<usize>().unwrap()))
        .unwrap_or(0);
    let mut body = vec![0u8; len];
    tls.read_exact(&mut body).await.unwrap();
    (status, serde_json::from_slice(&body).unwrap_or(Value::Null))
}

fn signed(key: &SigningKey, device: &str, method: &str, target: &str, body: &[u8]) -> Vec<(String, String)> {
    let ts = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs().to_string();
    let nonce = STANDARD.encode(rand_bytes());
    let text = format!("{method}\n{target}\n{}\n{ts}\n{nonce}\n", hex::encode(Sha256::digest(body)));
    let sig: DerSignature = key.sign(text.as_bytes());
    vec![
        ("X-Excubia-Device".into(), device.into()),
        ("X-Excubia-Timestamp".into(), ts),
        ("X-Excubia-Nonce".into(), nonce),
        ("X-Excubia-Signature".into(), STANDARD.encode(sig.as_bytes())),
    ]
}

fn rand_bytes() -> [u8; 16] {
    let mut b = [0u8; 16];
    rand_core::RngCore::fill_bytes(&mut rand_core::OsRng, &mut b);
    b
}

#[tokio::test(flavor = "multi_thread")]
async fn pair_watch_and_approve_from_the_phone() {
    let dir = std::env::temp_dir().join(format!("excubia-server-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let (hub, mut to_agent) = Hub::new();
    let hub = Arc::new(hub);
    let server = start(dir.clone(), "127.0.0.1:0".parse().unwrap(), hub.clone()).await.expect("start");

    // El escritorio muestra el QR; el móvil lo lee.
    let offer = server.arm_pairing().expect("arm");
    let mut link = PakeLink::parse(&offer.uri).expect("link");
    link.addresses = vec![format!("127.0.0.1:{}", server.port).parse().unwrap()];

    // Emparejar en una sola conexión TLS.
    let key = loop {
        let mut seed = [0u8; 32];
        rand_core::RngCore::fill_bytes(&mut rand_core::OsRng, &mut seed);
        if let Ok(k) = SigningKey::from_slice(&seed) {
            break k;
        }
    };
    let pubkey = key.verifying_key().to_sec1_point(false).as_bytes().to_vec();
    let mut tls = connect(&link).await;
    let bind = binding(&tls);
    let code = Code::parse(&link.code).unwrap();
    let (session, msg) = Session::start(Role::Device, &code, &hex::encode(link.host.as_bytes()), &pubkey).unwrap();
    let body = json!({ "device_pubkey": STANDARD.encode(&pubkey), "message": STANDARD.encode(msg), "label": "Pixel de prueba" }).to_string();
    let (status, answer) = request(&mut tls, "POST", "/v1/pair/pake/start", &[], body.as_bytes()).await;
    assert_eq!(status, 200, "{answer}");
    let session_key = session.finish(&STANDARD.decode(answer["message"].as_str().unwrap()).unwrap()).unwrap();
    let host_tag = STANDARD.decode(answer["tag"].as_str().unwrap()).unwrap();
    session_key.verify_confirm(Role::Host, &bind, link.host.as_bytes(), &host_tag).expect("el PC es quien dice el QR");
    let tag = session_key.confirm_tag(Role::Device, &bind, link.host.as_bytes()).unwrap();
    let body = json!({ "tag": STANDARD.encode(tag) }).to_string();
    let (status, answer) = request(&mut tls, "POST", "/v1/pair/pake/finish", &[], body.as_bytes()).await;
    assert_eq!(status, 200, "{answer}");
    let device = answer["device_id"].as_str().unwrap().to_owned();
    assert!(answer["recovery_code"].as_str().is_some_and(|c| !c.is_empty()));
    assert_eq!(server.devices().len(), 1);

    // Sin firma no hay nada; con firma, el móvil sigue una conversación que empezó en el escritorio.
    let (status, _) = request(&mut tls, "GET", "/v1/state", &[], b"").await;
    assert_eq!(status, 401);
    let first = hub.prompt("hola", None, Some("D:\\proyecto"), "escritorio").unwrap();
    let _ = to_agent.recv().await;
    hub.publish(json!({ "type": "done", "conversationId": first }));
    let body = json!({ "text": "sube los cambios", "conversationId": first }).to_string();
    let (status, _) = request(&mut tls, "POST", "/v1/messages", &signed(&key, &device, "POST", "/v1/messages", body.as_bytes()), body.as_bytes()).await;
    assert_eq!(status, 202);
    let prompt = to_agent.recv().await.unwrap();
    assert_eq!((prompt["folder"].clone(), prompt["conversationId"].clone()), (json!("D:\\proyecto"), json!(first)));

    // Una conversación nueva desde el móvil: solo en una carpeta concedida.
    let body = json!({ "text": "otra cosa", "folder": "C:\\Windows" }).to_string();
    let (status, _) = request(&mut tls, "POST", "/v1/messages", &signed(&key, &device, "POST", "/v1/messages", body.as_bytes()), body.as_bytes()).await;
    assert_eq!(status, 403);
    hub.publish(json!({ "type": "grants", "grants": [{ "folder": "D:\\otro", "rules": [] }] }));
    let body = json!({ "text": "otra cosa", "folder": "D:\\otro" }).to_string();
    let (status, answer) = request(&mut tls, "POST", "/v1/messages", &signed(&key, &device, "POST", "/v1/messages", body.as_bytes()), body.as_bytes()).await;
    assert_eq!(status, 202);
    let second = answer["conversationId"].as_str().expect("id de la conversación nueva").to_owned();
    assert_ne!(second, first, "la primera sigue trabajando y la nueva va en paralelo");
    assert_eq!(to_agent.recv().await.unwrap()["folder"], json!("D:\\otro"));

    // Llega una tarjeta; el móvil la ve en directo, sabe de qué conversación es y la aprueba; una segunda
    // respuesta ya no vale.
    let mut sse = connect(&link).await;
    let head = format!(
        "GET /v1/events HTTP/1.1\r\nhost: excubia\r\n{}\r\n",
        signed(&key, &device, "GET", "/v1/events", b"").iter().map(|(k, v)| format!("{k}: {v}\r\n")).collect::<String>()
    );
    sse.write_all(head.as_bytes()).await.unwrap();
    // Conectado cuando llega lo primero (las carpetas concedidas); el canal no repite el pasado.
    let mut seen = String::new();
    let mut chunk = [0u8; 4096];
    while !seen.contains("grants") {
        let n = tokio::time::timeout(Duration::from_secs(5), sse.read(&mut chunk)).await.expect("conexión a tiempo").unwrap();
        seen.push_str(&String::from_utf8_lossy(&chunk[..n]));
    }
    hub.publish(json!({ "type": "approval_request", "id": "a1", "tool": "Bash", "summary": "git push", "reason": "sube", "canAlways": true, "conversationId": second }));
    while !seen.contains("approval_request") {
        let n = tokio::time::timeout(Duration::from_secs(5), sse.read(&mut chunk)).await.expect("sse a tiempo").unwrap();
        seen.push_str(&String::from_utf8_lossy(&chunk[..n]));
    }
    assert!(seen.contains(&second), "la tarjeta dice de qué conversación es");
    let (status, list) = request(&mut tls, "GET", "/v1/conversations", &signed(&key, &device, "GET", "/v1/conversations", b""), b"").await;
    assert_eq!(status, 200);
    assert_eq!(list["conversations"].as_array().map(Vec::len), Some(2));

    let body = json!({ "allow": true }).to_string();
    let path = "/v1/approvals/a1";
    let (status, _) = request(&mut tls, "POST", path, &signed(&key, &device, "POST", path, body.as_bytes()), body.as_bytes()).await;
    assert_eq!(status, 204);
    assert_eq!(to_agent.recv().await.unwrap(), json!({ "type": "approval", "id": "a1", "allow": true, "always": false }));
    let (status, _) = request(&mut tls, "POST", path, &signed(&key, &device, "POST", path, body.as_bytes()), body.as_bytes()).await;
    assert_eq!(status, 409);

    // La pantalla del PC: apagada de fábrica; encendida en el PC, llega por la conexión firmada y se confirma.
    struct Eye;
    impl excubia_server::screen::ScreenSource for Eye {
        fn monitors(&self) -> Vec<excubia_server::screen::Monitor> {
            vec![excubia_server::screen::Monitor { id: 7, name: "Principal".into(), width: 1920, height: 1080, primary: true }]
        }
        fn shot(&self, monitor: u32, width: u32, last: Option<u64>) -> Result<Option<excubia_server::screen::Shot>, excubia_server::screen::ShotError> {
            assert_eq!((monitor, width), (7, 1280));
            Ok(Some(excubia_server::screen::Shot { key: last.unwrap_or(0) + 1, jpeg: vec![0xFF, 0xD8] }))
        }
        fn show_notice(&self, who: &str) -> bool {
            who == "Pixel de prueba"
        }
        fn hide_notice(&self) {}
    }
    hub.screen().install(Arc::new(Eye), dir.join("pantalla.txt"));
    let live = "/v1/screen/live?monitor=7&width=1280";
    assert_eq!(request(&mut tls, "GET", "/v1/screen", &[], b"").await.0, 401);
    let (_, info) = request(&mut tls, "GET", "/v1/screen", &signed(&key, &device, "GET", "/v1/screen", b""), b"").await;
    assert_eq!(info, json!({ "on": false, "monitors": [] }));
    assert_eq!(request(&mut tls, "GET", live, &signed(&key, &device, "GET", live, b""), b"").await.0, 409);
    hub.screen().set_on(true).unwrap();
    let mut eye = connect(&link).await;
    let head = format!(
        "GET {live} HTTP/1.1\r\nhost: excubia\r\n{}\r\n",
        signed(&key, &device, "GET", live, b"").iter().map(|(k, v)| format!("{k}: {v}\r\n")).collect::<String>()
    );
    eye.write_all(head.as_bytes()).await.unwrap();
    let mut seen = String::new();
    while !seen.contains("\"n\":3") {
        let n = tokio::time::timeout(Duration::from_secs(5), eye.read(&mut chunk)).await.expect("imagen a tiempo").unwrap();
        seen.push_str(&String::from_utf8_lossy(&chunk[..n]));
    }
    assert!(seen.contains("/9g="), "{seen}");
    let token = seen.split("\"token\":\"").nth(1).unwrap().split('"').next().unwrap().to_owned();
    assert_eq!(request(&mut tls, "POST", "/v1/screen/ack/inventado/3", &[], b"").await.0, 410);
    assert_eq!(request(&mut tls, "POST", &format!("/v1/screen/ack/{token}/3"), &[], b"").await.0, 204);
    hub.screen().set_on(false).unwrap();
    while !seen.contains("cortado") {
        let n = tokio::time::timeout(Duration::from_secs(5), eye.read(&mut chunk)).await.expect("corte a tiempo").unwrap();
        seen.push_str(&String::from_utf8_lossy(&chunk[..n]));
    }

    // Un adjunto desde el móvil: se guarda en el PC y vuelve su ruta; una «imagen» falsa se rechaza.
    let png = [0x89u8, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3];
    use base64::Engine;
    let body = json!({ "name": "foto.png", "data": base64::engine::general_purpose::STANDARD.encode(png) }).to_string();
    let path = "/v1/attachments";
    let (status, saved) = request(&mut tls, "POST", path, &signed(&key, &device, "POST", path, body.as_bytes()), body.as_bytes()).await;
    assert_eq!(status, 201);
    assert_eq!(std::fs::read(saved["path"].as_str().unwrap()).unwrap(), png);
    let body = json!({ "name": "foto.png", "data": base64::engine::general_purpose::STANDARD.encode(b"no soy png") }).to_string();
    let (status, _) = request(&mut tls, "POST", path, &signed(&key, &device, "POST", path, body.as_bytes()), body.as_bytes()).await;
    assert_eq!(status, 422);

    // Retirar un permiso permanente: solo firmado, y llega al agente tal cual.
    let body = json!({ "folder": "D:\\p", "rule": "Bash:push" }).to_string();
    let path = "/v1/rules/remove";
    // En otra conexión: al rechazarla sin leer el cuerpo, el servidor puede cerrarla.
    let (status, _) = request(&mut connect(&link).await, "POST", path, &[], body.as_bytes()).await;
    assert_eq!(status, 401);
    let (status, _) = request(&mut tls, "POST", path, &signed(&key, &device, "POST", path, body.as_bytes()), body.as_bytes()).await;
    assert_eq!(status, 204);
    assert_eq!(to_agent.recv().await.unwrap(), json!({ "type": "remove_rule", "folder": "D:\\p", "rule": "Bash:push" }));

    // Revocado, deja de entrar.
    assert!(server.revoke(&device).unwrap());
    let (status, _) = request(&mut tls, "GET", "/v1/state", &signed(&key, &device, "GET", "/v1/state", b""), b"").await;
    assert_eq!(status, 401);
    let _ = std::fs::remove_dir_all(&dir);
}
