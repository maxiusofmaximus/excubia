// Los servidores MCP locales de Excubia (Outlook, documentos): uno solo en 127.0.0.1, una ruta por servicio. Así
// cualquier motor (Claude, Opencode, Codex) los usa igual que un servidor remoto, y la tarjeta de Excubia decide.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { callHeaders, callWithConfirm, toolCall, type Question } from "./confirm.ts";
import { callDocumentTool, DOCUMENT_TOOLS } from "./documents.ts";
import { callGmailPlus, GMAIL_PLUS_TOOLS } from "./gmailplus.ts";
import { callGithubUp, GITHUB_UP_TOOLS } from "./githubup.ts";
import { callOneDrive, ONEDRIVE_TOOLS } from "./onedrive.ts";
import { callTool as callOutlook, OUTLOOK_TOOLS } from "./outlook.ts";
import { freshHeaders, guard, guardedUrl, isPass, wakeHeaders } from "./keys.ts";
import { applyChange, hideReplaced } from "./mail.ts";
import type { Scheduled } from "./mailqueue.ts";
import { callPhotos, PHOTO_TOOLS } from "./photos.ts";
import { callProgress, PROGRESS_TOOLS } from "./progress.ts";
import type { Integration } from "./protocol.ts";
import { callReminderTool, REMINDER_TOOLS } from "./reminders.ts";
import { callSecurity, SECURITY_TOOLS } from "./security.ts";
import { callWhatsapp, WHATSAPP_TOOLS } from "./whatsapp.ts";

type Tool = { name: string; description: string; inputSchema: object };
export type Service = { tools: Tool[]; call: (name: string, args: Record<string, unknown>, token: string, ctx: { conversationId?: string }) => Promise<string>; needsToken: boolean };

/** Adónde va un aviso de problema_avisar: main lo lleva a la conversación que corre (con Claude va dentro del agente). */
let problemSink: ((conversationId: string, que: string, porque: string) => void) | undefined;
export function onProblem(f: (conversationId: string, que: string, porque: string) => void): void {
  problemSink = f;
}

/** Enseña a la persona la confirmación que pide un servicio. Sin nadie a quien preguntar, es que no. */
type Confirm = (conversationId: string, q: Question, signal: AbortSignal) => Promise<boolean>;
let confirmSink: Confirm | undefined;
export function onConfirm(f: Confirm | undefined): void {
  confirmSink = f;
}

const PROBLEM_TOOLS: Tool[] = [{
  name: "problema_avisar",
  description: "Avisa de que no puedes seguir porque te falta un acceso, una credencial o un archivo que la persona tiene que darte. No la uses para preguntas o aclaraciones: esas van en tu respuesta. No incluyas nunca valores secretos.",
  inputSchema: { type: "object", properties: { que: { type: "string", description: "Qué falta, en una frase" }, porque: { type: "string", description: "Para qué lo necesitas" } }, required: ["que", "porque"] },
}];

const bearer = (h: Record<string, string> | undefined) => /^Bearer\s+(.+)$/i.exec(h?.Authorization ?? "")?.[1];
const MAIL: Record<string, Service["call"]> = {
  outlook: (n, a, t, ctx) => callOutlook(n, a, t, undefined, ctx),
  gmail_excubia: (n, a, t, ctx) => callGmailPlus(n, a, t, undefined, ctx),
};

/** Un correo, con lo que la persona cambió en la tarjeta: puede salir por la otra cuenta. */
const mailCall = (service: string): Service["call"] => async (name, args, token, ctx) => {
  const m = applyChange(ctx.conversationId ?? "principal", service, name, args);
  let t: string | undefined = token;
  if (m.service !== service && !(t = bearer(await freshHeaders(ACCOUNT[m.service])))) throw new Error(`No se envió: ${RECONNECT}`);
  try {
    return (await MAIL[m.service](name, m.args, t, ctx)) + m.note;
  } catch (e) {
    throw new Error(`${e instanceof Error ? e.message : String(e)}${m.note}`);
  }
};

/** Envía un correo de Gmail que Excubia tenía programado. */
export async function sendScheduled(s: Scheduled): Promise<"enviado" | "sin-pase"> {
  const t = bearer(await wakeHeaders("gmail"));
  if (!t) return "sin-pase";
  await callGmailPlus(s.tool ?? "send_message", s.args ?? {}, t);
  return "enviado";
}

export const SERVICES: Record<string, Service> = {
  excubia: { tools: PROBLEM_TOOLS, call: async (_n, a, _t, ctx) => (problemSink?.(ctx.conversationId ?? "principal", String(a.que ?? ""), String(a.porque ?? "")), "Aviso entregado. Para aquí hasta que la persona responda."), needsToken: false },
  outlook: { tools: OUTLOOK_TOOLS, call: mailCall("outlook"), needsToken: true },
  onedrive: { tools: ONEDRIVE_TOOLS, call: (n, a, t) => callOneDrive(n, a, t), needsToken: true },
  github_excubia: { tools: GITHUB_UP_TOOLS, call: (n, a, t) => callGithubUp(n, a, t), needsToken: true },
  documentos: { tools: DOCUMENT_TOOLS, call: (n, a) => callDocumentTool(n, a), needsToken: false },
  gmail_excubia: { tools: GMAIL_PLUS_TOOLS, call: mailCall("gmail_excubia"), needsToken: true },
  recordatorios: { tools: REMINDER_TOOLS, call: (n, a, _t, ctx) => callReminderTool(n, a, ctx), needsToken: false },
  whatsapp: { tools: WHATSAPP_TOOLS, call: callWhatsapp, needsToken: false },
  seguridad: { tools: SECURITY_TOOLS, call: callSecurity, needsToken: false },
  fotos: { tools: PHOTO_TOOLS, call: (n, a, _t, ctx) => callPhotos(n, a, ctx), needsToken: false },
  progreso: { tools: PROGRESS_TOOLS, call: (n, a, _t, ctx) => callProgress(n, a, ctx), needsToken: false },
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

/** Con qué cuenta trabaja cada servicio local. */
const ACCOUNT: Record<string, string> = { outlook: "outlook", gmail_excubia: "gmail" };
const RECONNECT = "Excubia no tiene permiso vigente para esta cuenta. La persona tiene que volver a conectarla en Integraciones (o no hay internet).";
const MAX_BODY = 50_000_000;

function unauthorized(res: http.ServerResponse, error: string): void {
  res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ error }));
}

/** Una herramienta: si el servicio pide confirmar, se pregunta a la persona. Mientras, la conexión sigue viva. */
async function confirmed(id: string, conversationId: string, target: string, call: NonNullable<ReturnType<typeof toolCall>>, res: http.ServerResponse): Promise<void> {
  const gone = new AbortController();
  res.on("close", () => gone.abort());
  let beat: NodeJS.Timeout | undefined;
  try {
    const out = await callWithConfirm(
      call,
      async (body) => {
        // El pase, en cada vuelta: la tarjeta pudo esperar más de una hora.
        const auth = await freshHeaders(id);
        if (!auth) return { status: 401, text: JSON.stringify({ jsonrpc: "2.0", id: call.id, error: { code: -32001, message: RECONNECT } }), contentType: "application/json" };
        gone.signal.throwIfAborted();
        const r = await fetch(target, { method: "POST", headers: { ...callHeaders(call.params.name), ...auth }, body, redirect: "manual", signal: gone.signal });
        return { status: r.status, text: await r.text(), contentType: r.headers.get("content-type") ?? "" };
      },
      async (q) => {
        if (!res.headersSent) res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
        res.write(": esperando a la persona\n\n");
        beat ??= setInterval(() => res.write(": esperando a la persona\n\n"), 15_000);
        return (await confirmSink?.(conversationId, { ...q, tool: `mcp__${id}__${q.tool}` }, gone.signal)) ?? false;
      },
    );
    if (res.headersSent) res.end(`event: message\ndata: ${JSON.stringify(out.body)}\n\n`);
    else res.writeHead(out.status, { "content-type": "application/json" }).end(JSON.stringify(out.body));
  } finally {
    clearInterval(beat);
  }
}

/** Pasa una llamada al servidor oficial con el pase vigente. Solo a la dirección del catálogo y solo con el pase de Excubia. */
async function relay(id: string, conversationId: string, req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const target = guardedUrl(id);
  if (!target || !isPass(req.headers.authorization)) return unauthorized(res, "Falta la clave de acceso.");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) return void res.writeHead(413).end();
    chunks.push(c as Buffer);
  }
  const auth = await freshHeaders(id);
  if (!auth) return unauthorized(res, RECONNECT);
  const call = req.method === "POST" ? toolCall(Buffer.concat(chunks).toString("utf8")) : undefined;
  // Con sesión (AWS), el servicio habla la versión anterior de MCP: la llamada pasa tal cual, con su sesión. Su confirmación no existe ahí.
  if (call && !req.headers["mcp-session-id"]) return confirmed(id, conversationId, target, call, res);
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers)) if (/^(accept|content-type|last-event-id|mcp-.+)$/.test(k) && typeof v === "string") headers[k] = v;
  const gone = new AbortController();
  res.on("close", () => gone.abort());
  const send = () => fetch(target, { method: req.method, headers: { ...headers, ...auth }, body: chunks.length ? Buffer.concat(chunks) : undefined, redirect: "manual", signal: gone.signal });
  // Un corte al conectar deja la integración fuera de todo el turno: se prueba otra vez. Una herramienta no se repite nunca.
  const r = await send().catch(async (e) => {
    if (call) throw e;
    await new Promise((ok) => setTimeout(ok, 700));
    if (gone.signal.aborted) throw e;
    return send();
  });
  const back: Record<string, string> = {};
  r.headers.forEach((v, k) => { if (/^(content-type|cache-control|allow|retry-after|mcp-.+)$/.test(k)) back[k] = v; });
  const listing = req.method === "POST" && /"method"\s*:\s*"tools\/list"/.test(Buffer.concat(chunks).toString("utf8"));
  if (listing && r.ok) return void res.writeHead(r.status, back).end(hideReplaced(id, await r.text()));
  res.writeHead(r.status, back);
  if (!r.body) return void res.end();
  Readable.fromWeb(r.body as any).on("error", () => res.destroy()).pipe(res);
}

/** El servidor (Streamable HTTP sin sesión: cada POST se contesta con JSON). Devuelve su dirección base. */
export function startServer(services: Record<string, Service> = SERVICES): Promise<{ url: string; close: () => void }> {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const [, name = "", id = ""] = url.pathname.split("/");
    if (name === "remoto") {
      await relay(id, url.searchParams.get("c") ?? "principal", req, res).catch(() => { if (res.headersSent) res.destroy(); else res.writeHead(502, { "content-type": "application/json" }).end(JSON.stringify({ error: "No se pudo llegar al servicio." })); });
      return;
    }
    const service = services[name];
    const ctx = { conversationId: url.searchParams.get("c") ?? undefined };
    if (req.method !== "POST" || !service) {
      res.writeHead(405, { allow: "POST" }).end();
      return;
    }
    const passed = service.needsToken && isPass(req.headers.authorization);
    const auth = passed ? (await freshHeaders(ACCOUNT[name] ?? name))?.Authorization : req.headers.authorization;
    const token = /^Bearer\s+(.+)$/i.exec(auth ?? "")?.[1] ?? "";
    if (service.needsToken && !token) return unauthorized(res, passed ? RECONNECT : "Falta la clave de acceso.");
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
  const mine = (list ?? []).map((i) => guard(i));
  const all = [...mine.filter((i) => !["documentos", "gmail_excubia", "recordatorios", "whatsapp", "fotos", "progreso", "seguridad", "github_excubia", "excubia"].includes(i.id)), DOCUMENTS];
  // problema_avisar: Claude lo tiene dentro del agente; los demás motores, aquí, con el mismo nombre.
  const c = conversationId ? `?c=${encodeURIComponent(conversationId)}` : "";
  if (engine && engine !== "claude") all.push({ id: "excubia", url: `excubia://excubia${c}`, headers: {}, lectura: false, libres: ["problema_avisar"] });
  // Recordatorios: la dirección lleva la conversación, para avisar en ella cuando toque.
  all.push({ id: "recordatorios", url: `excubia://recordatorios${conversationId ? `?c=${encodeURIComponent(conversationId)}` : ""}`, headers: {}, lectura: false, libres: ["recordatorio_crear", "recordatorio_listar", "recordatorio_borrar"] });
  // WhatsApp solo prepara un enlace: no envía nada, así que no lleva tarjeta.
  all.push({ id: "whatsapp", url: "excubia://whatsapp", headers: {}, lectura: false, libres: ["whatsapp_preparar"] });
  // Fotos de referencia: solo baja imágenes de internet para enseñarlas, como leer una página.
  all.push({ id: "seguridad", url: "excubia://seguridad", headers: {}, lectura: true, libres: ["programas_ver"] });
  all.push({ id: "fotos", url: `excubia://fotos${c}`, headers: {}, lectura: false, libres: ["fotos_buscar", "fotos_mostrar"] });
  // La barra de un trabajo largo: solo dice qué carpeta mirar.
  all.push({ id: "progreso", url: `excubia://progreso${c}`, headers: {}, lectura: false, libres: ["progreso_mostrar"] });
  // Con Gmail conectado, su complemento de Excubia (seguridad, adjuntos del PC, formato) va con la misma cuenta.
  const gmail = mine.find((i) => i.id === "gmail");
  if (gmail) all.push({ id: "gmail_excubia", url: `excubia://gmail_excubia${c}`, headers: gmail.headers, lectura: false, libres: ["search_mail", "check_message", "download_attachment", "list_scheduled"] });
  // Con GitHub conectado, subir archivos del PC y activar Pages: el servidor oficial no lee el disco.
  const github = mine.find((i) => i.id === "github_cambios");
  if (github) all.push({ id: "github_excubia", url: "excubia://github_excubia", headers: { Authorization: github.headers.Authorization }, lectura: false, libres: [] });
  local ??= startServer();
  const base = (await local).url;
  // La conversación, para casar un correo con lo que la persona corrigió en su tarjeta.
  for (const i of all) if (i.url === "excubia://outlook") i.url += c;
  return all.map((i) => (i.url.startsWith("excubia://") ? { ...i, url: `${base}/${i.url.slice("excubia://".length)}` } : i.renueva ? { ...i, url: `${base}/remoto/${i.id}${c}` } : i));
}
