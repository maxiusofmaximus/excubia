import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { AcpEngine } from "./acp.ts";
import { contextPct, contextWindow, type Outbound } from "./protocol.ts";

// Un motor ACP de mentira: responde lo justo y repite lo que recibe en el mensaje.
function fakeEngine(loadSession: boolean): AcpEngine {
  const dir = mkdtempSync(path.join(tmpdir(), "acp-falso-"));
  const script = path.join(dir, "falso.mjs");
  writeFileSync(script, `
import { createInterface } from "node:readline";
const out = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
createInterface({ input: process.stdin }).on("line", (l) => {
  const m = JSON.parse(l);
  if (m.method === "initialize") out({ id: m.id, result: { agentCapabilities: { loadSession: ${loadSession} } } });
  else if (m.method === "session/new") out({ id: m.id, result: { sessionId: "nueva" } });
  else if (m.method === "session/load") out({ id: m.id, result: {} });
  else if (m.method === "session/prompt") {
    out({ method: "session/update", params: { sessionId: m.params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { text: m.params.prompt[0].text } } } });
    out({ method: "session/update", params: { sessionId: m.params.sessionId, update: { sessionUpdate: "usage_update", used: 45000, size: 200000 } } });
    out({ id: m.id, result: { stopReason: "end_turn" } });
  }
});`);
  return new AcpEngine({ name: "Falso", command: process.execPath, args: [script] });
}

async function run(engine: AcpEngine): Promise<Outbound[]> {
  const got: Outbound[] = [];
  await engine.prompt({ key: "c1", text: "sigue", folder: tmpdir(), resume: "vieja", recap: "Tú: haz la app", send: (m) => got.push(m), gate: async () => "allow", signal: new AbortController().signal });
  engine.stop();
  return got;
}

describe("ACP tras reiniciarse", () => {
  it("reabre la sesión que Excubia recuerda, sin repetir nada", async () => {
    const got = await run(fakeEngine(true));
    expect(got).toContainEqual({ type: "session", sessionId: "vieja" });
    expect(got).toContainEqual({ type: "text", text: "sigue" });
  });
  it("si el motor no sabe reabrirla, la nueva lleva lo último hablado", async () => {
    const got = await run(fakeEngine(false));
    expect(got).toContainEqual({ type: "session", sessionId: "nueva" });
    const said = got.find((m) => m.type === "text") as { text: string };
    expect(said.text).toContain("Tú: haz la app");
    expect(said.text).toContain("sigue");
  });
});

describe("motor en reposo", () => {
  it("se cierra sin uso y, al volver, reabre la misma sesión", async () => {
    process.env.EXCUBIA_ENGINE_IDLE_MIN = "0.001"; // 60 ms
    try {
      const engine = fakeEngine(true);
      const got: Outbound[] = [];
      const ask = (resume?: string) => engine.prompt({ key: "c1", text: "hola", folder: tmpdir(), resume, send: (m) => got.push(m), gate: async () => "allow", signal: new AbortController().signal });
      await ask();
      expect(got).toContainEqual({ type: "session", sessionId: "nueva" });
      await new Promise((r) => setTimeout(r, 300));
      got.length = 0;
      await ask("nueva");
      expect(got).toContainEqual({ type: "session", sessionId: "nueva" });
      expect(got).toContainEqual({ type: "text", text: "hola" }); // sin resumen: la sesión se reabrió
      engine.stop();
    } finally {
      delete process.env.EXCUBIA_ENGINE_IDLE_MIN;
    }
  });
});

describe("medidor de contexto", () => {
  it("el turno termina diciendo cuánto de la conversación está ocupado", async () => {
    const got = await run(fakeEngine(true));
    expect(got.find((m) => m.type === "done")).toMatchObject({ contextPct: 23 });
  });
  it("cuenta con la ventana del modelo que contestó, no la de los auxiliares", () => {
    const usage = { "claude-haiku-4-5": { contextWindow: 100000 }, "claude-sonnet-5-5": { contextWindow: 1000000 } };
    expect(contextWindow(usage, "claude-sonnet-5-5")).toBe(1000000);
    expect(contextWindow(usage, undefined)).toBe(1000000);
    expect(contextPct(150000, 200000)).toBe(75);
    expect(contextPct(0, 200000)).toBeUndefined();
    expect(contextPct(300000, 200000)).toBe(100);
  });
});
