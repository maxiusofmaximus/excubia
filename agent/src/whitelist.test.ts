import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { commandRule, connectorTool, decide } from "./policy.ts";
import { GrantStore } from "./grants.ts";
import { summarize } from "./protocol.ts";

const folder = "D:\\trabajo\\proyecto";
const free = { mode: "libre" as const };
const home = os.homedir();

describe("conectores de la cuenta de claude.ai (Gmail, Calendar…)", () => {
  it("buscar y leer correos pasa sin tarjeta, también en «Sin preguntar»", () => {
    expect(connectorTool("mcp__claude_ai_Gmail__search_threads")).toEqual({ service: "Gmail", tool: "search_threads", reads: true });
    expect(connectorTool("mcp__claude_ai_Google_Calendar__list_events")?.service).toBe("Google Calendar");
    expect(decide("mcp__claude_ai_Gmail__get_thread", {}, folder)).toEqual({ kind: "allow" });
  });

  it("enviar un correo pide tarjeta siempre, en palabras de la persona y sin «permitir siempre»", () => {
    const d = decide("mcp__claude_ai_Gmail__send_message", { to: "x@y.z" }, folder, free);
    expect(d).toEqual({ kind: "ask", reason: "Quiere enviar un correo desde tu Gmail (con la cuenta que tienes conectada a Claude)." });
    expect(decide("mcp__claude_ai_Gmail__trash_thread", {}, folder, free)).not.toHaveProperty("rule");
  });

  it("un borrador o un evento también preguntan, pero se pueden permitir siempre", () => {
    expect(decide("mcp__claude_ai_Gmail__create_draft", {}, folder)).toMatchObject({ kind: "ask", reason: expect.stringContaining("borrador"), rule: "tool:mcp__claude_ai_Gmail__create_draft" });
    expect(decide("mcp__claude_ai_Google_Calendar__create_event", {}, folder)).toMatchObject({ kind: "ask", reason: expect.stringContaining("calendario") });
  });
});

describe("datos privados de otras aplicaciones", () => {
  it("leer las conversaciones de otros agentes pide tarjeta, también en «Sin preguntar»", () => {
    const chat = path.join(home, ".claude", "projects", "D--x", "sesion.jsonl");
    expect(decide("Read", { file_path: chat }, folder, free)).toMatchObject({ kind: "ask", reason: expect.stringContaining("datos privados") });
    expect(decide("Glob", { pattern: path.join(home, ".codex", "sessions", "**", "*.jsonl") }, folder).kind).toBe("ask");
    expect(decide("Bash", { command: `tail -n 40 "${chat}"` }, folder, free).kind).toBe("ask");
  });

  it("buscar texto en toda la carpeta personal también entraría ahí: pregunta", () => {
    expect(decide("Grep", { pattern: "herdr", path: home }, folder).kind).toBe("ask");
    expect(decide("Glob", { pattern: "*", path: home }, folder)).toEqual({ kind: "allow" });
  });

  it("la configuración propia de un motor no es privada (Codex busca su node.exe)", () => {
    expect(decide("Read", { file_path: path.join(home, ".codex", "config.toml") }, folder)).toEqual({ kind: "allow" });
  });
});

describe("lista blanca de comandos que crece con la persona", () => {
  it("una orden sencilla, con filtros de lectura detrás, da su regla", () => {
    expect(commandRule("herdr agent list")).toBe("cmd:herdr agent");
    expect(commandRule("herdr --help 2>&1 | head -40")).toBe("cmd:herdr");
    expect(commandRule("cd D:/x && herdr.exe pane read 3 | Select-Object -First 5")).toBe("cmd:herdr pane");
  });

  it("si escribe en un archivo o encadena varias órdenes, se pregunta cada vez", () => {
    expect(commandRule("herdr agent list > salida.txt")).toBeUndefined();
    expect(commandRule("herdr agent list; npm run build")).toBeUndefined();
  });

  it("las reglas sin carpeta se guardan aparte y se pueden retirar", () => {
    const store = new GrantStore(mkdtempSync(path.join(os.tmpdir(), "reglas-")));
    store.allowGeneral("cmd:herdr agent");
    expect(store.isAllowedGeneral("cmd:herdr agent")).toBe(true);
    expect(store.generalRules()).toEqual(["cmd:herdr agent"]);
    store.removeRule(undefined, "cmd:herdr agent");
    expect(store.isAllowedGeneral("cmd:herdr agent")).toBe(false);
  });
});

describe("la tarjeta dice qué se va a enviar", () => {
  it("un correo: para, asunto y texto, en ese orden", () => {
    expect(summarize({ body: "Hola", to: ["a@b.c"], subject: "Prueba" }, 500)).toBe("Para: a@b.c\nAsunto: Prueba\nTexto: Hola");
  });
});

describe("Gmail propio (integración que se conecta entrando con Google)", () => {
  const integrations = [{ id: "gmail", lectura: false, libres: ["search_threads", "get_message"] }];
  it("leer pasa; enviar pide tarjeta en palabras de la persona, también sin preguntar, y nunca «siempre»", () => {
    expect(decide("mcp__gmail__search_threads", {}, folder, { ...free, integrations })).toEqual({ kind: "allow" });
    const send = decide("mcp__gmail__send_message", {}, folder, { ...free, integrations });
    expect(send).toEqual({ kind: "ask", reason: "Quiere enviar un correo desde tu Gmail (con la cuenta que conectaste en Integraciones)." });
    expect(decide("mcp__gmail__create_draft", {}, folder, { integrations })).toMatchObject({ kind: "ask", rule: "tool:mcp__gmail__create_draft" });
  });
});

describe("Outlook (servidor local de Excubia por Microsoft Graph)", () => {
  const integrations = [{ id: "outlook", lectura: false, libres: ["search_messages", "get_message", "list_folders", "list_drafts"] }];
  it("leer pasa; enviar y borrar piden tarjeta sin «siempre»; ordenar sí admite «siempre»", () => {
    expect(decide("mcp__outlook__search_messages", {}, folder, { ...free, integrations })).toEqual({ kind: "allow" });
    expect(decide("mcp__outlook__send_message", {}, folder, { ...free, integrations })).toEqual({ kind: "ask", reason: "Quiere enviar un correo desde tu Outlook (con la cuenta que conectaste en Integraciones)." });
    expect(decide("mcp__outlook__reply", {}, folder, { ...free, integrations })).not.toHaveProperty("rule");
    expect(decide("mcp__outlook__trash_message", {}, folder, { integrations })).toEqual({ kind: "ask", reason: "Quiere mover correos a la papelera de tu Outlook (con la cuenta que conectaste en Integraciones)." });
    expect(decide("mcp__outlook__mark_read", {}, folder, { integrations })).toMatchObject({ kind: "ask", rule: "tool:mcp__outlook__mark_read" });
  });
});

describe("Documentos (Word) de Excubia", () => {
  const integrations = [{ id: "documentos", lectura: false, libres: ["word_leer"] }];
  it("leer un Word pasa; crear uno pide tarjeta, también sin preguntar", () => {
    expect(decide("mcp__documentos__word_leer", {}, folder, { ...free, integrations })).toEqual({ kind: "allow" });
    expect(decide("mcp__documentos__word_crear", {}, folder, { ...free, integrations })).toEqual({ kind: "ask", reason: "Quiere crear un documento Word en tu PC a partir de otro." });
  });
});

describe("Excel y adjuntar a un borrador", () => {
  it("leer Excel pasa; crear uno y adjuntar a un borrador piden tarjeta en palabras de la persona", () => {
    const integrations = [{ id: "documentos", lectura: false, libres: ["word_leer", "excel_leer"] }, { id: "outlook", lectura: false, libres: ["list_attachments"] }];
    expect(decide("mcp__documentos__excel_leer", {}, folder, { ...free, integrations })).toEqual({ kind: "allow" });
    expect(decide("mcp__documentos__excel_crear", {}, folder, { integrations })).toEqual({ kind: "ask", reason: "Quiere crear un libro de Excel en tu PC a partir de otro." });
    expect(decide("mcp__outlook__add_attachment", {}, folder, { integrations })).toMatchObject({ kind: "ask", reason: "Quiere adjuntar archivos a un borrador de tu Outlook (con la cuenta que conectaste en Integraciones)." });
  });
});
