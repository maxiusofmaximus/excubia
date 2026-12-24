// El turno entero, con el agente de verdad (motor simulado): un corte de cuota no da el trabajo por parado.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { describe, expect, it } from "vitest";

function agent(retryMs: number) {
  const data = mkdtempSync(path.join(tmpdir(), "excubia-retry-"));
  mkdirSync(path.join(data, "general"));
  const child = spawn(process.execPath, ["--experimental-strip-types", path.join(import.meta.dirname, "main.ts")], {
    env: { ...process.env, EXCUBIA_ENGINE: "simulado", EXCUBIA_SIM_DELAY_MS: "0", EXCUBIA_RETRY_MS: String(retryMs), EXCUBIA_DATA_DIR: data },
    stdio: ["pipe", "pipe", "ignore"],
  });
  const events: Array<Record<string, unknown>> = [];
  const waiters: Array<() => void> = [];
  createInterface({ input: child.stdout }).on("line", (l) => {
    try {
      events.push(JSON.parse(l));
      waiters.splice(0).forEach((w) => w());
    } catch { /* no es un evento */ }
  });
  const until = async (pred: () => boolean, ms = 15_000) => {
    const end = Date.now() + ms;
    while (!pred()) {
      if (Date.now() > end) throw new Error(`sin llegar: ${JSON.stringify(events.map((e) => e.type))}`);
      await new Promise<void>((r) => (waiters.push(r), setTimeout(r, 200)));
    }
  };
  const send = (m: object) => child.stdin.write(`${JSON.stringify(m)}\n`);
  const prompt = (cid: string) => send({ type: "prompt", conversationId: cid, text: "prueba sin cuota", folder: path.join(data, "general"), general: true });
  const of = (cid: string) => events.filter((e) => e.conversationId === cid).map((e) => e.type);
  return { child, events, until, send, prompt, of };
}

describe("sin cuota: Alfred espera y sigue solo", () => {
  it("no muestra fallo ni cierra el turno; al volver la cuota lo retoma y termina", async () => {
    const a = agent(300);
    try {
      a.prompt("c1");
      await a.until(() => a.of("c1").includes("approval_request"));
      const req = a.events.find((e) => e.type === "approval_request")!;
      a.send({ type: "approval", id: req.id, allow: true });
      await a.until(() => a.of("c1").includes("done"));
      const types = a.of("c1");
      expect(types).not.toContain("engine_error");
      expect(types.indexOf("waiting_quota")).toBeLessThan(types.indexOf("done"));
      expect(types.filter((t) => t === "session")).toHaveLength(2); // primer intento y reintento
      expect(types.filter((t) => t === "done")).toHaveLength(1);
      expect(a.events.find((e) => e.type === "waiting_quota")).toMatchObject({ intento: 1, porque: "El motor se quedó sin cuota" });
    } finally {
      a.child.kill();
    }
  }, 30_000);

  it("con otra cuenta del motor sigue ya, sin esperar; la de otro motor no lo despierta", async () => {
    const a = agent(60_000);
    try {
      a.send({ type: "prompt", conversationId: "c3", engine: "chatgpt", text: "prueba sin cuota", folder: tmpdir(), general: true });
      await a.until(() => a.of("c3").includes("waiting_quota"));
      a.send({ type: "engine_refresh", engine: "antigravity" });
      await new Promise((r) => setTimeout(r, 300));
      expect(a.of("c3").filter((t) => t === "session")).toHaveLength(1);
      a.send({ type: "engine_refresh", engine: "chatgpt" });
      await a.until(() => a.of("c3").filter((t) => t === "session").length === 2);
    } finally {
      a.child.kill();
    }
  }, 30_000);

  it("Parar durante la espera acaba el turno sin reintentar", async () => {
    const a = agent(60_000);
    try {
      a.prompt("c2");
      await a.until(() => a.of("c2").includes("waiting_quota"));
      a.send({ type: "stop", conversationId: "c2" });
      await a.until(() => a.of("c2").includes("done"));
      expect(a.of("c2").filter((t) => t === "session")).toHaveLength(1);
    } finally {
      a.child.kill();
    }
  }, 30_000);
});
