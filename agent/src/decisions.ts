// Decisiones que esperan a la persona. Alfred las escribe en una línea aparte, con cualquier motor:
//   DECISIÓN: ¿Aplico las migraciones en el Supabase remoto? || Sí, aplícalas || Todavía no
// Excubia las saca del texto y las guarda en el proyecto hasta que la persona responde.
import { randomUUID } from "node:crypto";

export interface Decision {
  id: string;
  pregunta: string;
  opciones: string[];
}

const LINE = /^\s*(?:[-*]\s*)?\**DECISI[OÓ]N\**\s*:\s*\**\s*(.+)$/i;

// Tareas del tablero de un proyecto, también en una línea aparte:
//   TAREA: Migrar las cuentas de usuario || en curso
export type TaskState = "pendiente" | "en curso" | "para revisar" | "hecho";
export interface Task {
  titulo: string;
  estado: TaskState;
}
const TASK = /^\s*(?:[-*]\s*)?\**TAREA\**\s*:\s*\**\s*(.+)$/i;
const STATES: Record<string, TaskState> = { pendiente: "pendiente", "en curso": "en curso", "para revisar": "para revisar", revisar: "para revisar", hecho: "hecho", hecha: "hecho" };

/** Separa las decisiones y las tareas del resto del texto. */
export function extractDecisions(text: string): { text: string; decisions: Decision[]; tasks: Task[] } {
  const decisions: Decision[] = [];
  const tasks: Task[] = [];
  const kept: string[] = [];
  for (const line of text.split("\n")) {
    const t = TASK.exec(line);
    if (t) {
      // Vale en los dos órdenes («título || estado» o «estado || título»): los modelos los mezclan.
      let [titulo, estado] = t[1].split("||").map((s) => s.trim().replace(/\*\*$/, "").replace(/^\[(.+)\]$/, "$1"));
      if (STATES[(titulo ?? "").toLowerCase()] && !STATES[(estado ?? "").toLowerCase()] && estado) [titulo, estado] = [estado, titulo];
      if (titulo && !STATES[titulo.toLowerCase()]) tasks.push({ titulo, estado: STATES[(estado ?? "").toLowerCase()] ?? "pendiente" });
      continue;
    }
    const m = LINE.exec(line);
    if (!m) {
      kept.push(line);
      continue;
    }
    const [pregunta, ...opciones] = m[1].split("||").map((s) => s.trim().replace(/\*\*$/, "")).filter(Boolean);
    if (pregunta) decisions.push({ id: randomUUID(), pregunta, opciones });
  }
  return { text: kept.join("\n").trim(), decisions, tasks };
}
