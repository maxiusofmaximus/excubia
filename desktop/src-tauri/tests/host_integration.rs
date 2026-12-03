//! Real integration: the compiled core daemon, a fake agent of the core, an
//! automatic pairing, a response, and the supervisor restarting a killed child.
//!
//! Skips (without failing) when the binaries are not built: run
//! `scripts/build-host.ps1` and build `excubia-test-support` first.

mod common;

use std::time::Duration;

use common::{fake_agent_binary, run_cli, start_host};
use excubia_desktop::app_state::pair_code_from;
use excubia_desktop_core::identity::DeviceIdentity;
use excubia_desktop_core::HostClient;

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_real_host_pairs_answers_and_survives_a_kill() {
    let Some(fake_agent) = fake_agent_binary() else {
        eprintln!("saltado: falta fake-agent.exe del núcleo");
        return;
    };
    let data_dir = std::env::temp_dir().join(format!("hn-host-it-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data_dir);
    let Some(mut host) = start_host(
        data_dir,
        vec![format!("{} --delay-ms 300", fake_agent.display())],
    )
    .await
    else {
        eprintln!("saltado: falta el binario del núcleo (scripts/build-host.ps1)");
        return;
    };

    // Automatic pairing: mint a code with the CLI and pair the real client.
    let identity = DeviceIdentity::generate("dev-integration", "integration");
    let code = pair_code_from(&run_cli(&host.binary, &host.data_dir, &["pair-code"])).unwrap();
    let response = excubia_desktop_core::client::pair_device(
        &host.url(),
        &excubia_desktop_core::Transport::Plain,
        "p256",
        &identity.public_key_b64(),
        "integration",
        &code,
    )
    .await
    .expect("el emparejado contra el host real debe funcionar");
    for permission in ["read_state", "respond"] {
        run_cli(
            &host.binary,
            &host.data_dir,
            &[
                "devices",
                "grant",
                &response.device_id,
                "--permission",
                permission,
            ],
        );
    }

    // The fake agent must show up in the state.
    let mut identity = identity;
    identity.set_device_id(response.device_id.clone());
    let client = HostClient::new(&host.url(), identity).unwrap();
    let mut pane_id = None;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    while tokio::time::Instant::now() < deadline && pane_id.is_none() {
        if let Ok(state) = client.state().await {
            pane_id = state.agents.first().map(|agent| agent.pane_id.clone());
        }
        if pane_id.is_none() {
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    }
    let pane_id = pane_id.expect("el agente falso debe aparecer en el estado");

    // And answering it must reach the core.
    client
        .respond(&pane_id, "hola desde la integración")
        .await
        .expect("responder contra el host real debe funcionar");

    // Kill the child: the supervisor must bring it back (new port, same data).
    let old_port = host.port;
    let killed = std::process::Command::new("taskkill")
        .args(["/PID", &host.pid.to_string(), "/F"])
        .status()
        .expect("taskkill debe ejecutarse");
    assert!(killed.success());
    let (new_port, _) = host.next_ready().await;
    assert_ne!(
        new_port, old_port,
        "el reinicio debe escuchar en un puerto nuevo"
    );

    host.stop().await;
}

/// A clean Windows has no CLI an agent can run. The real host says so before the first message, in the
/// shape the app reads, so the first screen can tell the person what to install (alpha.15, B1).
#[test]
fn the_real_host_reports_no_program_on_a_clean_path() {
    let Some(binary) = common::host_binary() else {
        eprintln!("saltado: falta el binario del núcleo (scripts/build-host.ps1)");
        return;
    };
    let data_dir = std::env::temp_dir().join(format!("hn-engines-it-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data_dir);
    let empty = data_dir.join("empty-path");
    std::fs::create_dir_all(&empty).expect("carpeta vacía");
    let system_root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".to_string());

    let output = std::process::Command::new(&binary)
        .arg("engines")
        .arg("--data-dir")
        .arg(&data_dir)
        .env("PATH", format!("{};{system_root}\\System32", empty.display()))
        // The standard install folders of Claude Code and OpenCode Desktop count as «installed» too.
        .env("USERPROFILE", &empty)
        .env("LOCALAPPDATA", &empty)
        .output()
        .expect("el host debe ejecutarse");
    assert!(
        output.status.success(),
        "engines falló: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let check = excubia_desktop::engine_commands::parse_engine_check(&String::from_utf8_lossy(
        &output.stdout,
    ))
    .expect("la respuesta del host se lee");
    assert!(!check.available, "{check:?}");
    assert!(check.found.is_empty(), "{check:?}");
    let _ = std::fs::remove_dir_all(&data_dir);
}

/// alpha.16 B1: Claude Code's native installer puts `claude.exe` in `%USERPROFILE%\.local\bin`, which a
/// new PC does not have on PATH. The host finds it there and says so.
#[test]
fn the_real_host_finds_claude_in_the_native_install_folder() {
    let Some(binary) = common::host_binary() else {
        eprintln!("saltado: falta el binario del núcleo (scripts/build-host.ps1)");
        return;
    };
    let data_dir = std::env::temp_dir().join(format!("hn-engines-home-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&data_dir);
    let empty = data_dir.join("empty-path");
    let home = data_dir.join("home");
    let bin = home.join(".local").join("bin");
    std::fs::create_dir_all(&empty).expect("carpeta vacía");
    std::fs::create_dir_all(&bin).expect("carpeta del instalador");
    let source = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("tooling")
        .join("fake-claude.rs");
    let built = std::process::Command::new("rustc")
        .args(["--edition", "2021", "-O"])
        .arg(&source)
        .arg("-o")
        .arg(bin.join("claude.exe"))
        .status();
    if !built.is_ok_and(|status| status.success()) {
        eprintln!("saltado: no hay rustc para compilar el claude de prueba");
        return;
    }
    let system_root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".to_string());
    let output = std::process::Command::new(&binary)
        .arg("engines")
        .arg("--data-dir")
        .arg(&data_dir)
        .env("PATH", format!("{};{system_root}\\System32", empty.display()))
        .env("USERPROFILE", &home)
        .env("LOCALAPPDATA", &empty)
        .output()
        .expect("el host debe ejecutarse");
    let check = excubia_desktop::engine_commands::parse_engine_check(&String::from_utf8_lossy(
        &output.stdout,
    ))
    .expect("la respuesta del host se lee");
    assert!(
        check.found.iter().any(|engine| engine.name == "claude"),
        "{check:?}"
    );
    let _ = std::fs::remove_dir_all(&data_dir);
}
