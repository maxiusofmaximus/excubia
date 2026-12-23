// La confirmación que pide el propio servicio (Google, al compartir, mandar a la papelera o escribir a otros): MCP
// 2026-07-28, «form elicitation» sin sesión. El servidor contesta `input_required` en vez de actuar, la persona decide
// en una tarjeta y la misma llamada se repite con su respuesta. Excubia nunca contesta por ella.
import { randomUUID } from "node:crypto";

const VERSION = "2026-07-28";
const ROUNDS = 3;

type Call = { jsonrpc: "2.0"; id: string | number; method: "tools/call"; params: { name: string; arguments?: Record<string, unknown>; [k: string]: unknown } };
export type Question = { tool: string; pregunta: string; detalle: string };

/** Las cabeceras de esta versión: repiten el método y la herramienta, y si faltan Google contesta «Header mismatch». */
export function callHeaders(tool: string): Record<string, string> {
  const ascii = /^[\x21-\x7e]+$/.test(tool) && !tool.startsWith("=?base64?");
  return {
    "mcp-protocol-version": VERSION,
    "mcp-method": "tools/call",
    "mcp-name": ascii ? tool : `=?base64?${Buffer.from(tool).toString("base64")}?=`,
    "accept-language": "es-419, es;q=0.9",
    accept: "application/json, text/event-stream",
    "content-type": "application/json",
  };
}

/** Una llamada a una herramienta (lo único que puede pedir confirmación); otra cosa, nada. */
export function toolCall(body: string): Call | undefined {
  try {
    const m = JSON.parse(body);
    return m && !Array.isArray(m) && m.method === "tools/call" && m.id != null && typeof m.params?.name === "string" ? (m as Call) : undefined;
  } catch {
    return undefined;
  }
}

/** La llamada, diciendo que Excubia sabe enseñar confirmaciones. Lo que traiga el motor sobre confirmar no cuenta. */
export function withConfirm(c: Call, answer?: { requestState: unknown; inputResponses: unknown }): Call {
  const { requestState: _s, inputResponses: _r, ...params } = c.params;
  const meta = (params._meta ?? {}) as Record<string, unknown>;
  return {
    ...c,
    // Cada petición lleva su propio id; la respuesta vuelve al motor con el suyo.
    id: answer ? randomUUID() : c.id,
    params: {
      ...params,
      name: c.params.name,
      ...(answer ?? {}),
      _meta: { ...meta, "io.modelcontextprotocol/protocolVersion": VERSION, "io.modelcontextprotocol/clientInfo": { name: "Excubia", version: "3.2.0" }, "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {} } } },
    },
  };
}

/** La respuesta JSON-RPC de un cuerpo JSON o SSE (la que trae resultado o error). */
export function rpcAnswer(text: string, contentType: string): any {
  const parse = (s: string) => { try { return JSON.parse(s); } catch { return undefined; } };
  if (!/event-stream/i.test(contentType)) return parse(text);
  return text.split(/\r?\n\r?\n/).map((e) => parse(e.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\n"))).filter((m) => m && ("result" in m || "error" in m)).at(-1);
}

/** El Markdown del servicio como texto de tarjeta: sin marcas y sin caracteres que escondan algo. */
export function plain(md: string): string {
  return md
    .replace(/\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g, "$1 ($2)")
    .replace(/(\*\*|__|`)/g, "")
    .replace(/[\p{Cf}\u2028\u2029]/gu, "")
    .replace(/[ \t]+$/gm, "")
    .trim()
    .slice(0, 20_000);
}

/** Lo que pregunta el servicio, si es una elección con «permitir una vez»; otro formulario no se puede enseñar en una tarjeta. */
export function question(tool: string, result: any): (Question & { key: string; field: string }) | undefined {
  const asks = Object.entries((result?.inputRequests ?? {}) as Record<string, any>);
  if (asks.length !== 1) return undefined;
  const [key, r] = asks[0];
  const fields = Object.entries((r?.params?.requestedSchema?.properties ?? {}) as Record<string, any>);
  if (r?.method !== "elicitation/create" || (r.params?.mode ?? "form") !== "form" || fields.length !== 1) return undefined;
  const [field, f] = fields[0];
  if (!Array.isArray(f?.enum) || !f.enum.includes("ALLOW_ONCE")) return undefined;
  return { key, field, tool, pregunta: plain(String(f.title ?? "")), detalle: plain(String(r.params.message ?? "")) };
}

/**
 * Hace la llamada y, si el servicio pide confirmación, pregunta a la persona y la repite con lo que decidió.
 * `ask` devuelve si la persona lo permitió. La respuesta final vuelve con el id que puso el motor.
 */
export async function callWithConfirm(c: Call, post: (body: string) => Promise<{ status: number; text: string; contentType: string }>, ask: (q: Question) => Promise<boolean>): Promise<{ status: number; body: any }> {
  const fail = (message: string) => ({ status: 200, body: { jsonrpc: "2.0", id: c.id, result: { content: [{ type: "text", text: message }], isError: true } } });
  let next = withConfirm(c);
  for (let round = 0; ; round++) {
    const r = await post(JSON.stringify(next));
    const m = rpcAnswer(r.text, r.contentType);
    if (!m) return r.status >= 400 ? { status: r.status, body: { jsonrpc: "2.0", id: c.id, error: { code: -32000, message: `El servicio contestó ${r.status}.` } } } : fail("El servicio dio una respuesta que no se entiende. Comprueba si se hizo antes de repetirlo.");
    if (m.result?.resultType !== "input_required") return { status: r.status, body: { ...m, id: c.id } };
    const q = question(c.params.name, m.result);
    if (!q) return fail("El servicio pide algo que Excubia todavía no sabe preguntar. No se hizo nada.");
    if (round >= ROUNDS) return fail("El servicio volvió a pedir confirmación varias veces. No se hizo nada.");
    const choice = (await ask({ tool: q.tool, pregunta: q.pregunta, detalle: q.detalle })) ? "ALLOW_ONCE" : "DENY_ONCE";
    next = withConfirm(c, { requestState: m.result.requestState, inputResponses: { [q.key]: { action: "accept", content: { [q.field]: choice } } } });
  }
}
