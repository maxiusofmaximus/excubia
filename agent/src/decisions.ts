// Decisiones que esperan a la persona. Alfred las escribe en una línea aparte, con cualquier motor:
//   DECISIÓN: ¿Aplico las migraciones en el Supabase remoto? || Todavía no (recomendada) || Sí, aplícalas || PORQUE: falta la copia
// La opción marcada «(recomendada)» y el «PORQUE:» son opcionales.
// Excubia las saca del texto y las guarda en el proyecto hasta que la persona responde.
import { randomUUID } from "node:crypto";

export interface Decision {
  id: string;
  pregunta: string;
  opciones: string[];
  /** La opción que Alfred recomienda (una de `opciones`) y por qué, en una frase. */
  recomendada?: string;
  porque?: string;
}

const RECOMMENDED = /\s*\((?:recomendad[ao]|recomiendo)\)\s*$/i;
const WHY = /^(?:PORQUE|POR QU[EÉ])\s*:\s*/i;

// A veces el modelo olvida el «||» delante del porqué: «No lo crees PORQUE: cabe en el plan».
const GLUED_WHY = /\s+(?=PORQUE\s*:)/;

const LINE = /^\s*(?:[-*]\s*)?\**DECISI[OÓ]N\**\s*:\s*\**\s*(.+)$/i;

// Tareas del tablero de un proyecto, también en una línea aparte:
//   TAREA: Migrar las cuentas de usuario || en curso
export type TaskState = "pendiente" | "en curso" | "para revisar" | "hecho";
export interface Task {
  titulo: string;
  /** «quitar»: la tarea ya no forma parte del plan. */
  estado: TaskState | "quitar";
  /** El título que tenía, si se renombra. */
  antes?: string;
}
const TASK = /^\s*(?:[-*]\s*)?\**TAREA\**\s*:\s*\**\s*(.+)$/i;
const STATES: Record<string, TaskState | "quitar"> = { quitar: "quitar", quitada: "quitar", descartada: "quitar", eliminar: "quitar", pendiente: "pendiente", "en curso": "en curso", "para revisar": "para revisar", revisar: "para revisar", hecho: "hecho", hecha: "hecho" };

// El título de la conversación cuando el tema queda claro, y un tema aparte llevado a su propia conversación:
//   TÍTULO: Correo de Juan Carlos
//   CONVERSACIÓN NUEVA: Pruebas de la tienda || Probar el carrito y el pago; el diseño ya está en docs/diseño.md
const TITLE = /^\s*(?:[-*]\s*)?\**T[IÍ]TULO\**\s*:\s*\**\s*(.+?)\s*\**\s*$/i;
// Lo que Excubia dice en voz alta al terminar, si la persona lo activó:
//   VOZ: Ya arreglé el formulario; pasan todas las pruebas. ¿Lo publico?
const ALOUD = /^\s*(?:[-*]\s*)?\**VOZ\**\s*:\s*\**\s*(.+?)\s*\**\s*$/;
const NEW_CONVERSATION = /^\s*(?:[-*]\s*)?\**CONVERSACI[OÓ]N NUEVA\**\s*:\s*\**\s*(.+)$/i;

/** Separa las decisiones, las tareas, el título y las conversaciones nuevas del resto del texto. */
export function extractDecisions(text: string): { text: string; decisions: Decision[]; tasks: Task[]; title?: string; aloud?: string; newConversations: Array<{ titulo: string; mensaje: string }> } {
  const decisions: Decision[] = [];
  const tasks: Task[] = [];
  const kept: string[] = [];
  let title: string | undefined;
  let aloud: string | undefined;
  const newConversations: Array<{ titulo: string; mensaje: string }> = [];
  for (const line of text.split("\n")) {
    const ti = TITLE.exec(line);
    if (ti) {
      title = ti[1].replace(/^[«"]|[»"]$/g, "").trim() || title;
      continue;
    }
    const v = ALOUD.exec(line);
    if (v) {
      aloud = v[1];
      continue;
    }
    const nc = NEW_CONVERSATION.exec(line);
    if (nc) {
      const [titulo, ...rest] = nc[1].split("||").map((s) => s.trim().replace(/\*\*$/, ""));
      if (titulo) newConversations.push({ titulo, mensaje: rest.join(" ").trim() });
      continue;
    }
    const t = TASK.exec(line);
    if (t) {
      // Vale en los dos órdenes («título || estado» o «estado || título»): los modelos los mezclan.
      const parts = t[1].split("||").map((s) => s.trim().replace(/\*\*$/, "").replace(/^\[(.+)\]$/, "$1"));
      const antes = parts.find((p) => /^antes\s*:/i.test(p))?.replace(/^antes\s*:\s*/i, "");
      let [titulo, estado] = parts.filter((p) => !/^antes\s*:/i.test(p));
      if (STATES[(titulo ?? "").toLowerCase()] && !STATES[(estado ?? "").toLowerCase()] && estado) [titulo, estado] = [estado, titulo];
      if (titulo && !STATES[titulo.toLowerCase()]) tasks.push({ titulo, estado: STATES[(estado ?? "").toLowerCase()] ?? "pendiente", ...(antes ? { antes } : {}) });
      continue;
    }
    const m = LINE.exec(line);
    if (!m) {
      kept.push(line);
      continue;
    }
    const [pregunta, ...parts] = m[1].split("||").flatMap((s) => s.split(GLUED_WHY)).map((s) => s.trim().replace(/\*\*$/, "")).filter(Boolean);
    if (!pregunta) continue;
    const d: Decision = { id: randomUUID(), pregunta, opciones: [] };
    for (const p of parts) {
      if (WHY.test(p)) d.porque = p.replace(WHY, "").trim() || undefined;
      else if (RECOMMENDED.test(p)) {
        d.recomendada = p.replace(RECOMMENDED, "").trim();
        d.opciones.push(d.recomendada);
      } else d.opciones.push(p);
    }
    if (!d.recomendada) delete d.recomendada;
    if (!d.porque) delete d.porque;
    decisions.push(d);
  }
  return { text: kept.join("\n").trim(), decisions, tasks, ...(title ? { title } : {}), ...(aloud ? { aloud } : {}), newConversations };
}
