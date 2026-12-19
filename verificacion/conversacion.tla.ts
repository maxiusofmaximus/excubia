// TLA-ts sobre el reductor REAL de la conversación (app/src/lib/session.ts): el verificador prueba todos los
// órdenes posibles de eventos, no solo los que se nos ocurren en las pruebas. Las reglas exportadas tienen que
// cumplirse en todos los estados que alcanza.
import { initialSession, reduce, type Session } from "../app/src/lib/session.ts";

let s: Session = initialSession;

/** Lo que puede pasar en una conversación: mensajes, dos tarjetas y sus respuestas (desde el PC o el móvil), el fin, un fallo, «le falta algo». */
type Evento = "mensaje" | "texto" | "pideA" | "pideB" | "siA" | "noA" | "noB" | "fin" | "fallo" | "falta" | "recordatorio";

export const llega = (e: Evento) => {
  if (e === "mensaje") s = reduce(s, { type: "user", text: "hola" });
  else if (e === "texto") s = reduce(s, { type: "text", text: "miro" });
  else if (e === "pideA") s = reduce(s, { type: "approval_request", id: "a", tool: "Bash", summary: "git push", reason: "", canAlways: false });
  else if (e === "pideB") s = reduce(s, { type: "approval_request", id: "b", tool: "Edit", summary: "x.ts", reason: "", canAlways: true });
  else if (e === "siA") s = reduce(s, { type: "approval_answered", id: "a", allow: true });
  else if (e === "noA") s = reduce(s, { type: "approval_answered", id: "a", allow: false });
  else if (e === "noB") s = reduce(s, { type: "approval_answered", id: "b", allow: false });
  else if (e === "fin") s = reduce(s, { type: "done" });
  else if (e === "fallo") s = reduce(s, { type: "engine_error", error: { kind: "motor", titulo: "Se cayó", queHacer: "Reintenta" } });
  else if (e === "falta") s = reduce(s, { type: "problem", que: "la clave", porque: "para entrar" });
  else s = reduce(s, { type: "reminder", texto: "x", mensaje: "⏰ x", cuando: 0, atrasado: false });
};

/** Para que la búsqueda termine: hasta 4 entradas en el hilo, 4 cambios de proyecto y 2 avisos de «le falta algo». */
/** @constraint */
export const corta = () => s.thread.length <= 4 && s.revision <= 4 && s.problems.length <= 2;

/** Una tarjeta pendiente nunca aparece dos veces (la misma petición repetida no duplica la tarjeta). */
export const sinTarjetasRepetidas = () => s.approvals.length === new Set(s.approvals.map((a) => a.id)).size;

/** Mientras haya una tarjeta pendiente, la conversación dice que espera a la persona (no «trabajando» ni «terminado»). */
export const tarjetaPendienteEspera = () => s.approvals.length === 0 || s.status === "blocked";

/** El hilo solo crece: nada de lo que se mostró desaparece. */
/** @always */
export const hiloNoPierde = (antes: { s: Session }) => s.thread.length >= antes.s.thread.length;
