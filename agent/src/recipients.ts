// ¿A quién va el correo? Antes de la tarjeta de un envío (o un borrador, un reenvío), Excubia mira en el buzón si la
// persona ya cruzó correos con cada destinatario. Una dirección con la que nunca habló sale en la tarjeta: una letra
// cambiada (sena.edu.co / sena.edu.com) o una dirección que puso un correo sospechoso se ven antes de enviar.
import { authorization } from "./keys.ts";
import type { Integration } from "./protocol.ts";
import { toRecipients } from "./outlook.ts";

type Fetch = typeof fetch;

/** Las herramientas que mandan o preparan un correo, por servicio. */
const SENDS: Record<string, RegExp> = { outlook: /^(send_message|create_draft|update_draft|forward)$/, gmail: /^(send_message|create_draft|update_draft|forward)$/, gmail_excubia: /^(send_message|create_draft|update_draft|forward)$/ };

/** Las direcciones del correo (para, CC, CCO), sin repetir; como lista o separadas por comas. */
export function addresses(input: Record<string, unknown>): string[] {
  const all = ["to", "cc", "bcc"].flatMap((k) => toRecipients(input[k]).map((r) => r.emailAddress.address.toLowerCase()));
  return [...new Set(all.map((a) => /<([^>]+)>/.exec(a)?.[1] ?? a).filter((a) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(a)))];
}

async function known(service: string, token: string, address: string, f: Fetch): Promise<boolean | undefined> {
  const ctl = AbortSignal.timeout(5000);
  try {
    if (service === "outlook") {
      const r = await f(`https://graph.microsoft.com/v1.0/me/messages?$search=${encodeURIComponent(`"participants:${address}"`)}&$top=1&$select=id`, { headers: { authorization: token }, signal: ctl });
      if (!r.ok) return undefined;
      return ((await r.json()) as { value?: unknown[] }).value?.length ? true : false;
    }
    // in:anywhere: también Spam y Papelera (un primer correo de alguien suele caer en Spam).
    const q = `in:anywhere (from:${address} OR to:${address} OR cc:${address})`;
    const r = await f(`https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=1&q=${encodeURIComponent(q)}`, { headers: { authorization: token }, signal: ctl });
    if (!r.ok) return undefined;
    return ((await r.json()) as { messages?: unknown[] }).messages?.length ? true : false;
  } catch {
    return undefined;
  }
}

/**
 * Lo que la tarjeta añade sobre los destinatarios, o nada. Solo para Outlook y Gmail conectados en Integraciones (con
 * su clave); si el buzón no contesta, no se dice nada en lugar de asustar.
 */
export async function recipientNote(toolName: string, input: Record<string, unknown>, integrations: Integration[] = [], f: Fetch = fetch): Promise<string | undefined> {
  const m = /^mcp__([^_]+(?:_[^_]+)*?)__(.+)$/.exec(toolName);
  if (m?.[1] === "outlook" && m[2] === "reply") return replyNote(input, await authorization("outlook", integrations), f);
  if (!m || !SENDS[m[1]]?.test(m[2])) return undefined;
  const token = await authorization(m[1] === "gmail_excubia" ? "gmail" : m[1], integrations);
  if (!token) return undefined;
  const list = addresses(input).slice(0, 8);
  const res = await Promise.all(list.map(async (a) => [a, await known(m[1], token, a, f)] as const));
  const nuevos = res.filter(([, k]) => k === false).map(([a]) => a);
  if (!nuevos.length) return undefined;
  return nuevos.length === 1
    ? `Ojo: nunca has cruzado correos con ${nuevos[0]}. Revisa que la dirección esté bien escrita.`
    : `Ojo: nunca has cruzado correos con ${nuevos.join(", ")}. Revisa que las direcciones estén bien escritas.`;
}

type GraphAddress = { emailAddress?: { address?: string; name?: string } };

/** Una respuesta de Outlook no lleva destinatarios: salen del correo original. La tarjeta dice a quién va. */
async function replyNote(input: Record<string, unknown>, token: string | undefined, f: Fetch): Promise<string | undefined> {
  if (!token || typeof input.id !== "string") return undefined;
  try {
    const r = await f(`https://graph.microsoft.com/v1.0/me/messages/${encodeURIComponent(input.id)}?$select=from,replyTo,toRecipients,ccRecipients`, { headers: { authorization: token }, signal: AbortSignal.timeout(5000) });
    if (!r.ok) return undefined;
    const m = (await r.json()) as { from?: GraphAddress; replyTo?: GraphAddress[]; toRecipients?: GraphAddress[]; ccRecipients?: GraphAddress[] };
    const first = m.replyTo?.length ? m.replyTo : m.from ? [m.from] : [];
    const all = input.reply_all === true ? [...first, ...(m.toRecipients ?? []), ...(m.ccRecipients ?? [])] : first;
    const list = [...new Set(all.map((a) => a.emailAddress?.address?.toLowerCase()).filter((a): a is string => !!a))];
    return list.length ? `La respuesta va a ${input.reply_all === true ? "todos los del correo: " : ""}${list.join(", ")}.` : undefined;
  } catch {
    return undefined;
  }
}
