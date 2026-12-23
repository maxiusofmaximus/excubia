// La tarjeta de un correo se puede corregir antes de permitirla: cuenta, destinatarios, asunto, texto y hora. Lo que
// cambia la persona lo aplica Excubia al ejecutar la llamada (en su servidor local), no el motor: así vale igual para
// los cuatro y el motor no puede enviar otra cosa.
import { authorization } from "./keys.ts";
import { findScheduled, type Account } from "./mailqueue.ts";
import type { Integration } from "./protocol.ts";
import { when } from "./reminders.ts";

type Args = Record<string, unknown>;
export const MAIL_FIELDS = ["to", "cc", "bcc", "subject", "body", "cuando"] as const;
export type MailField = (typeof MAIL_FIELDS)[number];
export type MailForm = { cuenta: Account; cuentas: Array<{ id: Account; nombre: string }>; campos: MailField[]; valores: Partial<Record<MailField, string>>; borrador: boolean };
export type MailChange = { cuenta?: Account; campos: Partial<Record<MailField, string>> };

const SERVICE: Record<string, Account> = { outlook: "outlook", gmail_excubia: "gmail" };
const LABEL: Record<Account, string> = { gmail: "Gmail", outlook: "Outlook" };
const FIELDS: Record<string, MailField[]> = {
  send_message: ["to", "cc", "bcc", "subject", "body", "cuando"],
  create_draft: ["to", "cc", "bcc", "subject", "body"],
  reply: ["body", "cuando"],
  forward: ["to", "body", "cuando"],
  update_draft: ["to", "cc", "bcc", "subject", "body"],
};
const parse = (toolName: string) => {
  const m = /^mcp__(outlook|gmail_excubia)__(.+)$/.exec(toolName);
  return m ? { service: m[1], tool: m[2], cuenta: SERVICE[m[1]] } : undefined;
};
const text = (v: unknown): string => (Array.isArray(v) ? v.map(String).join(", ") : v == null ? "" : String(v)).replace(/\r\n/g, "\n").trim();

/** La dirección de la cuenta conectada; si no contesta pronto, basta con el nombre del servicio. */
async function address(id: Account, list: Integration[], f: typeof fetch): Promise<string> {
  try {
    const auth = await authorization(id, list);
    if (!auth) return LABEL[id];
    const url = id === "gmail" ? "https://gmail.googleapis.com/gmail/v1/users/me/profile" : "https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName";
    const r = await f(url, { headers: { authorization: auth }, signal: AbortSignal.timeout(4000) });
    const d = r.ok ? ((await r.json()) as { emailAddress?: string; mail?: string; userPrincipalName?: string }) : {};
    const a = d.emailAddress ?? d.mail ?? d.userPrincipalName;
    return a ? `${LABEL[id]} (${a})` : LABEL[id];
  } catch {
    return LABEL[id];
  }
}

/** Una llamada sin lo imprescindible (qué correo, o qué cambiar) no llega a la persona como una tarjeta vacía: vuelve al motor. */
export function missingMail(toolName: string, input: Args): string | undefined {
  const p = parse(toolName);
  if (!p || "code" in input || !/^(forward|reply|update_draft)$/.test(p.tool)) return undefined;
  const falta = [
    ...(text(input.id) ? [] : [p.tool === "update_draft" ? "id (el del borrador)" : "id (el del correo)"]),
    ...(p.tool === "update_draft" && ![...FIELDS.update_draft, "attachments"].some((k) => k in input) ? ["lo que cambia (body, subject, to…)"] : []),
  ];
  return falta.length ? `No es un rechazo de la persona: la llamada llegó incompleta y no se le enseñó. Falta ${falta.join(" y ")}. Vuelve a llamar a ${p.tool} con todos los datos.` : undefined;
}

type GPart = { filename?: string; headers?: Array<{ name: string; value: string }>; parts?: GPart[] };
const fileNames = (p: GPart | undefined): string[] => (p ? [...(p.filename ? [p.filename] : []), ...(p.parts ?? []).flatMap(fileNames)] : []);

/** Qué correo se reenvía, se responde o se cambia: la llamada solo trae su id, y la persona tiene que saber cuál es. */
export async function mailNote(toolName: string, input: Args, list: Integration[] = [], f: typeof fetch = fetch): Promise<string | undefined> {
  const p = parse(toolName);
  if (!p || "code" in input) return undefined;
  const kind = p.tool === "forward" ? "Reenvía" : p.tool === "update_draft" ? "Cambia el borrador" : p.tool === "reply" || input.reply_to ? "Responde a" : undefined;
  const id = text(input.reply_to || input.id);
  if (!kind || !id) return undefined;
  try {
    const auth = await authorization(p.cuenta, list);
    if (!auth) throw new Error("sin clave");
    const get = async (url: string) => {
      const r = await f(url, { headers: { authorization: auth }, signal: AbortSignal.timeout(5000) });
      if (!r.ok) throw new Error(String(r.status));
      return (await r.json()) as any;
    };
    let subject: string, from: string, files: string[];
    if (p.cuenta === "gmail") {
      const d = await get(`https://gmail.googleapis.com/gmail/v1/users/me/${p.tool === "update_draft" ? "drafts" : "messages"}/${encodeURIComponent(id)}?format=full`);
      const m = (d.message ?? d).payload as GPart | undefined;
      const h = (n: string) => m?.headers?.find((x) => x.name.toLowerCase() === n)?.value ?? "";
      [subject, from, files] = [h("subject"), h("from"), fileNames(m)];
    } else {
      const m = await get(`https://graph.microsoft.com/v1.0/me/messages/${encodeURIComponent(id)}?$select=subject,from,hasAttachments&$expand=attachments($select=name,isInline)`);
      [subject, from, files] = [text(m.subject), text(m.from?.emailAddress?.address), (m.attachments ?? []).filter((x: any) => !x.isInline).map((x: any) => text(x.name))];
    }
    const by = from && p.tool !== "update_draft" ? `, de ${from}` : "";
    const withFiles = p.tool === "forward" ? (files.length ? `, con sus adjuntos: ${files.join(", ")}` : ", sin adjuntos") : "";
    return `${kind} «${subject || "(sin asunto)"}»${by}${withFiles}.`.replace(/[\r\n]+/g, " ");
  } catch {
    return `${kind} un correo que no pude abrir para decirte cuál es.`;
  }
}

/** El servidor oficial de Gmail también redacta y envía, pero sin tarjeta que se pueda corregir ni hora: se usa el de Excubia. */
export function useOwnMail(toolName: string): string | undefined {
  const m = /^mcp__gmail__(create_draft|update_draft|send_message|reply|forward)$/.exec(toolName);
  if (!m) return undefined;
  const to = m[1] === "reply" ? "send_message con reply_to (el id del correo)" : m[1];
  return `No es un rechazo de la persona: en Excubia esto se hace con ${to} del servidor gmail_excubia, que le deja corregir el correo antes de aprobarlo. Llama ahora a esa herramienta con los mismos datos.`;
}

/** La lista de herramientas del servidor oficial (JSON o SSE) sin las que Excubia hace mejor: así ningún motor las elige. */
export function hideReplaced(id: string, body: string): string {
  const clean = (json: string): string => {
    try {
      const d = JSON.parse(json) as { result?: { tools?: Array<{ name: string }> } };
      if (!Array.isArray(d.result?.tools)) return json;
      d.result.tools = d.result.tools.filter((t) => !useOwnMail(`mcp__${id}__${t.name}`));
      return JSON.stringify(d);
    } catch {
      return json;
    }
  };
  return /^\s*[[{]/.test(body) ? clean(body) : body.replace(/^data: ?(.+)$/gm, (_l, json: string) => `data: ${clean(json)}`);
}

/** Lo que la tarjeta deja cambiar de este correo, o nada si no es un correo (o es código que no se puede editar). */
export async function mailForm(toolName: string, input: Args, list: Integration[] = [], f: typeof fetch = fetch): Promise<MailForm | undefined> {
  const p = parse(toolName);
  if (!p || !FIELDS[p.tool] || "code" in input) return undefined;
  const campos = p.tool === "update_draft" ? FIELDS[p.tool].filter((k) => k in input) : FIELDS[p.tool];
  // Una respuesta vive en el hilo de su cuenta: no se puede mandar desde la otra.
  const movable = (p.tool === "send_message" || p.tool === "create_draft") && !input.reply_to;
  const ids = (["gmail", "outlook"] as const).filter((id) => id === p.cuenta || (movable && list.some((i) => i.id === id)));
  const cuentas = await Promise.all(ids.map(async (id) => ({ id, nombre: await address(id, list, f) })));
  return { cuenta: p.cuenta, cuentas, campos, valores: Object.fromEntries(campos.map((k) => [k, text(input[k])])), borrador: /draft/.test(p.tool) };
}

/** Lo que la persona cambió de verdad. Un cambio que la tarjeta no ofrecía es un error, no se ignora. */
export function readChange(form: MailForm, edit: unknown): MailChange | undefined {
  if (edit === undefined || edit === null) return undefined;
  const bad = () => new Error("Los cambios del correo no llegaron bien.");
  if (typeof edit !== "object" || Array.isArray(edit)) throw bad();
  const campos: MailChange["campos"] = {};
  let cuenta: Account | undefined;
  for (const [k, v] of Object.entries(edit)) {
    if (typeof v !== "string" || v.length > 500_000) throw bad();
    if (k === "cuenta") {
      const c = form.cuentas.find((x) => x.id === v);
      if (!c) throw bad();
      if (c.id !== form.cuenta) cuenta = c.id;
    } else {
      const f = form.campos.find((x) => x === k);
      if (!f) throw bad();
      if (text(v) !== (form.valores[f] ?? "")) campos[f] = text(v);
    }
  }
  return cuenta || Object.keys(campos).length ? { cuenta, campos } : undefined;
}

type Approved = { service: string; tool: string; key: string; change?: MailChange; used: boolean };
const approved = new Map<string, Approved[]>();
const keyOf = (a: Args) => JSON.stringify(Object.keys(a).sort().map((k) => [k, k === "attachments" ? [a[k]].flat() : typeof a[k] === "boolean" ? a[k] : text(a[k])]).filter(([, v]) => v !== "" && !(Array.isArray(v) && !v.length)));

/** La persona permitió este correo, con o sin cambios. */
export function approveMail(conversationId: string, toolName: string, input: Args, change?: MailChange): void {
  const p = parse(toolName);
  if (p) approved.set(conversationId, [...(approved.get(conversationId) ?? []), { service: p.service, tool: p.tool, key: keyOf(input), change, used: false }]);
}
export function forgetMail(conversationId: string): void {
  approved.delete(conversationId);
}

/** Los datos con los que se ejecuta la llamada: los del motor con los cambios de la persona encima. */
export function applyChange(conversationId: string, service: string, tool: string, args: Args): { service: string; args: Args; note: string } {
  const same = (approved.get(conversationId) ?? []).filter((x) => x.service === service && x.tool === tool);
  const key = keyOf(args);
  const hit = same.find((x) => !x.used && x.key === key);
  if (!hit) {
    if (same.some((x) => x.change && x.used && x.key === key)) throw new Error("Este correo ya se hizo con los cambios de la persona. No lo repitas.");
    // Permitió un correo corregido y llega otro distinto: antes que mandar el que no aprobó, no se manda.
    if (same.some((x) => x.change && !x.used)) throw new Error("No se envió: la persona corrigió el correo en la tarjeta y esta llamada no coincide con la que aprobó. Vuelve a proponerlo.");
    return { service, args, note: "" };
  }
  hit.used = true;
  if (!hit.change) return { service, args, note: "" };
  const { cuenta, campos } = hit.change;
  const out: Args = { ...args, ...campos };
  const said = [...(cuenta ? [`cuenta: ${LABEL[cuenta]}`] : []), ...Object.entries(campos).map(([k, v]) => `${k}: ${v || "(vacío)"}`)];
  return { service: cuenta ? (cuenta === "gmail" ? "gmail_excubia" : "outlook") : service, args: out, note: `\nLa persona lo corrigió en la tarjeta antes de permitirlo; se usó su versión:\n${said.join("\n")}` };
}

/** Para la tarjeta de cancelar: qué correo es, no solo su id. */
export function mailCard(toolName: string, input: Args): Args {
  const p = parse(toolName);
  if (p?.tool !== "cancel_scheduled") return input;
  try {
    const s = findScheduled(p.cuenta, input.id);
    return { to: s.para, subject: s.asunto, cuando: when(s.cuando) };
  } catch {
    return input;
  }
}
