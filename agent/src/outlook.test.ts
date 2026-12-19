import { describe, expect, it } from "vitest";
import type { Integration } from "./protocol.ts";
import { callTool, handleRpc, localIntegrations, startServer, toRecipients } from "./outlook.ts";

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
    expect(calls[0].body).toEqual({ saveToSentItems: true, message: { subject: "S", body: { contentType: "Text", content: "Hola" }, toRecipients: toRecipients("a@x.com,b@y.com"), ccRecipients: [], bccRecipients: [] } });
  });

  it("sin destinatario no envía nada", async () => {
    const { f, calls } = fakeGraph();
    await expect(callTool("send_message", { to: " ", subject: "S", body: "x" }, "T", f)).rejects.toThrow(/a quién/);
    expect(calls).toHaveLength(0);
  });

  it("un permiso caducado se explica en palabras de la persona", async () => {
    const { f } = fakeGraph(() => ({ status: 401, json: { error: { code: "InvalidAuthenticationToken" } } }));
    const r: any = await handleRpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_folders", arguments: {} } }, "T", f);
    expect(r.result.isError).toBe(true);
    expect(r.result.content[0].text).toMatch(/vuelve a entrar/);
  });

  it("habla MCP: initialize, tools/list y las notificaciones sin respuesta", async () => {
    const init: any = await handleRpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } }, "T");
    expect(init.result).toMatchObject({ protocolVersion: "2025-03-26", capabilities: { tools: {} } });
    const list: any = await handleRpc({ jsonrpc: "2.0", id: 2, method: "tools/list" }, "T");
    expect(list.result.tools.map((t: any) => t.name)).toContain("send_message");
    expect(await handleRpc({ jsonrpc: "2.0", method: "notifications/initialized" }, "T")).toBeUndefined();
  });

  it("el servidor local exige la clave y contesta por HTTP", async () => {
    const { f } = fakeGraph(() => ({ json: { value: [{ id: "f", displayName: "Bandeja de entrada", totalItemCount: 2, unreadItemCount: 1 }] } }));
    const s = await startServer(f);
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

  it("las integraciones excubia:// pasan a la dirección del servidor local; las demás no cambian", async () => {
    const list: Integration[] = [
      { id: "outlook", url: "excubia://outlook", headers: { Authorization: "Bearer T" }, lectura: false, libres: [] },
      { id: "context7", url: "https://mcp.context7.com/mcp", headers: {}, lectura: true, libres: [] },
    ];
    const out = (await localIntegrations(list))!;
    expect(out[0].url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/outlook$/);
    expect(out[1]).toBe(list[1]);
    expect(await localIntegrations(undefined)).toBeUndefined();
  });
});
