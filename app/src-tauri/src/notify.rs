//! Avisos de escritorio: qué merece interrumpir a la persona cuando no está mirando Excubia.
//! Solo lo que la necesita o lo que acaba (terminó, pide permiso, le falta algo, se detuvo, el juez
//! pide revisar); nunca el progreso.

use std::collections::{HashMap, HashSet};

use serde_json::Value;

/// Un aviso: la cabecera (qué pasó) y una línea de detalle. El título de la conversación lo pone quien avisa.
#[derive(Debug, PartialEq)]
pub struct Notice {
    pub head: &'static str,
    pub body: String,
}

/// Sigue los eventos de todas las conversaciones para saber qué decir al terminar un turno.
#[derive(Default)]
pub struct Notifier {
    /// Decisiones sin contestar por conversación (las que Alfred deja al terminar).
    decisions: HashMap<String, HashSet<String>>,
    /// Conversaciones cuyo turno ya avisó de un fallo: su «done» no se avisa otra vez.
    failed: HashSet<String>,
}

impl Notifier {
    pub fn notice(&mut self, e: &Value) -> Option<Notice> {
        let cid = e.get("conversationId").and_then(Value::as_str)?.to_owned();
        let text = |k: &str| e.get(k).and_then(Value::as_str).unwrap_or_default();
        let notice = |head, body: &str| Some(Notice { head, body: line(body) });
        match e.get("type").and_then(Value::as_str)? {
            "user" => {
                self.failed.remove(&cid);
                None
            }
            "decision" => {
                self.decisions.entry(cid).or_default().insert(text("id").to_owned());
                None
            }
            "decision_answered" => {
                if let Some(d) = self.decisions.get_mut(&cid) {
                    d.remove(text("id"));
                }
                None
            }
            "approval_request" => notice("Alfred pide permiso", text("summary")),
            "reminder" => notice("Recordatorio", text("texto")),
            // Tardar no es estar parado: el aviso tranquilo del vigía no merece una notificación.
            "problem" if e.get("stall").and_then(Value::as_bool) == Some(true) => None,
            // Corte pasajero: se avisa una vez (el primer intento) y Alfred sigue solo.
            "waiting_quota" if e.get("intento").and_then(Value::as_u64) == Some(1) => {
                notice("Alfred espera y seguirá solo", &format!("{}. Retoma el trabajo en cuanto vuelva.", text("porque")))
            }
            "problem" => notice("A Alfred le falta algo", text("que")),
            "engine_error" => {
                self.failed.insert(cid);
                let titulo = e.pointer("/error/titulo").and_then(Value::as_str).unwrap_or("Algo falló");
                notice("Alfred se detuvo", titulo)
            }
            "done" => {
                if self.failed.remove(&cid) {
                    return None;
                }
                let left = self.decisions.get(&cid).map_or(0, HashSet::len);
                let body = match left {
                    0 => Some(text("result")).filter(|r| !r.trim().is_empty()).map_or_else(|| "Listo.".to_owned(), line),
                    1 => "Te deja 1 decisión.".to_owned(),
                    n => format!("Te deja {n} decisiones."),
                };
                Some(Notice { head: "Alfred terminó", body })
            }
            // Alfred ya lo está corrigiendo: no hace falta la persona.
            "verdict" if e.get("arregla") == Some(&Value::Bool(true)) => None,
            "verdict" if text("veredicto") != "bien" && e.get("error") != Some(&Value::Bool(true)) => notice("El juez pide revisar", text("resumen")),
            _ => None,
        }
    }
}

/// La primera línea con texto, sin marcas de markdown y corta (un aviso no es para leer párrafos).
fn line(text: &str) -> String {
    let first = text.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or_default();
    let clean: String = first.trim_start_matches(['#', '-', '*', '>', ' ']).replace("**", "").replace('`', "");
    if clean.chars().count() > 140 {
        format!("{}…", clean.chars().take(139).collect::<String>().trim_end())
    } else {
        clean
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn ev(n: &mut Notifier, e: Value) -> Option<Notice> {
        let mut e = e;
        e["conversationId"] = json!("c1");
        n.notice(&e)
    }

    #[test]
    fn avisa_lo_que_necesita_a_la_persona_y_el_final() {
        let mut n = Notifier::default();
        assert_eq!(ev(&mut n, json!({ "type": "user", "text": "hola" })), None);
        assert_eq!(ev(&mut n, json!({ "type": "text", "text": "miro" })), None, "el progreso no se avisa");
        assert_eq!(ev(&mut n, json!({ "type": "tool", "name": "Read" })), None);
        let p = ev(&mut n, json!({ "type": "approval_request", "id": "a", "summary": "git push origin main" })).unwrap();
        assert_eq!((p.head, p.body.as_str()), ("Alfred pide permiso", "git push origin main"));
        let d = ev(&mut n, json!({ "type": "done", "result": "## Hecho\n\n**Listo**: tienda creada" })).unwrap();
        assert_eq!((d.head, d.body.as_str()), ("Alfred terminó", "Hecho"));
    }

    #[test]
    fn al_terminar_cuenta_las_decisiones_que_quedan() {
        let mut n = Notifier::default();
        ev(&mut n, json!({ "type": "decision", "id": "d1" }));
        ev(&mut n, json!({ "type": "decision", "id": "d2" }));
        ev(&mut n, json!({ "type": "decision", "id": "d2" }));
        assert_eq!(ev(&mut n, json!({ "type": "done" })).unwrap().body, "Te deja 2 decisiones.");
        ev(&mut n, json!({ "type": "decision_answered", "id": "d1" }));
        assert_eq!(ev(&mut n, json!({ "type": "done" })).unwrap().body, "Te deja 1 decisión.");
    }

    #[test]
    fn un_fallo_se_avisa_una_vez_y_el_juez_solo_si_pide_revisar() {
        let mut n = Notifier::default();
        let f = ev(&mut n, json!({ "type": "engine_error", "error": { "titulo": "Sin cuota" } })).unwrap();
        assert_eq!((f.head, f.body.as_str()), ("Alfred se detuvo", "Sin cuota"));
        assert_eq!(ev(&mut n, json!({ "type": "done" })), None);
        assert_eq!(ev(&mut n, json!({ "type": "done" })).unwrap().body, "Listo.");
        assert_eq!(ev(&mut n, json!({ "type": "verdict", "veredicto": "bien", "resumen": "ok" })), None);
        assert_eq!(ev(&mut n, json!({ "type": "verdict", "veredicto": "mal", "resumen": "x", "error": true })), None, "el juez que falló no es un veredicto");
        assert_eq!(ev(&mut n, json!({ "type": "verdict", "veredicto": "mal", "resumen": "x", "arregla": true })), None, "Alfred ya lo corrige");
        assert_eq!(ev(&mut n, json!({ "type": "verdict", "veredicto": "revisar", "resumen": "Falta probar el carrito" })).unwrap().body, "Falta probar el carrito");
        assert_eq!(n.notice(&json!({ "type": "done" })), None, "sin conversación no hay aviso");
    }

    #[test]
    fn tardar_o_esperar_cuota_no_es_detenerse() {
        let mut n = Notifier::default();
        assert_eq!(ev(&mut n, json!({ "type": "problem", "que": "El proveedor está tardando", "stall": true })), None);
        let w = ev(&mut n, json!({ "type": "waiting_quota", "porque": "El motor llegó a su límite de uso", "intento": 1 })).unwrap();
        assert_eq!((w.head, w.body.as_str()), ("Alfred espera y seguirá solo", "El motor llegó a su límite de uso. Retoma el trabajo en cuanto vuelva."));
        assert_eq!(ev(&mut n, json!({ "type": "waiting_quota", "porque": "x", "intento": 2 })), None, "solo el primer aviso");
    }

    #[test]
    fn un_recordatorio_se_avisa_aunque_no_haya_turno() {
        let mut n = Notifier::default();
        let r = ev(&mut n, json!({ "type": "reminder", "texto": "Enviar la bitácora 10", "mensaje": "⏰ …" })).unwrap();
        assert_eq!((r.head, r.body.as_str()), ("Recordatorio", "Enviar la bitácora 10"));
    }

    #[test]
    fn linea_corta() {
        assert_eq!(line(&"a".repeat(200)).chars().count(), 140);
        assert_eq!(line("\n\n- `npm test` pasa"), "npm test pasa");
    }
}
