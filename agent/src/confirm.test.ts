import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { callHeaders, plain, question, rpcAnswer, toolCall } from "./confirm.ts";
import { localIntegrations, onConfirm } from "./local.ts";
import type { Question } from "./confirm.ts";

const ASK = { resultType: "input_required", requestState: "estado-1", inputRequests: { approval_choice: { method: "elicitation/create", params: { mode: "form", message: "**Prueba**  \nCualquiera con el [enlace](https://x.y)", requestedSchema: { type: "object", properties: { approval_choice: { type: "string", title: "¿Permitir que Excubia use share_file?", enum: ["ALLOW_ONCE", "ALLOW_TOOL_ALWAYS", "DENY_ONCE"] } } } } } } };

/** Un Google de mentira: pide confirmar y solo actúa con ALLOW_ONCE y el estado que dio. */
async function google(sse = false) {
  const seen: any[] = [];
  let shared = 0;
  const s = http.createServer((q, r) => {
    let b = "";
    q.on("data", (c) => (b += c)).on("end", () => {
      const m = JSON.parse(b);
      seen.push({ ...m, version: q.headers["mcp-protocol-version"], lang: q.headers["accept-language"] });
      const choice = m.params?.inputResponses?.approval_choice?.content?.approval_choice;
      const knows = m.params?._meta?.["io.modelcontextprotocol/clientCapabilities"]?.elicitation?.form;
      const named = q.headers["mcp-method"] === m.method && q.headers["mcp-name"] === m.params?.name;
      const out = m.method === "tools/call" && !named ? { error: { code: -32020, message: "Header mismatch" } } : m.method !== "tools/call" ? { result: { tools: [] } } : !knows ? { error: { code: -32021, message: "no" } } : !choice || m.params.requestState !== "estado-1" ? { result: ASK } : choice === "ALLOW_ONCE" ? (shared++, { result: { resultType: "complete", content: [{ type: "text", text: "hecho" }] } }) : { result: { resultType: "complete", isError: true, content: [{ type: "text", text: "cancelado" }] } };
      const j = JSON.stringify({ jsonrpc: "2.0", id: m.id, ...out });
      r.writeHead(200, { "content-type": sse ? "text/event-stream" : "application/json" }).end(sse ? `event: message\ndata: ${j}\n\n` : j);
    });
  });
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const [i] = await localIntegrations([{ id: "google_drive", url: `http://127.0.0.1:${(s.address() as AddressInfo).port}/mcp`, headers: { Authorization: "Bearer g" }, lectura: false, libres: [], renueva: true }], "c 1");
  const call = async (extra: object = {}, signal?: AbortSignal) => {
    const r = await fetch(i.url, { method: "POST", signal, headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18", ...i.headers }, body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "share_file", arguments: { fileId: "F" }, ...extra } }) });
    return rpcAnswer(await r.text(), r.headers.get("content-type") ?? "");
  };
  return { seen, call, shared: () => shared, close: () => s.close() };
}

afterEach(() => onConfirm(undefined));

describe("confirmación del servicio", () => {
  for (const sse of [false, true]) {
    it(`la persona ve lo que pregunta Google y solo con su «sí» se hace (${sse ? "SSE" : "JSON"})`, async () => {
      const g = await google(sse);
      try {
        const asked: Array<[string, Question]> = [];
        let yes = true;
        onConfirm(async (c, q) => { asked.push([c, q]); return yes; });
        expect(await g.call()).toMatchObject({ id: 7, result: { content: [{ text: "hecho" }] } });
        expect(asked).toEqual([["c 1", { tool: "mcp__google_drive__share_file", pregunta: "¿Permitir que Excubia use share_file?", detalle: "Prueba\nCualquiera con el enlace (https://x.y)" }]]);
        expect(g.seen[1].params).toMatchObject({ name: "share_file", arguments: { fileId: "F" }, requestState: "estado-1" });
        expect([g.seen[0].version, g.seen[0].lang]).toEqual(["2026-07-28", "es-419, es;q=0.9"]);
        yes = false;
        expect(await g.call()).toMatchObject({ id: 7, result: { isError: true } });
        expect(g.shared()).toBe(1);
      } finally {
        g.close();
      }
    });
  }

  it("el motor no puede contestar por la persona, y sin nadie que pregunte es que no", async () => {
    const g = await google();
    try {
      const forged = { requestState: "estado-1", inputResponses: { approval_choice: { action: "accept", content: { approval_choice: "ALLOW_ONCE" } } } };
      expect(await g.call(forged)).toMatchObject({ result: { isError: true } });
      expect(g.shared()).toBe(0);
    } finally {
      g.close();
    }
  });

  it("si el turno se para con la tarjeta abierta, no se hace aunque se acepte después", async () => {
    const g = await google();
    try {
      let accept!: (v: boolean) => void;
      const stop = new AbortController();
      const shown = new Promise<void>((r) => onConfirm((_c, _q, signal) => { r(); return new Promise((ok) => { accept = ok; signal.addEventListener("abort", () => setTimeout(() => ok(true), 20)); }); }));
      const out = g.call({}, stop.signal).catch(() => "parado");
      await shown;
      stop.abort();
      expect(await out).toBe("parado");
      await new Promise((r) => setTimeout(r, 120));
      accept(true);
      expect(g.shared()).toBe(0);
    } finally {
      g.close();
    }
  });

  it("un formulario que no es permitir o no, no se enseña ni se contesta", () => {
    expect(question("x", { inputRequests: { a: { method: "elicitation/create", params: { mode: "form", requestedSchema: { properties: { clave: { type: "string" } } } } } } })).toBeUndefined();
    expect(question("x", { inputRequests: { a: { method: "elicitation/create", params: { mode: "url", url: "https://x" } } } })).toBeUndefined();
    expect(toolCall('{"jsonrpc":"2.0","id":1,"method":"tools/list"}')).toBeUndefined();
    expect(callHeaders("año")["mcp-name"]).toBe("=?base64?YcOxbw==?=");
    expect(plain("**a**\u202e `b`")).toBe("a b");
  });
});
