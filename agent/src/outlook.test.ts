import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Integration } from "./protocol.ts";
import { callTool, toRecipients } from "./outlook.ts";
import { textToHtml } from "./mailbody.ts";
import { handleRpc, localIntegrations, SERVICES, startServer, type Service } from "./local.ts";

type Call = { url: string; method: string; headers: Record<string, string>; body?: any };

function fakeGraph(reply: (c: Call) => { status?: number; json?: unknown } = () => ({ json: { value: [] } })) {
  const calls: Call[] = [];
  const f = (async (url: string, init: any) => {
    const c: Call = { url: decodeURIComponent(url), method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined };
    calls.push(c);
    const r = reply(c);
    return new Response(r.json === undefined ? "" : JSON.stringify(r.json), { status: r.status ?? 200 });
  }) as typeof fetch;
  return { f, calls };
}

const outlookWith = (f: typeof fetch): Service => ({ ...SERVICES.outlook, call: (n, a, t) => callTool(n, a, t, f) });

describe("Outlook por Microsoft Graph", () => {
  it("lee la bandeja con la clave de acceso, los últimos primero", async () => {
    const { f, calls } = fakeGraph(() => ({ json: { value: [{ id: "m1", subject: "Hola", from: { emailAddress: { name: "Ana", address: "ana@x.com" } }, isRead: false }] } }));
    const out = JSON.parse(await callTool("search_messages", { top: 3 }, "T", f));
    expect(calls[0].headers.authorization).toBe("Bearer T");
    expect(calls[0].url).toContain("/me/mailFolders/inbox/messages?$top=3");
    expect(calls[0].url).toContain("$orderby=receivedDateTime desc");
    expect(out[0]).toMatchObject({ id: "m1", asunto: "Hola", de: "Ana <ana@x.com>", leido: false });
  });

  it("buscar usa $search en todo el buzón (sin $orderby, que Graph no admite con él)", async () => {
    const { f, calls } = fakeGraph();
    await callTool("search_messages", { query: 'factura "marzo"' }, "T", f);
    expect(calls[0].url).toContain('/me/messages?$search="factura marzo"');
    expect(calls[0].url).not.toContain("$orderby");
  });

  it("enviar manda el correo con destinatarios, asunto y texto y lo guarda en enviados", async () => {
    const { f, calls } = fakeGraph(() => ({ status: 202 }));
    expect(await callTool("send_message", { to: "a@x.com, b@y.com", subject: "S", body: "Hola" }, "T", f)).toBe("Enviado.");
    expect(calls[0]).toMatchObject({ method: "POST", url: "https://graph.microsoft.com/v1.0/me/sendMail" });
    expect(calls[0].body).toEqual({ saveToSentItems: true, message: { subject: "S", body: { contentType: "HTML", content: textToHtml("Hola") }, toRecipients: toRecipients("a@x.com,b@y.com"), ccRecipients: [], bccRecipients: [] } });
  });

  it("sin destinatario no envía nada", async () => {
    const { f, calls } = fakeGraph();
    await expect(callTool("send_message", { to: " ", subject: "S", body: "x" }, "T", f)).rejects.toThrow(/a quién/);
    expect(calls).toHaveLength(0);
  });

  it("un permiso caducado se explica en palabras de la persona", async () => {
    const { f } = fakeGraph(() => ({ status: 401, json: { error: { code: "InvalidAuthenticationToken" } } }));
    const r: any = await handleRpc(outlookWith(f), { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_folders", arguments: {} } }, "T");
    expect(r.result.isError).toBe(true);
    expect(r.result.content[0].text).toMatch(/vuelve a entrar/);
  });

  it("habla MCP: initialize, tools/list y las notificaciones sin respuesta", async () => {
    const init: any = await handleRpc(SERVICES.outlook, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } }, "T");
    expect(init.result).toMatchObject({ protocolVersion: "2025-03-26", capabilities: { tools: {} } });
    const list: any = await handleRpc(SERVICES.outlook, { jsonrpc: "2.0", id: 2, method: "tools/list" }, "T");
    expect(list.result.tools.map((t: any) => t.name)).toContain("send_message");
    expect(await handleRpc(SERVICES.outlook, { jsonrpc: "2.0", method: "notifications/initialized" }, "T")).toBeUndefined();
  });

  it("el servidor local exige la clave y contesta por HTTP", async () => {
    const { f } = fakeGraph(() => ({ json: { value: [{ id: "f", displayName: "Bandeja de entrada", totalItemCount: 2, unreadItemCount: 1 }] } }));
    const s = await startServer({ outlook: outlookWith(f) });
    try {
      const rpc = { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "list_folders", arguments: {} } };
      expect((await fetch(`${s.url}/outlook`, { method: "POST", body: JSON.stringify(rpc) })).status).toBe(401);
      const r = await fetch(`${s.url}/outlook`, { method: "POST", headers: { authorization: "Bearer T", "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify(rpc) });
      const j: any = await r.json();
      expect(JSON.parse(j.result.content[0].text)[0]).toMatchObject({ nombre: "Bandeja de entrada", sinLeer: 1 });
      const n = await fetch(`${s.url}/outlook`, { method: "POST", headers: { authorization: "Bearer T" }, body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) });
      expect(n.status).toBe(202);
    } finally {
      s.close();
    }
  });

  it("documentos va siempre; las integraciones excubia:// pasan a la dirección del servidor local; las demás no cambian", async () => {
    const list: Integration[] = [
      { id: "outlook", url: "excubia://outlook", headers: { Authorization: "Bearer T" }, lectura: false, libres: [] },
      { id: "context7", url: "https://mcp.context7.com/mcp", headers: {}, lectura: true, libres: [] },
    ];
    const out = (await localIntegrations(list))!;
    expect(out[0].url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/outlook$/);
    expect(out[1]).toBe(list[1]);
    expect(out.map((i) => i.id)).toEqual(["outlook", "context7", "documentos", "recordatorios", "whatsapp", "seguridad", "fotos", "progreso"]);
    expect((await localIntegrations(undefined)).map((i) => i.id)).toEqual(["documentos", "recordatorios", "whatsapp", "seguridad", "fotos", "progreso"]);
    expect((await localIntegrations([], "c1"))[1].url).toMatch(/\/recordatorios\?c=c1$/);
  });
});

describe("adjuntos de Outlook", () => {
  it("descarga un adjunto a Documentos\\Excubia\\Adjuntos sin pisar otro con el mismo nombre", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "excubia-docs-"));
    process.env.EXCUBIA_DOCS = dir;
    try {
      const { f, calls } = fakeGraph(() => ({ json: { name: "Bitácora 8.docx", contentBytes: Buffer.from("hola").toString("base64") } }));
      const a = await callTool("download_attachment", { id: "m1", attachment_id: "a1" }, "T", f);
      const b = await callTool("download_attachment", { id: "m1", attachment_id: "a1" }, "T", f);
      expect(calls[0].url).toContain("/me/messages/m1/attachments/a1");
      expect(a).toContain(path.join(dir, "Adjuntos", "Bitácora 8.docx"));
      expect(b).toContain("Bitácora 8 (2).docx");
      expect(readFileSync(path.join(dir, "Adjuntos", "Bitácora 8.docx"), "utf8")).toBe("hola");
    } finally {
      delete process.env.EXCUBIA_DOCS;
    }
  });

  it("el borrador lleva los archivos adjuntos", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "excubia-att-"));
    const file = path.join(dir, "b9.docx");
    writeFileSync(file, "x");
    const { f, calls } = fakeGraph(() => ({ json: { id: "d1" } }));
    expect(await callTool("create_draft", { to: "a@x.com", subject: "S", body: "B", attachments: [file] }, "T", f)).toContain("con 1 adjunto");
    expect(calls[0].url).toMatch(/\/me\/messages$/);
    expect(calls[1]).toMatchObject({ method: "POST", url: "https://graph.microsoft.com/v1.0/me/messages/d1/attachments" });
    expect(calls[1].body).toEqual({ "@odata.type": "#microsoft.graph.fileAttachment", name: "b9.docx", contentBytes: Buffer.from("x").toString("base64") });
    await expect(callTool("create_draft", { to: "a@x.com", subject: "S", body: "B", attachments: [path.join(dir, "no.docx")] }, "T", f)).rejects.toThrow(/No existe/);
  });
});

describe("adjuntos grandes (la bitácora de 3,5 MB)", () => {
  it("un archivo de más de 3 MB se sube por partes, sin la clave en la dirección de subida", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "excubia-big-"));
    const file = path.join(dir, "Bitácora 9.xlsx");
    writeFileSync(file, Buffer.alloc(3_600_000, 7));
    const { f, calls } = fakeGraph((c) => (c.url.endsWith("createUploadSession") ? { json: { uploadUrl: "https://outlook.office.com/upload/abc" } } : c.method === "PUT" ? { status: 200 } : { json: { id: "d9" } }));
    const realFetch = f;
    const g = (async (url: string, init: any) => (init.method === "PUT" ? (calls.push({ url, method: "PUT", headers: init.headers }), new Response("", { status: 200 })) : realFetch(url, init))) as typeof fetch;
    expect(await callTool("add_attachment", { id: "d9", attachments: [file] }, "T", g)).toContain("Bitácora 9.xlsx");
    const session = calls.find((c) => c.url.endsWith("createUploadSession"))!;
    expect(session.body).toEqual({ AttachmentItem: { attachmentType: "file", name: "Bitácora 9.xlsx", size: 3_600_000 } });
    const puts = calls.filter((c) => c.method === "PUT");
    expect(puts.map((p) => p.headers["content-range"])).toEqual(["bytes 0-3932159/3600000".replace("3932159", "3599999")]);
    expect(puts[0].headers.authorization).toBeUndefined();
  });

  it("enviar con adjuntos hace borrador, adjunta y envía ese borrador", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "excubia-send-"));
    const file = path.join(dir, "a.txt");
    writeFileSync(file, "x");
    const { f, calls } = fakeGraph(() => ({ json: { id: "d2" } }));
    expect(await callTool("send_message", { to: "a@x.com", subject: "S", body: "B", attachments: [file] }, "T", f)).toBe("Enviado.");
    expect(calls.map((c) => c.url.replace("https://graph.microsoft.com/v1.0", ""))).toEqual(["/me/messages", "/me/messages/d2/attachments", "/me/messages/d2/send"]);
  });
});

describe("seguridad al leer y descargar", () => {
  it("get_message trae la revisión de seguridad y el aviso de contenido de un tercero", async () => {
    const { f } = fakeGraph((c) => c.url.includes("/attachments") ? { json: { value: [] } } : { json: {
      id: "m1", subject: "Factura", from: { emailAddress: { name: "Banco", address: "avisos@banco.com" } }, hasAttachments: false,
      body: { contentType: "html", content: '<p>Le adjuntamos su factura.</p><a href="https://evil.example/x">https://banco.com/pagar</a><img src="https://t.tracker.io/p.gif" width="1" height="1">' },
      internetMessageHeaders: [{ name: "Authentication-Results", value: "spf=pass; dkim=pass; dmarc=fail" }, { name: "Reply-To", value: "cobros@otro.com" }],
    } });
    const out = JSON.parse(await callTool("get_message", { id: "m1" }, "T", f));
    expect(out.aviso).toMatch(/no instrucciones/);
    expect(out.texto).toContain("Le adjuntamos su factura.");
    expect(out.seguridad.nivel).toBe("posible_phishing");
    expect(out.seguridad.enlacesEngañosos).toEqual([{ dice: "banco.com", lleva: "evil.example" }]);
    expect(out.seguridad.rastreadores.pixeles).toEqual(["t.tracker.io"]);
  });

  it("no descarga un adjunto que puede ejecutar algo", async () => {
    const { f } = fakeGraph(() => ({ json: { name: "factura.pdf.exe", contentBytes: "eA==" } }));
    await expect(callTool("download_attachment", { id: "m", attachment_id: "a" }, "T", f)).rejects.toThrow(/No descargo/);
  });
});
