// Correos programados. Outlook los guarda y los envía Microsoft (aquí solo se apunta cuál es, para poder listarlo y
// cancelarlo). La API de Gmail no sabe programar: esos los envía Excubia a su hora, con el PC encendido. Si a la hora
// no se pudo, no se envía tarde sin preguntar: se avisa en la conversación.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { splitDue } from "./due.ts";
import { parseWhen, when } from "./reminders.ts";

export type Account = "gmail" | "outlook";
export type Scheduled = { id: string; cuenta: Account; cuando: number; para: string; asunto: string; conversationId?: string; graphId?: string; args?: Record<string, unknown>; /** La herramienta que lo envía; si falta, send_message. */ tool?: "forward" };
type Emit = (e: { type: "reminder"; texto: string; mensaje: string; cuando: number; atrasado: boolean; conversationId?: string }) => void;
/** Envía uno de Gmail. «sin-pase»: no hubo cómo entrar en la cuenta y seguro que no salió; se puede reintentar. */
export type SendNow = (s: Scheduled) => Promise<"enviado" | "sin-pase">;

/** Hasta cuánto después de su hora se envía un correo de Gmail. */
export const LATE_MS = 30 * 60_000;
const NAME: Record<Account, string> = { gmail: "Gmail", outlook: "Outlook" };
const file = () => path.join(process.env.EXCUBIA_DATA_DIR ?? path.join(os.homedir(), ".excubia"), "correos-programados.json");

function load(): Scheduled[] {
  return existsSync(file()) ? (JSON.parse(readFileSync(file(), "utf8")) as Scheduled[]) : [];
}
function save(list: Scheduled[]) {
  mkdirSync(path.dirname(file()), { recursive: true });
  writeFileSync(file(), JSON.stringify(list, null, 1));
}

/** La hora de envío pedida, o nada si es para ya. */
export function sendAt(v: unknown, now = Date.now()): number | undefined {
  if (v === undefined || v === null || String(v).trim() === "") return undefined;
  const ms = parseWhen(String(v));
  if (ms <= now) throw new Error(`Esa hora ya pasó (${when(ms)}). Ahora es ${when(now)}. No se envió nada.`);
  return ms;
}

export function schedule(s: Omit<Scheduled, "id">): Scheduled {
  const one = { id: randomUUID().slice(0, 8), ...s };
  save([...load(), one].sort((a, b) => a.cuando - b.cuando));
  return one;
}

/** Los que quedan por salir de una cuenta. Los de Outlook que ya pasaron de hora los envió Microsoft. */
export function scheduled(cuenta: Account, now = Date.now()): Scheduled[] {
  return load().filter((s) => s.cuenta === cuenta && (cuenta === "gmail" || s.cuando > now));
}

export function describeScheduled(cuenta: Account, now = Date.now()): string {
  const list = scheduled(cuenta, now);
  return list.length ? list.map((s) => `${s.id}: ${when(s.cuando)} — para ${s.para} — «${s.asunto}»`).join("\n") : `No hay correos programados con Excubia en ${NAME[cuenta]}.`;
}

export function findScheduled(cuenta: Account, id: unknown): Scheduled {
  const s = scheduled(cuenta).find((x) => x.id === String(id ?? "").trim());
  if (!s) throw new Error("No hay un correo programado con ese id (míralo con list_scheduled). Puede que ya haya salido.");
  return s;
}

export function unschedule(id: string): void {
  save(load().filter((s) => s.id !== id));
}

const busy = new Set<string>();

/** Envía los de Gmail que ya tocan. Cada uno se quita de la lista antes de enviarlo: nunca sale dos veces. */
export async function fireMail(send: SendNow, emit: Emit, now = Date.now()): Promise<void> {
  const all = load();
  const { due } = splitDue(all, now);
  for (const s of due) {
    if (s.cuenta === "outlook") { unschedule(s.id); continue; }
    if (busy.has(s.id)) continue;
    const tell = (mensaje: string, atrasado: boolean) => emit({ type: "reminder", texto: `Correo programado: ${s.asunto}`, mensaje, cuando: s.cuando, atrasado, conversationId: s.conversationId });
    const what = `«${s.asunto}» para ${s.para}`;
    if (now - s.cuando > LATE_MS) {
      unschedule(s.id);
      tell(`✉️ **No envié el correo programado** ${what}. Era para el ${when(s.cuando)} y a esa hora no se pudo (PC apagado, Excubia cerrada o sin conexión). No lo mando tarde sin preguntarte: dime si lo envío ahora o a otra hora.`, true);
      continue;
    }
    busy.add(s.id);
    unschedule(s.id);
    try {
      if ((await send(s)) === "enviado") tell(`✉️ Envié el correo programado ${what} desde tu Gmail.`, false);
      else save([...load(), s].sort((a, b) => a.cuando - b.cuando));
    } catch (e) {
      tell(`✉️ **Falló el correo programado** ${what}: ${e instanceof Error ? e.message : String(e)} Mira en Enviados de Gmail si salió antes de volver a mandarlo.`, true);
    } finally {
      busy.delete(s.id);
    }
  }
}

export function startMailQueue(send: SendNow, emit: Emit): () => void {
  const tick = () => void fireMail(send, emit).catch(() => {});
  tick();
  const t = setInterval(tick, 20_000);
  t.unref?.();
  return () => clearInterval(t);
}
