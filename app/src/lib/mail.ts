// La tarjeta de un correo: lo que se puede corregir antes de permitirlo (lo manda el agente en `mail`).
export type MailField = "to" | "cc" | "bcc" | "subject" | "body" | "cuando";
export interface MailForm { cuenta: string; cuentas: Array<{ id: string; nombre: string }>; campos: MailField[]; valores: Partial<Record<MailField, string>>; borrador: boolean }
export type MailDraft = { cuenta: string } & Partial<Record<MailField, string>>;

const pad = (n: number) => String(n).padStart(2, "0");
/** «2026-12-24T06:00» en la hora del PC, como lo pide el selector de fecha. */
export function localInput(v: string | undefined): string {
  if (!v) return "";
  const d = new Date(/T|\s/.test(v) ? v.replace(" ", "T") : `${v}T09:00`);
  return Number.isNaN(d.getTime()) ? "" : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function startDraft(m: MailForm): MailDraft {
  return { cuenta: m.cuenta, ...Object.fromEntries(m.campos.map((k) => [k, k === "cuando" ? localInput(m.valores.cuando) : (m.valores[k] ?? "")])) };
}

/** Solo lo que cambió; nada si se permite tal cual. */
export function changes(m: MailForm, d: MailDraft): Record<string, string> | undefined {
  const start = startDraft(m);
  const out = Object.fromEntries((["cuenta", ...m.campos] as const).filter((k) => (d[k] ?? "") !== (start[k] ?? "")).map((k) => [k, d[k] ?? ""]));
  return Object.keys(out).length ? out : undefined;
}

/** Por qué no se puede enviar así, o nada. */
export function mailProblem(m: MailForm, d: MailDraft, now = Date.now()): string | undefined {
  const list = (v: string | undefined) => (v ?? "").split(/[,;]/).map((x) => x.trim()).filter(Boolean);
  if (m.campos.includes("to") && !list(d.to).length) return "Falta a quién va.";
  const bad = [...list(d.to), ...list(d.cc), ...list(d.bcc)].find((x) => !/^[^@]*[^@\s]@[^@\s]+\.[^@\s]+$/.test(x));
  if (bad) return `«${bad}» no es una dirección de correo.`;
  if (d.cuando && new Date(d.cuando).getTime() <= now) return "Esa hora ya pasó.";
  return undefined;
}

export const scheduleHint = (cuenta: string) => (cuenta === "outlook" ? "Lo envía Outlook a esa hora, aunque el PC esté apagado." : "Gmail no deja programar desde otras aplicaciones: lo envía Excubia, solo si el PC está encendido y Excubia abierta a esa hora.");
