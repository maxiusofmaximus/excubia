// Recordatorios: Alfred los programa (por ejemplo, lo que pide un correo para una fecha) y Excubia avisa a su hora en
// la conversación donde se crearon, en el escritorio y en el móvil. Se guardan en disco; si el PC estaba apagado a la
// hora, avisan al volver, marcados como atrasados. No cambian nada fuera de Excubia: no piden tarjeta.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export type Reminder = { id: string; cuando: number; texto: string; conversationId?: string; creado: number };
type Emit = (e: { type: "reminder"; texto: string; mensaje: string; cuando: number; atrasado: boolean; conversationId?: string }) => void;

const file = () => path.join(process.env.EXCUBIA_DATA_DIR ?? path.join(os.homedir(), ".excubia"), "recordatorios.json");

export function loadReminders(): Reminder[] {
  try {
    return existsSync(file()) ? (JSON.parse(readFileSync(file(), "utf8")) as Reminder[]) : [];
  } catch {
    return [];
  }
}

function save(list: Reminder[]) {
  mkdirSync(path.dirname(file()), { recursive: true });
  writeFileSync(file(), JSON.stringify(list, null, 1));
}

const DIAS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
/** «lunes 22/12/2026 a las 09:00», en la hora del PC. */
export function when(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${DIAS[d.getDay()]} ${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} a las ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** «2026-12-22T09:00» (hora del PC; sin zona) o con zona; nada más ambiguo. */
export function parseWhen(s: string): number {
  const t = s.trim();
  if (!/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2})?)?(Z|[+-]\d{2}:?\d{2})?$/.test(t)) throw new Error("«cuando» tiene que ser una fecha y hora como 2026-12-22T09:00 (hora del PC).");
  const ms = new Date(/T|\s/.test(t) ? t.replace(" ", "T") : `${t}T09:00`).getTime();
  if (Number.isNaN(ms)) throw new Error("Esa fecha no existe.");
  return ms;
}

export const REMINDER_TOOLS = [
  { name: "recordatorio_crear", description: "Programa un recordatorio: a esa hora Excubia avisa a la persona en esta conversación, en el escritorio y en el móvil. Úsalo cuando lo pida, o propónlo cuando un correo o la conversación pidan algo para una fecha (entregar, enviar, una reunión). Si solo hay día, sin hora, se avisa a las 9:00.", inputSchema: { type: "object", properties: { cuando: { type: "string", description: "Fecha y hora en la hora del PC, como 2026-12-22T09:00." }, texto: { type: "string", description: "Qué recordar, en una frase que se entienda sola (por ejemplo «Enviar la bitácora 10 a Juan Carlos y al rector»)." } }, required: ["cuando", "texto"] } },
  { name: "recordatorio_listar", description: "Los recordatorios pendientes, con su id y su hora.", inputSchema: { type: "object", properties: {} } },
  { name: "recordatorio_borrar", description: "Quita un recordatorio pendiente (por su id, de recordatorio_listar).", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
];

export async function callReminderTool(name: string, a: Record<string, unknown>, ctx: { conversationId?: string } = {}, now = Date.now()): Promise<string> {
  const list = loadReminders();
  switch (name) {
    case "recordatorio_crear": {
      const texto = String(a.texto ?? "").trim();
      if (!texto) throw new Error("Falta qué recordar («texto»).");
      const cuando = parseWhen(String(a.cuando ?? ""));
      if (cuando < now - 60_000) throw new Error(`Esa hora ya pasó (${when(cuando)}). Ahora es ${when(now)}.`);
      const r: Reminder = { id: randomUUID().slice(0, 8), cuando, texto, conversationId: ctx.conversationId, creado: now };
      save([...list, r].sort((x, y) => x.cuando - y.cuando));
      return `Listo: te aviso el ${when(cuando)}: «${texto}» (id ${r.id}).`;
    }
    case "recordatorio_listar":
      return list.length ? list.map((r) => `${r.id}: ${when(r.cuando)} — ${r.texto}`).join("\n") : "No hay recordatorios pendientes.";
    case "recordatorio_borrar": {
      const id = String(a.id ?? "").trim();
      const r = list.find((x) => x.id === id);
      if (!r) throw new Error(`No hay un recordatorio con id ${id}.`);
      save(list.filter((x) => x.id !== id));
      return `Quitado: «${r.texto}» (${when(r.cuando)}).`;
    }
    default:
      throw new Error(`No existe la herramienta ${name}.`);
  }
}

/** Avisa de los que ya tocan y los quita; devuelve cuántos avisó. */
export function fireDue(emit: Emit, now = Date.now()): number {
  const list = loadReminders();
  const due = list.filter((r) => r.cuando <= now);
  if (!due.length) return 0;
  save(list.filter((r) => r.cuando > now));
  for (const r of due) {
    const atrasado = now - r.cuando > 5 * 60_000;
    // El texto ya redactado: el escritorio y el móvil lo muestran tal cual en la conversación.
    const mensaje = `⏰ **Recordatorio:** ${r.texto}${atrasado ? `\n\n(Era para el ${when(r.cuando)}; a esa hora Excubia estaba cerrado.)` : ""}`;
    emit({ type: "reminder", texto: r.texto, mensaje, cuando: r.cuando, atrasado, conversationId: r.conversationId });
  }
  return due.length;
}

/** Revisa cada 20 s (y al arrancar: los que tocaron con el PC apagado). */
export function startReminders(emit: Emit): () => void {
  fireDue(emit);
  const t = setInterval(() => fireDue(emit), 20_000);
  t.unref?.();
  return () => clearInterval(t);
}
