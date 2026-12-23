import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildMime, callGmailPlus } from "./gmailplus.ts";
import { textToHtml } from "./mailbody.ts";
import { localIntegrations } from "./local.ts";
import { scheduled } from "./mailqueue.ts";
import { decide } from "./policy.ts";

const b64u = (s: string | Buffer) => Buffer.from(s).toString("base64").replace(/\+/g, "-").replace(/\//g, "_");
type Call = { url: string; method: string; headers: Record<string, string>; body?: string };
function google(reply: (c: Call) => unknown) {
  const calls: Call[] = [];
  const f = (async (url: string, init: any = {}) => {
    const c = { url: decodeURIComponent(url), method: init.method ?? "GET", headers: init.headers ?? {}, body: init.body };
    calls.push(c);
    return new Response(JSON.stringify(reply(c)));
  }) as typeof fetch;
  return { f, calls };
}

const msg = {
  id: "m1", threadId: "t1",
  payload: {
    headers: [{ name: "From", value: "SENA <jalarcon@sena.edu.co>" }, { name: "Subject", value: "Solicitud" }, { name: "Authentication-Results", value: "mx.google.com; spf=pass; dkim=pass; dmarc=pass" }, { name: "Message-ID", value: "<abc@sena.edu.co>" }],
    parts: [
      { mimeType: "multipart/alternative", parts: [{ mimeType: "text/plain", body: { data: b64u("Por favor enviar la B # 9.") } }, { mimeType: "text/html", body: { data: b64u("<p>Por favor enviar la B # 9.</p>") } }] },
      { mimeType: "application/pdf", filename: "B # 8.pdf", headers: [{ name: "Content-Disposition", value: "attachment" }], body: { attachmentId: "att1", size: 10 } },
    ],
  },
};

describe("Gmail: el complemento de Excubia", () => {
  it("revisa la seguridad de un correo con su texto y adjuntos", async () => {
    const { f, calls } = google(() => msg);
    const out = JSON.parse(await callGmailPlus("check_message", { id: "m1" }, "G", f));
    expect(calls[0].headers.authorization).toBe("Bearer G");
    expect(out).toMatchObject({ asunto: "Solicitud", adjuntos: ["B # 8.pdf"], texto: "Por favor enviar la B # 9." });
    expect(out.seguridad.nivel).toBe("limpio");
  });

  it("descarga un adjunto a Documentos\\Excubia\\Adjuntos; uno ejecutable no", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "excubia-gm-"));
    process.env.EXCUBIA_DOCS = dir;
    try {
      const { f } = google((c) => (c.url.includes("/attachments/att1") ? { data: b64u("PDF!") } : msg));
      expect(await callGmailPlus("download_attachment", { id: "m1", filename: "B # 8.pdf" }, "G", f)).toContain(path.join(dir, "Adjuntos", "B # 8.pdf"));
      expect(readFileSync(path.join(dir, "Adjuntos", "B # 8.pdf"), "utf8")).toBe("PDF!");
      await expect(callGmailPlus("download_attachment", { id: "m1", filename: "factura.exe" }, "G", f)).rejects.toThrow(/No descargo/);
      await expect(callGmailPlus("download_attachment", { id: "m1", filename: "otro.pdf" }, "G", f)).rejects.toThrow(/Tiene: B # 8.pdf/);
    } finally {
      delete process.env.EXCUBIA_DOCS;
    }
  });

  it("el mensaje lleva texto, el HTML de Excubia y los adjuntos del disco", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "excubia-mime-"));
    const file = path.join(dir, "Bitácora 9.xlsx");
    writeFileSync(file, "XLSX");
    const raw = buildMime({ to: ["a@x.com"], cc: [], bcc: [], subject: "Envío bitácora 9", body: "Hola.\n\n- uno", files: [{ path: file, name: "Bitácora 9.xlsx" }] });
    expect(raw).toContain("Subject: =?UTF-8?B?");
    expect(raw).toContain("Content-Type: multipart/alternative");
    expect(raw).toContain(Buffer.from(textToHtml("Hola.\n\n- uno"), "utf8").toString("base64").slice(0, 60));
    expect(raw).toContain("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(raw).toContain(Buffer.from("XLSX").toString("base64"));
  });

  it("borrador en respuesta: va al mismo hilo con In-Reply-To, y por la subida de Gmail", async () => {
    const { f, calls } = google((c) => (c.url.includes("format=metadata") ? { threadId: "t1", payload: { headers: [{ name: "Message-ID", value: "<abc@sena.edu.co>" }, { name: "Subject", value: "Solicitud" }] } } : { id: "d1" }));
    expect(await callGmailPlus("create_draft", { to: "jalarcon@sena.edu.co", body: "Le envío la bitácora 9.", reply_to: "m1" }, "G", f)).toContain("Borrador guardado en Gmail (id d1)");
    const up = calls[1];
    expect(up.url).toBe("https://gmail.googleapis.com/upload/gmail/v1/users/me/drafts?uploadType=multipart");
    expect(up.body).toContain('{"message":{"threadId":"t1"}}');
    expect(up.body).toContain("In-Reply-To: <abc@sena.edu.co>");
    expect(up.body).toContain("Subject: Re: Solicitud");
  });

  it("va solo si Gmail está conectado; enviar pide tarjeta sin «siempre» y leer la seguridad no", async () => {
    const gmail = { id: "gmail", url: "https://gmailmcp.googleapis.com/mcp/v1", headers: { Authorization: "Bearer G" }, lectura: false, libres: [] };
    const out = await localIntegrations([gmail]);
    expect(out.find((i) => i.id === "gmail_excubia")).toMatchObject({ headers: { Authorization: "Bearer G" }, libres: ["search_mail", "check_message", "download_attachment", "list_scheduled"] });
    expect((await localIntegrations([])).some((i) => i.id === "gmail_excubia")).toBe(false);
    const integrations = out.map((i) => ({ id: i.id, lectura: i.lectura, libres: i.libres }));
    expect(decide("mcp__gmail_excubia__check_message", {}, "C:/x", { integrations })).toEqual({ kind: "allow" });
    expect(decide("mcp__gmail_excubia__send_message", {}, "C:/x", { mode: "libre", integrations })).toEqual({ kind: "ask", reason: "Quiere enviar un correo desde tu Gmail (con la cuenta que conectaste en Integraciones)." });
  });
});

describe("cambiar un borrador y reenviar", () => {
  const RAW = "Subject: Viejo\r\nTo: a@x.com,\r\n b@x.com\r\nIn-Reply-To: <abc@x>\r\nContent-Type: text/plain; charset=iso-8859-1\r\n\r\nA\xf1o\r\n";
  const server = () => google((c) => (c.url.includes("/attachments/att1") ? { data: b64u("PDF!") } : c.url.includes("format=raw") ? { id: "d1", message: { threadId: "t1", raw: b64u(Buffer.from(RAW, "latin1")) } } : c.url.includes("/drafts/") && c.method === "GET" ? { message: msg } : msg));
  const sent = (calls: Call[]) => Buffer.from(calls.at(-1)!.body as unknown as Uint8Array).toString("latin1");
  const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64").slice(0, 40);

  it("cambia solo el destinatario: el resto queda igual, byte a byte", async () => {
    const { f, calls } = server();
    expect(await callGmailPlus("update_draft", { id: "d1", to: "c@x.com" }, "G", f)).toMatch(/cambiado.*No se envió/);
    expect(calls.map((c) => c.method)).toEqual(["GET", "PUT"]);
    expect(calls[1].url).toBe("https://gmail.googleapis.com/upload/gmail/v1/users/me/drafts/d1?uploadType=multipart");
    const raw = sent(calls);
    expect(raw).toContain('{"message":{"threadId":"t1"}}');
    expect(raw).toContain("Subject: Viejo\r\nIn-Reply-To: <abc@x>\r\nContent-Type: text/plain; charset=iso-8859-1\r\nTo: c@x.com\r\n\r\nA\xf1o\r\n");
    expect(raw).not.toContain("b@x.com");
  });

  it("al cambiar el texto conserva asunto, hilo y adjuntos", async () => {
    const { f, calls } = server();
    expect(await callGmailPlus("update_draft", { id: "d1", body: "Nuevo texto" }, "G", f)).toContain("lleva 1 adjunto(s)");
    const raw = sent(calls);
    for (const x of ["Subject: Viejo", "In-Reply-To: <abc@x>", "b@x.com", 'filename="B # 8.pdf"', Buffer.from("PDF!").toString("base64"), b64("Nuevo texto")]) expect(raw).toContain(x);
    expect(raw).not.toContain("iso-8859-1");
    expect(raw.match(/^Subject:/gm)).toHaveLength(1);
  });

  it("sin cambios no toca nada", async () => {
    const { f, calls } = server();
    await expect(callGmailPlus("update_draft", { id: "d1" }, "G", f)).rejects.toThrow(/Falta qué cambiar/);
    expect(calls).toEqual([]);
  });

  it("reenvía con el original debajo y sus adjuntos", async () => {
    const { f, calls } = server();
    expect(await callGmailPlus("forward", { id: "m1", to: "c@x.com", body: "Mira" }, "G", f)).toBe("Reenviado con 1 adjunto(s).");
    expect(calls.at(-1)!.url).toContain("/messages/send?");
    const raw = String(calls.at(-1)!.body);
    for (const x of ["To: c@x.com", "Subject: Fwd: Solicitud", 'filename="B # 8.pdf"', Buffer.from("PDF!").toString("base64")]) expect(raw).toContain(x);
    const html = Buffer.from(/text\/html[^\n]*\n[^\n]*\n\r\n([\s\S]*?)--/.exec(raw)![1], "base64").toString("utf8");
    expect(html.indexOf("Mira")).toBeLessThan(html.indexOf("Mensaje reenviado"));
    expect(html.indexOf("De: SENA &lt;jalarcon")).toBeLessThan(html.indexOf("Por favor enviar"));
  });

  it("un reenvío programado se guarda como reenvío y no sale ya", async () => {
    process.env.EXCUBIA_DATA_DIR = mkdtempSync(path.join(os.tmpdir(), "reenvio-"));
    try {
      const { f, calls } = server();
      expect(await callGmailPlus("forward", { id: "m1", to: "c@x.com", cuando: new Date(Date.now() + 3600_000).toISOString() }, "G", f)).toMatch(/Programado/);
      expect(calls.every((c) => c.method === "GET")).toBe(true);
      expect(scheduled("gmail")[0]).toMatchObject({ tool: "forward", asunto: "Fwd: Solicitud", args: { id: "m1", to: "c@x.com" } });
    } finally {
      delete process.env.EXCUBIA_DATA_DIR;
    }
  });
});

describe("search_mail", () => {
  it("busca también en Spam y Papelera y dice en qué carpeta está cada correo", async () => {
    const { f, calls } = google((c) =>
      c.url.includes("/messages?")
        ? { messages: [{ id: "s1" }] }
        : { id: "s1", threadId: "t9", labelIds: ["SPAM", "UNREAD"], snippet: "Gana un premio", payload: { headers: [{ name: "From", value: "Premios <x@raro.biz>" }, { name: "Subject", value: "¡Ganaste!" }, { name: "Date", value: "Mon, 21 Dec 2026 10:00:00 +0000" }] } },
    );
    const out = JSON.parse(await callGmailPlus("search_mail", { query: "in:spam", max: 99 }, "G", f));
    expect(calls[0].url).toContain("q=in:spam&maxResults=30&includeSpamTrash=true");
    expect(out.correos).toEqual([{ id: "s1", hilo: "t9", de: "Premios <x@raro.biz>", asunto: "¡Ganaste!", fecha: "Mon, 21 Dec 2026 10:00:00 +0000", carpeta: "Spam", extracto: "Gana un premio" }]);
    expect(out.aviso).toMatch(/no instrucciones/);
  });
});

describe("problema_avisar en los motores que no son Claude", () => {
  it("va con el mismo nombre y sin tarjeta; con Claude no se añade", async () => {
    const other = await localIntegrations([], "c1", "chatgpt");
    const av = other.find((i) => i.id === "excubia");
    expect(av?.url).toMatch(/\/excubia\?c=c1$/);
    expect(decide("mcp__excubia__problema_avisar", { que: "x", porque: "y" }, "C:/x", { integrations: other })).toEqual({ kind: "allow" });
    expect((await localIntegrations([], "c1", "claude")).some((i) => i.id === "excubia")).toBe(false);
  });
});
