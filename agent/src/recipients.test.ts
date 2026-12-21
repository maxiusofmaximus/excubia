import { describe, expect, it } from "vitest";
import { addresses, recipientNote } from "./recipients.ts";
import { callTool, withQuote } from "./outlook.ts";

const integrations = [
  { id: "outlook", url: "http://127.0.0.1:1/outlook", headers: { Authorization: "Bearer O" }, lectura: false, libres: [] },
  { id: "gmail", url: "https://gmailmcp.googleapis.com/mcp/v1", headers: { Authorization: "Bearer G" }, lectura: false, libres: [] },
];

/** Un buzón falso: conoce a quien está en `known`. */
function mailbox(known: string[], seen: string[] = []) {
  return (async (url: string, init: any) => {
    seen.push(`${init.headers.authorization} ${decodeURIComponent(url)}`);
    const hit = known.some((k) => decodeURIComponent(url).includes(k));
    if (url.includes("graph.microsoft.com")) return new Response(JSON.stringify({ value: hit ? [{ id: "1" }] : [] }));
    return new Response(JSON.stringify(hit ? { messages: [{ id: "1" }] } : { resultSizeEstimate: 0 }));
  }) as typeof fetch;
}

describe("aviso de destinatarios en la tarjeta", () => {
  it("las direcciones de para, CC y CCO, sin repetir ni nombres", () => {
    expect(addresses({ to: "Juan <JAlarcon@sena.edu.co>, b@x.com", cc: ["b@x.com"], bcc: "no-es-correo" })).toEqual(["jalarcon@sena.edu.co", "b@x.com"]);
  });

  it("Outlook: avisa de la dirección con la que nunca cruzaste correos (una letra cambiada)", async () => {
    const seen: string[] = [];
    const note = await recipientNote("mcp__outlook__send_message", { to: "jalarcon@sena.edu.co", cc: "seguimiento@sena.edu.com" }, integrations, mailbox(["jalarcon@sena.edu.co"], seen));
    expect(note).toBe("Ojo: nunca has cruzado correos con seguimiento@sena.edu.com. Revisa que la dirección esté bien escrita.");
    expect(seen[0]).toContain('Bearer O https://graph.microsoft.com/v1.0/me/messages?$search="participants:jalarcon@sena.edu.co"');
  });

  it("Gmail también, con su búsqueda", async () => {
    const seen: string[] = [];
    expect(await recipientNote("mcp__gmail__create_draft", { to: ["nuevo@x.com"] }, integrations, mailbox([], seen))).toMatch(/nuevo@x\.com/);
    expect(seen[0]).toContain("Bearer G https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=1&q=in:anywhere (from:nuevo@x.com OR to:nuevo@x.com");
  });

  it("todos conocidos, otra herramienta, sin clave o el buzón no contesta: nada", async () => {
    expect(await recipientNote("mcp__outlook__send_message", { to: "a@x.com" }, integrations, mailbox(["a@x.com"]))).toBeUndefined();
    expect(await recipientNote("mcp__outlook__trash_message", { to: "a@x.com" }, integrations, mailbox([]))).toBeUndefined();
    expect(await recipientNote("mcp__outlook__send_message", { to: "a@x.com" }, [], mailbox([]))).toBeUndefined();
    const down = (async () => new Response("", { status: 500 })) as unknown as typeof fetch;
    expect(await recipientNote("mcp__outlook__send_message", { to: "a@x.com" }, integrations, down)).toBeUndefined();
  });
});

describe("responder y reenviar con formato", () => {
  it("el texto nuevo va encima del hilo citado", () => {
    expect(withQuote("<html><body><div>Hola</div></body></html>", '<html><head></head><body dir="ltr"><hr>De: Juan</body></html>')).toBe('<html><head></head><body dir="ltr"><div>Hola</div><hr>De: Juan</body></html>');
  });

  it("responder: borrador de respuesta, cuerpo en HTML con el hilo, adjuntos y enviar", async () => {
    const calls: Array<{ m: string; u: string; b?: any }> = [];
    const f = (async (url: string, init: any) => {
      calls.push({ m: init.method, u: url.replace("https://graph.microsoft.com/v1.0", ""), b: init.body ? JSON.parse(init.body) : undefined });
      return new Response(url.endsWith("createReply") ? JSON.stringify({ id: "r1", body: { content: "<html><body><hr>De: Juan</body></html>" } }) : "", { status: url.endsWith("createReply") ? 201 : 202 });
    }) as typeof fetch;
    expect(await callTool("reply", { id: "m1", body: "Cordial saludo.\n\nAdjunto la bitácora." }, "T", f)).toBe("Respuesta enviada.");
    expect(calls.map((c) => `${c.m} ${c.u}`)).toEqual(["POST /me/messages/m1/createReply", "PATCH /me/messages/r1", "POST /me/messages/r1/send"]);
    expect(calls[1].b.body.contentType).toBe("HTML");
    expect(calls[1].b.body.content).toMatch(/<p[^>]*>Cordial saludo\.<\/p><p[^>]*>Adjunto la bitácora\.<\/p><\/div><hr>De: Juan/);
  });
});

describe("respuesta de Outlook: la tarjeta dice a quién va", () => {
  const original = { from: { emailAddress: { address: "Ana@Empresa.co" } }, replyTo: [], toRecipients: [{ emailAddress: { address: "yo@hotmail.com" } }], ccRecipients: [{ emailAddress: { address: "luis@empresa.co" } }] };
  const f = (async () => new Response(JSON.stringify(original))) as unknown as typeof fetch;
  it("al remitente, o a todos con reply_all", async () => {
    expect(await recipientNote("mcp__outlook__reply", { id: "m1", body: "ok" }, integrations, f)).toBe("La respuesta va a ana@empresa.co.");
    expect(await recipientNote("mcp__outlook__reply", { id: "m1", reply_all: true }, integrations, f)).toBe("La respuesta va a todos los del correo: ana@empresa.co, yo@hotmail.com, luis@empresa.co.");
  });
  it("si el buzón no contesta, nada", async () => {
    const bad = (async () => new Response("", { status: 500 })) as unknown as typeof fetch;
    expect(await recipientNote("mcp__outlook__reply", { id: "m1" }, integrations, bad)).toBeUndefined();
  });
});
