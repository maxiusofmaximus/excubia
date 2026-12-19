// TLA-ts sobre el reductor REAL de la conversación (app/src/lib/session.ts), con los órdenes de eventos que el hub
// y el agente pueden producir de verdad: el verificador los prueba todos, no solo los que se nos ocurren en las
// pruebas. Reglas del hub y del agente que el modelo respeta (core/crates/server/src/hub.rs, agent/src/main.ts):
// - Un mensaje mientras un turno está abierto no abre otro: queda en cola («queued») hasta que termine.
// - Al terminar el turno («done») o cerrarse el agente, las tarjetas pendientes caducan (approval_answered).
// - Un fallo del motor (engine_error) siempre va seguido de «done».
// - Una tarjeta solo se responde mientras está pendiente (la segunda respuesta, del PC o del móvil, se rechaza).
import { initialSession, reduce, type Session } from "../app/src/lib/session.ts";

let s: Session = initialSession;
/** El hub tiene un turno abierto en esta conversación. */
let trabajando = false;

type Id = "a" | "b";

const terminar = () => {
  s = reduce(s, { type: "done" });
  for (const a of s.approvals) s = reduce(s, { type: "approval_answered", id: a.id, allow: false, origin: "caducada" });
  trabajando = false;
};

/** La persona escribe (desde el PC o el móvil). */
export const escribe = () => {
  if (trabajando) s = reduce(s, { type: "queued", text: "y otra cosa" });
  else {
    s = reduce(s, { type: "user", text: "hola" });
    trabajando = true;
  }
};

export const alfredEscribe = () => {
  if (!trabajando) return;
  s = reduce(s, { type: "text", text: "miro" });
};

export const pidePermiso = (id: Id) => {
  if (!trabajando || s.approvals.some((a) => a.id === id)) return;
  s = reduce(s, { type: "approval_request", id, tool: "Bash", summary: "git push", reason: "", canAlways: id === "b" });
};

export const responde = (id: Id, permite: boolean) => {
  if (!s.approvals.some((a) => a.id === id)) return;
  s = reduce(s, { type: "approval_answered", id, allow: permite });
};

export const faltaAlgo = () => {
  if (!trabajando) return;
  s = reduce(s, { type: "problem", que: "la clave", porque: "para entrar" });
};

export const termina = () => {
  if (!trabajando) return;
  terminar();
};

export const falla = () => {
  if (!trabajando) return;
  s = reduce(s, { type: "engine_error", error: { kind: "motor", titulo: "Se cayó", queHacer: "Reintenta" } });
  terminar();
};

export const suenaRecordatorio = () => {
  s = reduce(s, { type: "reminder", texto: "x", mensaje: "⏰ x", cuando: 0, atrasado: false });
};

/** Para que la búsqueda termine: hasta 4 entradas en el hilo, 4 cambios de proyecto, 2 avisos y 2 en cola. */
/** @constraint */
export const corta = () => s.thread.length <= 4 && s.revision <= 4 && s.problems.length <= 2 && s.queued.length <= 2;

/** Una tarjeta pendiente nunca aparece dos veces. */
export const sinTarjetasRepetidas = () => s.approvals.length === new Set(s.approvals.map((a) => a.id)).size;

/** Mientras haya una tarjeta pendiente, la conversación dice que espera a la persona. */
export const tarjetaPendienteEspera = () => s.approvals.length === 0 || s.status === "blocked";

/** Sin turno abierto no quedan tarjetas colgadas (caducan al terminar). */
export const sinTarjetasHuerfanas = () => trabajando || s.approvals.length === 0;

/** Sin turno abierto, la conversación nunca se queda diciendo «trabajando». */
export const noSeQuedaTrabajando = () => trabajando || s.status !== "working";

/** El hilo solo crece: nada de lo que se mostró desaparece. */
/** @always */
export const hiloNoPierde = (antes: { s: Session }) => s.thread.length >= antes.s.thread.length;
