import { describe, expect, it } from "vitest";
import { simulate } from "./simulated.ts";
import type { Outbound } from "./protocol.ts";

const collect = async (text: string, allow: boolean) => {
  const out: Outbound[] = [];
  const asked: string[] = [];
  await simulate(text, (m) => out.push(m), async (tool, input) => {
    asked.push(`${tool}:${String(input.command ?? input.file_path)}`);
    return allow;
  });
  return { out, asked };
};

describe("motor simulado: mismo recorrido que el real, sin gastar", () => {
  it("una tarea normal pasa por una tarjeta real y termina", async () => {
    const { out, asked } = await collect("sube los cambios", true);
    expect(asked).toEqual(["Bash:git push origin main"]);
    expect(out.map((m) => m.type)).toEqual(["session", "text", "tool", "tool", "text", "done"]);
    expect(out.at(-1)).toMatchObject({ type: "done", costUsd: 0 });
  });

  it("si se rechaza la tarjeta, lo dice y no sube nada", async () => {
    const { out } = await collect("sube los cambios", false);
    expect(out.some((m) => m.type === "text" && /rechaz/i.test(m.text))).toBe(true);
    expect(out.filter((m) => m.type === "tool").map((m) => (m as { name: string }).name)).toEqual(["Read"]);
  });

  it("con «sin cuota» en el mensaje simula el fallo del motor", async () => {
    const { out } = await collect("prueba sin cuota", true);
    expect(out.find((m) => m.type === "engine_error")).toMatchObject({ error: { kind: "sin_cuota" } });
  });

  it("con «falta» en el mensaje simula un aviso de problema", async () => {
    const { out } = await collect("prueba falta credencial", true);
    expect(out.find((m) => m.type === "problem")).toBeTruthy();
  });
});
