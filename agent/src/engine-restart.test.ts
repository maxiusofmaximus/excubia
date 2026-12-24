// Cambiar de cuenta reinicia el motor: el cierre tardío del proceso viejo no puede tumbar el nuevo.
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { beforeEach, expect, it, vi } from "vitest";

const children: any[] = [];
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  spawn: () => {
    const c: any = new EventEmitter();
    c.stdout = new PassThrough();
    c.stderr = new PassThrough();
    c.killed = false;
    c.kill = () => (c.killed = true);
    c.seen = [] as any[];
    c.stdin = { write: (s: string) => {
      const m = JSON.parse(s);
      c.seen.push(m);
      if (m.id === undefined) return;
      const result = m.method === "model/list" ? { data: [{ id: "m", model: "m", displayName: "M", hidden: false }] } : {};
      setImmediate(() => c.stdout.write(`${JSON.stringify({ id: m.id, result })}\n`));
    } };
    children.push(c);
    return c;
  },
}));
const { CodexEngine } = await import("./codex.ts");

beforeEach(() => void (children.length = 0));

it("el proceso nuevo sigue vivo cuando el viejo termina de cerrarse", async () => {
  const e = new CodexEngine();
  await e.listModels(() => undefined);
  e.refresh();
  expect(children[0].killed).toBe(true);
  const sent: any[] = [];
  const listing = e.listModels((o) => sent.push(o));
  children[0].emit("exit", 1);
  await listing;
  expect(children).toHaveLength(2);
  expect(sent[0]).toMatchObject({ type: "models", options: [{ value: "m" }] });
});
