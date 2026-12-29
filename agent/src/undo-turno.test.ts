// El turno entero con el agente de verdad (motor simulado): qué cambió, y deshacerlo desde la ventana.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { expect, it } from "vitest";

it("Alfred cambia un archivo, la persona lo deshace y lo rehace; una pregunta no saca nada", async () => {
  const data = mkdtempSync(path.join(tmpdir(), "excubia-undo-"));
  const folder = mkdtempSync(path.join(tmpdir(), "carpeta-"));
  writeFileSync(path.join(folder, "nota.txt"), "la mía");
  const child = spawn(process.execPath, ["--experimental-strip-types", path.join(import.meta.dirname, "main.ts")], {
    env: { ...process.env, EXCUBIA_ENGINE: "simulado", EXCUBIA_SIM_DELAY_MS: "0", EXCUBIA_DATA_DIR: data },
    stdio: ["pipe", "pipe", "ignore"],
  });
  try {
    const events: Array<Record<string, any>> = [];
    createInterface({ input: child.stdout }).on("line", (l) => { try { events.push(JSON.parse(l)); } catch { /* no es un evento */ } });
    const next = async (type: string, nth = 1) => {
      for (const end = Date.now() + 15_000; Date.now() < end; await new Promise((r) => setTimeout(r, 30))) {
        const found = events.filter((e) => e.type === type);
        if (found.length >= nth) return found[nth - 1];
      }
      throw new Error(`no llegó ${type}: ${events.map((e) => e.type)}`);
    };
    const send = (m: object) => child.stdin.write(`${JSON.stringify(m)}\n`);
    send({ type: "grant", folder });
    send({ type: "prompt", conversationId: "c1", text: "escribe nota.txt", folder, judge: "no" });
    const c = await next("changes");
    expect(c).toMatchObject({ conversationId: "c1", total: 1, cambios: [{ archivo: "nota.txt", tipo: "cambiado" }] });
    expect(events.findIndex((e) => e.type === "done")).toBeLessThan(events.indexOf(c));

    send({ type: "undo", conversationId: "c1", carpeta: c.carpeta, id: c.id });
    expect(await next("undone")).toMatchObject({ conversationId: "c1", deshecho: true, hechos: 1, saltados: [] });
    expect(readFileSync(path.join(folder, "nota.txt"), "utf8")).toBe("la mía");
    send({ type: "undo", conversationId: "c1", carpeta: c.carpeta, id: c.id });
    expect(await next("undone", 2)).toMatchObject({ deshecho: false, hechos: 1 });
    expect(readFileSync(path.join(folder, "nota.txt"), "utf8")).toBe("de Alfred");

    send({ type: "prompt", conversationId: "c1", text: "me falta algo", folder, judge: "no" });
    await next("done", 2);
    await new Promise((r) => setTimeout(r, 500));
    expect(events.filter((e) => e.type === "changes")).toHaveLength(1);
    expect(existsSync(path.join(data, "deshacer"))).toBe(true);
  } finally {
    child.kill();
  }
}, 40_000);
