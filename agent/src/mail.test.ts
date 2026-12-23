import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { callGmailPlus } from "./gmailplus.ts";
import { localIntegrations } from "./local.ts";
import { applyChange, approveMail, forgetMail, mailCard, mailForm, mailNote, missingMail, readChange, useOwnMail, hideReplaced } from "./mail.ts";
import { fireMail, LATE_MS, schedule, scheduled } from "./mailqueue.ts";
import { callTool } from "./outlook.ts";
import type { Integration } from "./protocol.ts";

const both = ["gmail", "outlook"].map((id) => ({ id, url: `excubia://${id}`, headers: { Authorization: `Bearer ${id}-t` }, lectura: false, libres: [] })) as Integration[];
const who = (async (u: string) => Response.json(String(u).includes("gmail") ? { emailAddress: "yo@gmail.com" } : { mail: "yo@hotmail.com" })) as typeof fetch;
const mail = { to: "ana@x.com", subject: "Hola", body: "Texto" };
const GMAIL = "mcp__gmail_excubia__send_message";
const later = () => new Date(Date.now() + 3 * 3600_000).toISOString();

beforeEach(() => { process.env.EXCUBIA_DATA_DIR = mkdtempSync(path.join(os.tmpdir(), "correo-")); });
afterEach(() => { forgetMail("c"); vi.unstubAllGlobals(); });

describe("corregir un correo en la tarjeta", () => {
  it("ofrece las dos cuentas con su dirección, y solo la del hilo al responder", async () => {
    const f = (await mailForm(GMAIL, mail, both, who))!;
    expect(f.cuentas.map((c) => c.nombre)).toEqual(["Gmail (yo@gmail.com)", "Outlook (yo@hotmail.com)"]);
    expect(f.campos).toContain("cuando");
    expect((await mailForm(GMAIL, { ...mail, reply_to: "m1" }, both, who))!.cuentas).toHaveLength(1);
    expect((await mailForm("mcp__outlook__reply", { id: "1", body: "Sí" }, both, who))!.campos).toEqual(["body", "cuando"]);
    expect(await mailForm("mcp__outlook__trash_message", { id: "1" }, both, who)).toBeUndefined();
    expect(await mailForm(GMAIL, { code: "…" }, both, who)).toBeUndefined();
  });

  it("aplica lo corregido y dice al motor qué se envió de verdad", async () => {
    const f = (await mailForm(GMAIL, mail, both, who))!;
    approveMail("c", GMAIL, mail, readChange(f, { cuenta: "outlook", subject: "Otro", body: "Texto" }));
    const r = applyChange("c", "gmail_excubia", "send_message", { body: "Texto", subject: "Hola", to: "ana@x.com", cc: "" });
    expect(r.service).toBe("outlook");
    expect(r.args).toMatchObject({ to: "ana@x.com", subject: "Otro" });
    expect(r.note).toMatch(/cuenta: Outlook\nsubject: Otro/);
    expect(() => applyChange("c", "gmail_excubia", "send_message", mail)).toThrow(/No lo repitas/);
  });

  it("si la llamada no es la que corrigió la persona, no se envía", async () => {
    const f = (await mailForm(GMAIL, mail, both, who))!;
    approveMail("c", GMAIL, mail, readChange(f, { subject: "Otro" }));
    expect(() => applyChange("c", "gmail_excubia", "send_message", { ...mail, to: "otra@x.com" })).toThrow(/No se envió/);
    expect(applyChange("otra", "gmail_excubia", "send_message", mail).args).toEqual(mail);
  });

  it("no acepta cambios que la tarjeta no ofrecía", async () => {
    const f = (await mailForm(GMAIL, mail, [both[0]], who))!;
    for (const bad of [{ cuenta: "outlook" }, { attachments: "C:/x" }, { subject: 1 }, "x"]) expect(() => readChange(f, bad)).toThrow();
    expect(readChange(f, { subject: "Hola" })).toBeUndefined();
  });

  it("de punta a punta: propuesto en Gmail, corregido a Outlook, sale por Outlook con su pase", async () => {
    const real = fetch, sent: Array<{ url: string; auth: string; body: any }> = [];
    vi.stubGlobal("fetch", async (u: string, i: any) => {
      if (String(u).startsWith("http://127.0.0.1")) return real(u, i);
      sent.push({ url: u, auth: i.headers.authorization, body: JSON.parse(i.body) });
      return new Response("", { status: 202 });
    });
    const list = await localIntegrations(both.map((i) => ({ ...i, renueva: true })), "c");
    const plus = list.find((i) => i.id === "gmail_excubia")!;
    const f = (await mailForm(GMAIL, mail, both, who))!;
    approveMail("c", GMAIL, mail, readChange(f, { cuenta: "outlook" }));
    const r = await real(plus.url, { method: "POST", headers: plus.headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "send_message", arguments: mail } }) });
    expect(JSON.stringify(await r.json())).toMatch(/Enviado.*cuenta: Outlook/);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ url: "https://graph.microsoft.com/v1.0/me/sendMail", auth: "Bearer outlook-t" });
  });
});

describe("la tarjeta dice de qué correo se trata", () => {
  const urls: string[] = [];
  const f = (async (u: string) => {
    urls.push(String(u));
    const payload = { headers: [{ name: "Subject", value: "Factura" }, { name: "From", value: "Ana <ana@x.com>" }], parts: [{ filename: "" }, { filename: "f.pdf" }] };
    if (String(u).includes("graph")) return Response.json({ subject: "Acta", from: { emailAddress: { address: "leo@x.com" } }, attachments: [{ name: "a.docx" }, { name: "logo.png", isInline: true }] });
    return Response.json(String(u).includes("/drafts/") ? { id: "d1", message: { payload } } : { payload });
  }) as typeof fetch;

  it("reenviar, responder y cambiar un borrador", async () => {
    expect(await mailNote("mcp__gmail_excubia__forward", { id: "m1", to: "c@x.com" }, both, f)).toBe("Reenvía «Factura», de Ana <ana@x.com>, con sus adjuntos: f.pdf.");
    expect(await mailNote("mcp__outlook__forward", { id: "o1", to: "c@x.com" }, both, f)).toBe("Reenvía «Acta», de leo@x.com, con sus adjuntos: a.docx.");
    expect(await mailNote("mcp__gmail_excubia__update_draft", { id: "d1", body: "x" }, both, f)).toBe("Cambia el borrador «Factura».");
    expect(urls.at(-1)).toContain("/drafts/d1?");
    expect(await mailNote(GMAIL, { ...mail, reply_to: "m1" }, both, f)).toBe("Responde a «Factura», de Ana <ana@x.com>.");
  });

  it("uno nuevo no lleva nota; si no se puede ver, se dice", async () => {
    expect(await mailNote(GMAIL, mail, both, f)).toBeUndefined();
    expect(await mailNote("mcp__outlook__forward", { id: "o1" }, both, (async () => new Response("", { status: 404 })) as typeof fetch)).toMatch(/no pude abrir/);
  });
});

it("una llamada sin id o sin cambios vuelve al motor, no a la persona", () => {
  expect(missingMail("mcp__gmail_excubia__update_draft", {})).toMatch(/Falta id \(el del borrador\) y lo que cambia/);
  expect(missingMail("mcp__outlook__forward", { to: "a@x.com" })).toMatch(/Falta id/);
  expect(missingMail("mcp__gmail_excubia__update_draft", { id: "d1" })).toMatch(/Falta lo que cambia/);
  for (const [t, i] of [["gmail_excubia__update_draft", { id: "d1", subject: "" }], ["outlook__reply", { id: "1", body: "Sí" }], ["gmail_excubia__send_message", mail], ["gmail_excubia__forward", { code: "…" }]] as const) expect(missingMail(`mcp__${t}`, i)).toBeUndefined();
});

describe("servidor oficial de Gmail", () => {
  it("redactar, enviar y responder van al de Excubia; lo demás sigue igual", () => {
    expect(useOwnMail("mcp__gmail__create_draft")).toMatch(/create_draft del servidor gmail_excubia/);
    expect(useOwnMail("mcp__gmail__send_message")).toMatch(/gmail_excubia/);
    expect(useOwnMail("mcp__gmail__reply")).toMatch(/reply_to/);
    expect(useOwnMail("mcp__gmail__update_draft")).toMatch(/update_draft del servidor gmail_excubia/);
    expect(useOwnMail("mcp__gmail__forward")).toMatch(/forward del servidor gmail_excubia/);
    for (const t of ["mcp__gmail__search_threads", "mcp__gmail__list_drafts", "mcp__gmail_excubia__create_draft", "mcp__outlook__create_draft"]) expect(useOwnMail(t)).toBeUndefined();
  });

  it("no las enseña a los motores, venga la lista en JSON o en SSE", () => {
    const list = JSON.stringify({ jsonrpc: "2.0", id: 1, result: { tools: [{ name: "create_draft" }, { name: "search_threads" }, { name: "reply" }] } });
    const names = (s: string) => JSON.parse(s).result.tools.map((x: { name: string }) => x.name);
    expect(names(hideReplaced("gmail", list))).toEqual(["search_threads"]);
    const sse = hideReplaced("gmail", `event: message\r\ndata: ${list}\r\n\r\n`);
    expect(sse).toMatch(/^event: message\r?\ndata: /);
    expect(names(/data: (.+)/.exec(sse)![1])).toEqual(["search_threads"]);
    expect(names(hideReplaced("google_drive", list))).toHaveLength(3);
  });
});

describe("correos programados", () => {
  it("Outlook: borrador con la hora en UTC, enviar, y se puede cancelar", async () => {
    const calls: Array<{ m: string; u: string; b: any }> = [];
    const f = (async (u: string, i: any) => { calls.push({ m: i.method, u, b: i.body && JSON.parse(i.body) }); if (i.method === "DELETE" && works) folder = "recuperables"; return Response.json(i.method === "GET" ? { parentFolderId: folder } : { id: "G1" }); }) as typeof fetch;
    let folder = "salida", works = false;
    const cuando = later();
    expect(await callTool("send_message", { ...mail, cuando }, "t", f, { conversationId: "c" })).toMatch(/aunque el PC esté apagado/);
    expect(calls.map((c) => `${c.m} ${c.u.split("/v1.0")[1]}`)).toEqual(["POST /me/messages", "POST /me/messages/G1/send"]);
    expect(calls[0].b.singleValueExtendedProperties).toEqual([{ id: "SystemTime 0x3FEF", value: cuando }]);
    const [s] = scheduled("outlook");
    expect(mailCard("mcp__outlook__cancel_scheduled", { id: s.id })).toMatchObject({ to: "ana@x.com", subject: "Hola" });
    await expect(callTool("cancel_scheduled", { id: s.id }, "t", f)).rejects.toThrow(/sigue pendiente/);
    expect(scheduled("outlook")).toHaveLength(1);
    works = true;
    expect(await callTool("cancel_scheduled", { id: s.id }, "t", f)).toMatch(/Cancelado/);
    expect(calls.filter((c) => c.m === "DELETE").at(-1)!.u).toMatch(/messages\/G1$/);
    expect(scheduled("outlook")).toEqual([]);
  });

  it("una hora pasada no envía nada", async () => {
    const f = vi.fn() as unknown as typeof fetch;
    await expect(callTool("send_message", { ...mail, cuando: "2020-01-01T06:00" }, "t", f)).rejects.toThrow(/ya pasó/);
    await expect(callGmailPlus("send_message", { ...mail, cuando: "2020-01-01T06:00" }, "t", f)).rejects.toThrow(/ya pasó/);
    expect(f).not.toHaveBeenCalled();
  });

  it("Gmail: lo guarda y sale una sola vez a su hora", async () => {
    const f = vi.fn() as unknown as typeof fetch;
    expect(await callGmailPlus("send_message", { ...mail, cuando: later() }, "t", f, { conversationId: "c" })).toMatch(/encendido/);
    expect(f).not.toHaveBeenCalled();
    const [s] = scheduled("gmail"), send = vi.fn(async () => "enviado" as const), emit = vi.fn();
    await fireMail(send, emit, s.cuando - 1000);
    expect(send).not.toHaveBeenCalled();
    await Promise.all([fireMail(send, emit, s.cuando), fireMail(send, emit, s.cuando)]);
    expect(send).toHaveBeenCalledTimes(1);
    expect((send.mock.calls as any)[0][0].args).toEqual(mail);
    expect(emit.mock.calls[0][0]).toMatchObject({ conversationId: "c", mensaje: expect.stringContaining("Envié") });
  });

  it("Gmail: sin conexión reintenta; pasada media hora avisa y no envía tarde", async () => {
    const s = schedule({ cuenta: "gmail", cuando: Date.now(), para: "ana@x.com", asunto: "Hola", args: mail });
    const send = vi.fn(async () => "sin-pase" as const), emit = vi.fn();
    await fireMail(send, emit, s.cuando + 1000);
    expect(scheduled("gmail")).toHaveLength(1);
    await fireMail(send, emit, s.cuando + LATE_MS + 1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls[0][0].mensaje).toMatch(/No envié/);
    expect(scheduled("gmail")).toEqual([]);
  });

  it("si Gmail falla al enviar, avisa y no lo repite solo", async () => {
    const s = schedule({ cuenta: "gmail", cuando: Date.now(), para: "ana@x.com", asunto: "Hola", args: mail }), emit = vi.fn();
    await fireMail(async () => { throw new Error("cortado."); }, emit, s.cuando);
    expect(emit.mock.calls[0][0].mensaje).toMatch(/Falló.*cortado/);
    expect(scheduled("gmail")).toEqual([]);
  });
});
