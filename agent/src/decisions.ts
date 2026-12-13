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

/** Separa las decisiones del resto del texto. */
export function extractDecisions(text: string): { text: string; decisions: Decision[] } {
  const decisions: Decision[] = [];
  const kept: string[] = [];
  for (const line of text.split("\n")) {
    const m = LINE.exec(line);
    if (!m) {
      kept.push(line);
      continue;
    }
    const [pregunta, ...opciones] = m[1].split("||").map((s) => s.trim().replace(/\*\*$/, "")).filter(Boolean);
    if (pregunta) decisions.push({ id: randomUUID(), pregunta, opciones });
  }
  return { text: kept.join("\n").trim(), decisions };
}
