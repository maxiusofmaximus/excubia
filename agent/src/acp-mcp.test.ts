import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { AcpEngine, integrationSummary } from "./acp.ts";
import { acpServersFor, integrationsKey } from "./integrations.ts";

// Un motor ACP de mentira que acepta MCP por http y apunta qué servidores recibe cada sesión.
function fakeEngine(http: boolean): { engine: AcpEngine; calls: () => Array<{ method: string; mcpServers: unknown }> } {
  const dir = mkdtempSync(path.join(tmpdir(), "acp-mcp-"));
  const script = path.join(dir, "falso.mjs");
  const log = path.join(dir, "llamadas.jsonl");
  writeFileSync(log, "");
  writeFileSync(script, `
import { createInterface } from "node:readline";
import { appendFileSync } from "node:fs";
const out = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
createInterface({ input: process.stdin }).on("line", (l) => {
  const m = JSON.parse(l);
  if (m.method === "session/new" || m.method === "session/load") appendFileSync(${JSON.stringify(log)}, JSON.stringify({ method: m.method, mcpServers: m.params.mcpServers }) + "\\n");
  if (m.method === "initialize") out({ id: m.id, result: { agentCapabilities: { loadSession: true, mcpCapabilities: { http: ${http} } } } });
  else if (m.method === "session/new") out({ id: m.id, result: { sessionId: "s1" } });
  else if (m.method === "session/load") out({ id: m.id, result: {} });
  else if (m.method === "session/prompt") out({ id: m.id, result: { stopReason: "end_turn" } });
});`);
  const engine = new AcpEngine({ name: "Falso", command: process.execPath, args: [script] });
  const calls = () => readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  return { engine, calls };
}

const c7 = { id: "context7", url: "https://mcp.context7.com/mcp", headers: { Authorization: "Bearer k" }, lectura: true, libres: [] };
const mcp = (list: (typeof c7)[]) => ({ key: integrationsKey(list), servers: acpServersFor(list) });
const turn = (engine: AcpEngine, list: (typeof c7)[]) =>
  engine.prompt({ key: "c1", text: "hola", folder: tmpdir(), mcp: mcp(list), send: () => undefined, gate: async () => "allow", signal: new AbortController().signal });

describe("integraciones en Opencode (ACP)", () => {
  it("la sesión se abre con los servidores activos, con la clave en sus cabeceras", async () => {
    const { engine, calls } = fakeEngine(true);
    await turn(engine, [c7]);
    engine.stop();
    expect(calls()).toEqual([{ method: "session/new", mcpServers: [{ type: "http", name: "context7", url: c7.url, headers: [{ name: "Authorization", value: "Bearer k" }] }] }]);
  });

  it("si cambian a mitad de la conversación, la misma sesión se reabre con los nuevos", async () => {
    const { engine, calls } = fakeEngine(true);
    await turn(engine, []);
    await turn(engine, []);
    await turn(engine, [c7]);
    engine.stop();
    expect(calls().map((c) => c.method)).toEqual(["session/new", "session/load"]);
    expect(calls()[1].mcpServers).toHaveLength(1);
  });

  it("un motor que no acepta MCP por http no recibe ninguno", async () => {
    const { engine, calls } = fakeEngine(false);
    await turn(engine, [c7]);
    engine.stop();
    expect(calls()).toEqual([{ method: "session/new", mcpServers: [] }]);
  });

  it("en el historial se ve qué integración usó, no «execute»", () => {
    expect(integrationSummary(`await tools.context7["resolve-library-id"]({})`)).toBe("context7 · resolve-library-id");
    expect(integrationSummary("await tools.search({ query: \"x\" })")).toBe("busca herramientas de las integraciones");
  });
});
