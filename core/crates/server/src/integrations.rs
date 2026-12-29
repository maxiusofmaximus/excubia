//! Integraciones: servidores MCP oficiales que Alfred puede usar. El catálogo es fijo y revisado a mano
//! (dirección oficial, modo solo lectura cuando el proveedor lo tiene); la persona solo activa y pone su clave.
//! Las claves nunca pasan por aquí en claro hacia la pantalla: solo se dice si hay una.

use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap};
use std::sync::OnceLock;

const CATALOG: &str = include_str!("integraciones.json");

/// Se lee una vez: la pantalla lo consulta por cada integración.
pub fn catalog() -> &'static [Value] {
    static READ: OnceLock<Vec<Value>> = OnceLock::new();
    READ.get_or_init(|| serde_json::from_str(CATALOG).unwrap_or_default())
}

pub fn exists(id: &str) -> bool {
    catalog().iter().any(|i| i["id"] == id)
}

fn needs_key(i: &Value) -> bool {
    i["clave"]["necesaria"] == true
}

/// Lo que ve la persona: el catálogo con si está activa, si tiene clave y cómo fue la última conexión.
pub fn view(on: &BTreeSet<String>, has_key: impl Fn(&str) -> bool, status: &HashMap<String, String>) -> Vec<Value> {
    catalog()
        .iter()
        .cloned()
        .map(|mut i| {
            let id = i["id"].as_str().unwrap_or_default().to_owned();
            let key = has_key(&id);
            i["activa"] = json!(on.contains(&id));
            i["conClave"] = json!(key);
            i["faltaClave"] = json!(needs_key(&i) && !key);
            if let Some(s) = status.get(&id) {
                i["estado"] = json!(s);
            }
            i
        })
        .collect()
}

/// Lo que viaja al agente en cada turno: dirección, cabeceras (con la clave) y qué herramientas son de solo
/// lectura. Las que piden clave y no la tienen no van: fallarían en cada turno. Si la ficha tiene «cambios», va además una
/// segunda conexión «{id}_cambios» con la misma clave: leer sigue por la de solo lectura y cambiar algo pasa por tarjeta.
pub fn for_agent(on: &BTreeSet<String>, key: impl Fn(&str) -> Option<String>) -> Vec<Value> {
    catalog()
        .iter()
        // Las de voz (sin servidor de herramientas) las usa Excubia, no Alfred.
        .filter(|i| i["url"].is_string() && i["id"].as_str().is_some_and(|id| on.contains(id)))
        .cloned()
        .flat_map(|i| {
            let changes = i["cambios"].is_object().then(|| {
                let mut c = i.clone();
                for k in ["url", "cabeceras", "libres"] {
                    c[k] = i["cambios"][k].clone();
                }
                c["lectura"] = json!(false);
                (c, "_cambios")
            });
            [Some((i, "")), changes]
        })
        .flatten()
        .filter_map(|(i, suffix)| {
            let id = i["id"].as_str()?.to_owned();
            let mut headers = i["cabeceras"].as_object().cloned().unwrap_or_default();
            match key(&id).filter(|k| !k.trim().is_empty()) {
                Some(k) => {
                    let name = i["clave"]["cabecera"].as_str()?;
                    let value = i["clave"]["formato"].as_str().unwrap_or("{}").replace("{}", k.trim());
                    headers.insert(name.to_owned(), json!(value));
                }
                None if needs_key(&i) => return None,
                None => {}
            }
            Some(json!({ "id": format!("{id}{suffix}"), "url": i["url"], "headers": headers, "lectura": i["lectura"] == true, "renueva": i["clave"]["tipo"].is_string(), "libres": i.get("libres").cloned().unwrap_or(json!([])) }))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn on(ids: &[&str]) -> BTreeSet<String> {
        ids.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn el_catalogo_se_lee_y_cada_una_tiene_lo_necesario() {
        let c = catalog();
        assert!(c.len() >= 4);
        for i in c {
            assert!(i["voz"] == true || i["url"].as_str().is_some_and(|u| u.starts_with("https://") || u.starts_with("excubia://")), "{i}");
            assert!(i["nombre"].is_string() && i["que"].is_string() && i["detalle"].is_string(), "{i}");
        }
    }

    #[test]
    fn la_clave_de_voz_no_viaja_al_agente() {
        assert!(exists("elevenlabs"));
        assert!(for_agent(&on(&["elevenlabs"]), |_| Some("sk_x".to_owned())).is_empty());
    }

    #[test]
    fn solo_viajan_las_activas_y_las_que_piden_clave_solo_con_clave() {
        let keys = |id: &str| (id == "supabase").then(|| "sbp_x".to_owned());
        let sent = for_agent(&on(&["context7", "github", "supabase"]), keys);
        let ids: Vec<_> = sent.iter().map(|i| i["id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["context7", "supabase", "supabase_cambios"], "github sin clave no va; huggingface no está activa");
        assert_eq!(sent[1]["headers"]["Authorization"], "Bearer sbp_x");
        assert!(sent[1]["url"].as_str().unwrap().contains("read_only=true"));
        assert!(sent[0]["headers"].as_object().unwrap().is_empty(), "context7 sin clave va sin cabeceras");
    }

    #[test]
    fn github_lee_en_solo_lectura_y_cambia_por_otra_conexion() {
        let sent = for_agent(&on(&["github"]), |_| Some(" github_pat_y ".into()));
        assert_eq!(sent[0]["headers"]["X-MCP-Readonly"], "true");
        assert_eq!(sent[0]["headers"]["Authorization"], "Bearer github_pat_y");
        assert_eq!(sent[0]["lectura"], true);
        assert_eq!((sent[1]["id"].clone(), sent[1]["lectura"].clone(), sent[1]["libres"].clone()), (json!("github_cambios"), json!(false), json!([])));
        assert!(sent[1]["headers"].get("X-MCP-Readonly").is_none());
        assert!(!sent[1]["headers"]["X-MCP-Tools"].as_str().unwrap().contains("delete_repository"), "borrar un repositorio, a mano");
    }

    #[test]
    fn vercel_y_aws_no_dejan_libre_nada_que_cambie_o_enseñe_secretos() {
        let sent = for_agent(&on(&["vercel", "aws"]), |_| Some("t".into()));
        assert_eq!(sent.len(), 2);
        for i in &sent {
            assert_eq!((i["lectura"].clone(), i["renueva"].clone()), (json!(false), json!(true)));
            for t in i["libres"].as_array().unwrap() {
                let t = t.as_str().unwrap();
                assert!(!["env", "script", "presigned", "token", "access"].iter().any(|w| t.contains(w)), "{t}");
            }
        }
    }

    #[test]
    fn la_pantalla_nunca_ve_la_clave() {
        let v = view(&on(&["github"]), |id| id == "github", &HashMap::from([("github".into(), "failed".into())]));
        let gh = v.iter().find(|i| i["id"] == "github").unwrap();
        assert_eq!((gh["activa"].clone(), gh["conClave"].clone(), gh["faltaClave"].clone(), gh["estado"].clone()), (json!(true), json!(true), json!(false), json!("failed")));
        let sb = v.iter().find(|i| i["id"] == "supabase").unwrap();
        assert_eq!(sb["faltaClave"], true);
        assert!(!serde_json::to_string(&v).unwrap().contains("Bearer github"), "sin claves en lo que se muestra");
    }
}
