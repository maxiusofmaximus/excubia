// Los servidores MCP locales de Excubia (Outlook, documentos): uno solo en 127.0.0.1, una ruta por servicio. Así
// cualquier motor (Claude, Opencode, Codex) los usa igual que un servidor remoto, y la tarjeta de Excubia decide.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { callDocumentTool, DOCUMENT_TOOLS } from "./documents.ts";
import { callGmailPlus, GMAIL_PLUS_TOOLS } from "./gmailplus.ts";
import { callTool as callOutlook, OUTLOOK_TOOLS } from "./outlook.ts";
import type { Integration } from "./protocol.ts";
import { callReminderTool, REMINDER_TOOLS } from "./reminders.ts";

type Tool = { name: string; description: string; inputSchema: object };
export type Service = { tools: Tool[]; call: (name: string, args: Record<string, unknown>, token: string, ctx: { conversationId?: string }) => Promise<string>; needsToken: boolean };

/** Adónde va un aviso de problema_avisar: main lo lleva a la conversación que corre (con Claude va dentro del agente). */
let problemSink: ((conversationId: string, que: string, porque: string) => void) | undefined;
export function onProblem(f: (conversationId: string, que: string, porque: string) => void): void {
  problemSink = f;
}

const PROBLEM_TOOLS: Tool[] = [{
  name: "problema_avisar",
  description: "Avisa de que no puedes seguir porque te falta un acceso, una credencial o un archivo que la persona tiene que darte. No la uses para preguntas o aclaraciones: esas van en tu respuesta. No incluyas nunca valores secretos.",
  inputSchema: { type: "object", properties: { que: { type: "string", description: "Qué falta, en una frase" }, porque: { type: "string", description: "Para qué lo necesitas" } }, required: ["que", "porque"] },
}];

export const SERVICES: Record<string, Service> = {
  excubia: { tools: PROBLEM_TOOLS, call: async (_n, a, _t, ctx) => (problemSink?.(ctx.conversationId ?? "principal", String(a.que ?? ""), String(a.porque ?? "")), "Aviso entregado. Para aquí hasta que la persona responda."), needsToken: false },
  outlook: { tools: OUTLOOK_TOOLS, call: (n, a, t) => callOutlook(n, a, t), needsToken: true },
  documentos: { tools: DOCUMENT_TOOLS, call: (n, a) => callDocumentTool(n, a), needsToken: false },
  gmail_excubia: { tools: GMAIL_PLUS_TOOLS, call: (n, a, t) => callGmailPlus(n, a, t), needsToken: true },
  recordatorios: { tools: REMINDER_TOOLS, call: (n, a, _t, ctx) => callReminderTool(n, a, ctx), needsToken: false },
};

/** Documentos va siempre: no necesita cuenta. Leer pasa sin tarjeta; crear o reemplazar un archivo, con ella. */
export const DOCUMENTS: Integration = { id: "documentos", url: "excubia://documentos", headers: {}, lectura: false, libres: ["word_leer", "excel_leer", "pdf_leer"] };

type Rpc = { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: any };

/** Una petición JSON-RPC de MCP; sin id (notificación), nada que contestar. */
export async function handleRpc(service: Service, req: Rpc, token: string, ctx: { conversationId?: string } = {}): Promise<object | undefined> {
  if (req.id === undefined || req.id === null) return undefined;
  const ok = (result: unknown) => ({ jsonrpc: "2.0", id: req.id, result });
  switch (req.method) {
    case "initialize":
      return ok({ protocolVersion: req.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "excubia-local", version: "1.0.0" } });
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: service.tools });
    case "tools/call":
      try {
        return ok({ content: [{ type: "text", text: await service.call(String(req.params?.name ?? ""), req.params?.arguments ?? {}, token, ctx) }] });
      } catch (e) {
        return ok({ content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }], isError: true });
      }
    default:
      return { jsonrpc: "2.0", id: req.id, error: { code: -32601, message: `Método desconocido: ${req.method}` } };
  }
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let s = "";
    req.setEncoding("utf8");
    req.on("data", (c) => { s += c; if (s.length > 1_000_000) req.destroy(); });
    req.on("end", () => resolve(s));
    req.on("error", reject);
  });
}

/** El servidor (Streamable HTTP sin sesión: cada POST se contesta con JSON). Devuelve su dirección base. */
export function startServer(services: Record<string, Service> = SERVICES): Promise<{ url: string; close: () => void }> {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const service = services[url.pathname.split("/")[1] ?? ""];
    const ctx = { conversationId: url.searchParams.get("c") ?? undefined };
    if (req.method !== "POST" || !service) {
      res.writeHead(405, { allow: "POST" }).end();
      return;
    }
    const token = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? "")?.[1] ?? "";
    if (service.needsToken && !token) {
      res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ error: "Falta la clave de acceso." }));
      return;
    }
    let body: Rpc | Rpc[];
    try {
      body = JSON.parse(await readBody(req));
    } catch {
      res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "JSON no válido" } }));
      return;
    }
    const out = Array.isArray(body) ? (await Promise.all(body.map((r) => handleRpc(service, r, token, ctx)))).filter(Boolean) : await handleRpc(service, body, token, ctx);
    if (!out || (Array.isArray(out) && !out.length)) {
      res.writeHead(202).end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(out));
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve({ url: `http://127.0.0.1:${port}`, close: () => server.close() });
    });
  });
}

let local: Promise<{ url: string }> | undefined;

/** Añade Documentos y pasa las direcciones «excubia://…» a las del servidor local (que arranca la primera vez). */
export async function localIntegrations(list: Integration[] | undefined, conversationId?: string, engine?: string): Promise<Integration[]> {
  const all = [...(list ?? []).filter((i) => !["documentos", "gmail_excubia", "recordatorios", "excubia"].includes(i.id)), DOCUMENTS];
  // problema_avisar: Claude lo tiene dentro del agente; los demás motores, aquí, con el mismo nombre.
  const c = conversationId ? `?c=${encodeURIComponent(conversationId)}` : "";
  if (engine && engine !== "claude") all.push({ id: "excubia", url: `excubia://excubia${c}`, headers: {}, lectura: false, libres: ["problema_avisar"] });
  // Recordatorios: la dirección lleva la conversación, para avisar en ella cuando toque.
  all.push({ id: "recordatorios", url: `excubia://recordatorios${conversationId ? `?c=${encodeURIComponent(conversationId)}` : ""}`, headers: {}, lectura: false, libres: ["recordatorio_crear", "recordatorio_listar", "recordatorio_borrar"] });
  // Con Gmail conectado, su complemento de Excubia (seguridad, adjuntos del PC, formato) va con la misma cuenta.
  const gmail = list?.find((i) => i.id === "gmail");
  if (gmail) all.push({ id: "gmail_excubia", url: "excubia://gmail_excubia", headers: gmail.headers, lectura: false, libres: ["search_mail", "check_message", "download_attachment"] });
  local ??= startServer();
  const base = (await local).url;
  return all.map((i) => (i.url.startsWith("excubia://") ? { ...i, url: `${base}/${i.url.slice("excubia://".length)}` } : i));
}
