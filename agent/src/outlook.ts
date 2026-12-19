// Outlook (Outlook.com, Hotmail y cuentas de trabajo) como servidor MCP local: Microsoft no tiene uno oficial para cuentas
// personales. Escucha solo en 127.0.0.1 y no guarda nada: cada petición trae la clave de acceso de esta hora (la pone
// Excubia, que guarda el permiso) y con ella habla con Microsoft Graph. Enviar, mover o borrar pasan por la tarjeta de
// Excubia como cualquier otra herramienta que cambia algo.
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { Integration } from "./protocol.ts";

const GRAPH = "https://graph.microsoft.com/v1.0";
const LIST_FIELDS = "id,subject,from,receivedDateTime,isRead,hasAttachments,bodyPreview";
const MAX_BODY = 20_000;

type Schema = { type: "object"; properties: Record<string, unknown>; required?: string[] };
type Tool = { name: string; description: string; inputSchema: Schema };

const recipients = { type: "string", description: "Direcciones separadas por comas." };
const id = { type: "string", description: "El id del correo (sale en search_messages o list_drafts)." };
const folder = { type: "string", description: "inbox, sentitems, drafts, deleteditems, junkemail, archive o el id de una carpeta de list_folders." };

export const OUTLOOK_TOOLS: Tool[] = [
  { name: "search_messages", description: "Busca correos (los más recientes primero si no hay búsqueda). Devuelve id, asunto, remitente, fecha y un extracto.", inputSchema: { type: "object", properties: { query: { type: "string", description: "Palabras a buscar (remitente, asunto o texto). Vacío: los últimos." }, folder: { ...folder, description: `Carpeta (por defecto inbox). ${folder.description}` }, unread_only: { type: "boolean" }, top: { type: "number", description: "Cuántos (1-25, por defecto 10)." } } } },
  { name: "get_message", description: "Lee un correo entero (texto, remitente, destinatarios y fecha).", inputSchema: { type: "object", properties: { id }, required: ["id"] } },
  { name: "list_folders", description: "Las carpetas del buzón con cuántos correos y sin leer tiene cada una.", inputSchema: { type: "object", properties: {} } },
  { name: "list_drafts", description: "Los borradores, los más recientes primero.", inputSchema: { type: "object", properties: { top: { type: "number" } } } },
  { name: "create_draft", description: "Guarda un borrador (no lo envía).", inputSchema: { type: "object", properties: { to: recipients, cc: recipients, subject: { type: "string" }, body: { type: "string" } }, required: ["to", "subject", "body"] } },
  { name: "send_message", description: "Envía un correo nuevo.", inputSchema: { type: "object", properties: { to: recipients, cc: recipients, bcc: recipients, subject: { type: "string" }, body: { type: "string" } }, required: ["to", "subject", "body"] } },
  { name: "reply", description: "Responde a un correo (reply_all: a todos).", inputSchema: { type: "object", properties: { id, body: { type: "string" }, reply_all: { type: "boolean" } }, required: ["id", "body"] } },
  { name: "forward", description: "Reenvía un correo.", inputSchema: { type: "object", properties: { id, to: recipients, body: { type: "string" } }, required: ["id", "to"] } },
  { name: "move_message", description: "Mueve un correo a otra carpeta.", inputSchema: { type: "object", properties: { id, folder }, required: ["id", "folder"] } },
  { name: "trash_message", description: "Mueve un correo a Elementos eliminados.", inputSchema: { type: "object", properties: { id }, required: ["id"] } },
  { name: "mark_read", description: "Marca un correo como leído o no leído.", inputSchema: { type: "object", properties: { id, read: { type: "boolean" } }, required: ["id", "read"] } },
];

type Args = Record<string, unknown>;
type Fetch = typeof fetch;

const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));
const enc = encodeURIComponent;

/** «a@x.com, b@y.com» (o una lista) en la forma de Graph. */
export function toRecipients(v: unknown): Array<{ emailAddress: { address: string } }> {
  const list = Array.isArray(v) ? v.map(str) : str(v).split(/[,;]/);
  return list.map((a) => a.trim()).filter(Boolean).map((address) => ({ emailAddress: { address } }));
}

function need(a: Args, k: string): string {
  const v = str(a[k]).trim();
  if (!v) throw new Error(`Falta «${k}».`);
  return v;
}

function message(a: Args) {
  const to = toRecipients(a.to);
  if (!to.length) throw new Error("Falta a quién va («to»).");
  return { subject: str(a.subject), body: { contentType: "Text", content: str(a.body) }, toRecipients: to, ccRecipients: toRecipients(a.cc), bccRecipients: toRecipients(a.bcc) };
}

const who = (r: unknown) => (r as { emailAddress?: { name?: string; address?: string } } | undefined)?.emailAddress;
const person = (r: unknown) => { const e = who(r); return e ? (e.name && e.name !== e.address ? `${e.name} <${e.address}>` : str(e.address)) : ""; };

function summary(m: Record<string, unknown>) {
  return { id: m.id, asunto: m.subject, de: person(m.from), fecha: m.receivedDateTime, leido: m.isRead, adjuntos: m.hasAttachments, extracto: m.bodyPreview };
}

async function graph(f: Fetch, token: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<any> {
  const r = await f(`${GRAPH}${path}`, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}), ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  const data = text ? (() => { try { return JSON.parse(text); } catch { return text; } })() : undefined;
  if (!r.ok) {
    const e = data?.error;
    if (r.status === 401) throw new Error("Microsoft no aceptó el permiso: vuelve a entrar en Integraciones → Outlook.");
    throw new Error(`Outlook respondió ${r.status}${e?.code ? ` (${e.code})` : ""}: ${e?.message ?? str(data).slice(0, 300)}`);
  }
  return data;
}

/** Ejecuta una herramienta y devuelve el texto para el modelo. */
export async function callTool(name: string, a: Args, token: string, f: Fetch = fetch): Promise<string> {
  const top = Math.min(25, Math.max(1, Number(a.top) || 10));
  switch (name) {
    case "search_messages": {
      const where = a.folder ? `/me/mailFolders/${enc(str(a.folder))}/messages` : "/me/mailFolders/inbox/messages";
      const q = str(a.query).trim();
      // $search no admite $orderby ni $filter: con búsqueda, el orden es el de Graph (relevancia y fecha).
      const params = q
        ? `$search=${enc(`"${q.replace(/"/g, "")}"`)}&$top=${top}&$select=${LIST_FIELDS}`
        : `$top=${top}&$select=${LIST_FIELDS}&$orderby=receivedDateTime desc${a.unread_only ? "&$filter=isRead eq false" : ""}`;
      const d = await graph(f, token, "GET", `${q && !a.folder ? "/me/messages" : where}?${params}`);
      let list = (d.value ?? []) as Array<Record<string, unknown>>;
      if (q && a.unread_only) list = list.filter((m) => m.isRead === false);
      return JSON.stringify(list.map(summary));
    }
    case "get_message": {
      const m = await graph(f, token, "GET", `/me/messages/${enc(need(a, "id"))}?$select=id,subject,from,toRecipients,ccRecipients,receivedDateTime,isRead,hasAttachments,body`, undefined, { prefer: 'outlook.body-content-type="text"' });
      const body = str(m.body?.content);
      return JSON.stringify({ id: m.id, asunto: m.subject, de: person(m.from), para: (m.toRecipients ?? []).map(person), cc: (m.ccRecipients ?? []).map(person), fecha: m.receivedDateTime, leido: m.isRead, adjuntos: m.hasAttachments, texto: body.length > MAX_BODY ? `${body.slice(0, MAX_BODY)}…` : body });
    }
    case "list_folders": {
      const d = await graph(f, token, "GET", "/me/mailFolders?$top=100&$select=id,displayName,totalItemCount,unreadItemCount");
      return JSON.stringify((d.value ?? []).map((x: any) => ({ id: x.id, nombre: x.displayName, correos: x.totalItemCount, sinLeer: x.unreadItemCount })));
    }
    case "list_drafts": {
      const d = await graph(f, token, "GET", `/me/mailFolders/drafts/messages?$top=${top}&$select=id,subject,toRecipients,lastModifiedDateTime,bodyPreview&$orderby=lastModifiedDateTime desc`);
      return JSON.stringify((d.value ?? []).map((m: any) => ({ id: m.id, asunto: m.subject, para: (m.toRecipients ?? []).map(person), cambiado: m.lastModifiedDateTime, extracto: m.bodyPreview })));
    }
    case "create_draft": {
      const m = await graph(f, token, "POST", "/me/messages", message(a));
      return `Borrador guardado (id ${m.id}). No se envió.`;
    }
    case "send_message":
      await graph(f, token, "POST", "/me/sendMail", { message: message(a), saveToSentItems: true });
      return "Enviado.";
    case "reply":
      await graph(f, token, "POST", `/me/messages/${enc(need(a, "id"))}/${a.reply_all ? "replyAll" : "reply"}`, { comment: str(a.body) });
      return "Respuesta enviada.";
    case "forward": {
      const to = toRecipients(a.to);
      if (!to.length) throw new Error("Falta a quién va («to»).");
      await graph(f, token, "POST", `/me/messages/${enc(need(a, "id"))}/forward`, { comment: str(a.body), toRecipients: to });
      return "Reenviado.";
    }
    case "move_message": {
      const m = await graph(f, token, "POST", `/me/messages/${enc(need(a, "id"))}/move`, { destinationId: need(a, "folder") });
      return `Movido (nuevo id ${m.id}).`;
    }
    case "trash_message":
      await graph(f, token, "POST", `/me/messages/${enc(need(a, "id"))}/move`, { destinationId: "deleteditems" });
      return "Movido a Elementos eliminados.";
    case "mark_read":
      await graph(f, token, "PATCH", `/me/messages/${enc(need(a, "id"))}`, { isRead: a.read !== false });
      return a.read !== false ? "Marcado como leído." : "Marcado como no leído.";
    default:
      throw new Error(`No existe la herramienta ${name}.`);
  }
}

type Rpc = { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: any };

/** Una petición JSON-RPC de MCP; sin id (notificación), nada que contestar. */
export async function handleRpc(req: Rpc, token: string, f: Fetch = fetch): Promise<object | undefined> {
  if (req.id === undefined || req.id === null) return undefined;
  const ok = (result: unknown) => ({ jsonrpc: "2.0", id: req.id, result });
  switch (req.method) {
    case "initialize":
      return ok({ protocolVersion: req.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "excubia-outlook", version: "1.0.0" } });
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: OUTLOOK_TOOLS });
    case "tools/call":
      try {
        return ok({ content: [{ type: "text", text: await callTool(str(req.params?.name), req.params?.arguments ?? {}, token, f) }] });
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
export function startServer(f: Fetch = fetch): Promise<{ url: string; close: () => void }> {
  const server = http.createServer(async (req, res) => {
    if (req.method !== "POST" || !req.url?.startsWith("/outlook")) {
      res.writeHead(405, { allow: "POST" }).end();
      return;
    }
    const token = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? "")?.[1];
    if (!token) {
      res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ error: "Falta la clave de acceso de Outlook." }));
      return;
    }
    let body: Rpc | Rpc[];
    try {
      body = JSON.parse(await readBody(req));
    } catch {
      res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "JSON no válido" } }));
      return;
    }
    const out = Array.isArray(body) ? (await Promise.all(body.map((r) => handleRpc(r, token, f)))).filter(Boolean) : await handleRpc(body, token, f);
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

/** Las integraciones con dirección «excubia://…» pasan a la del servidor local (que arranca la primera vez). */
export async function localIntegrations(list: Integration[] | undefined): Promise<Integration[] | undefined> {
  if (!list?.some((i) => i.url.startsWith("excubia://"))) return list;
  local ??= startServer();
  const base = (await local).url;
  return list.map((i) => (i.url.startsWith("excubia://") ? { ...i, url: `${base}/${i.url.slice("excubia://".length)}` } : i));
}
