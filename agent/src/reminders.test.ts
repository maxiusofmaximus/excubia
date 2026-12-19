import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { localIntegrations, startServer, SERVICES } from "./local.ts";
import { withClock } from "./protocol.ts";
import { callReminderTool, fireDue, loadReminders, parseWhen, when } from "./reminders.ts";

const now = new Date(2026, 11, 19, 12, 0).getTime();
beforeEach(() => { process.env.EXCUBIA_DATA_DIR = mkdtempSync(path.join(os.tmpdir(), "excubia-rec-")); });
afterEach(() => { delete process.env.EXCUBIA_DATA_DIR; });

describe("recordatorios", () => {
  it("entiende la hora del PC y la dice en palabras", () => {
    expect(when(parseWhen("2026-12-22T09:00"))).toBe("martes 22/12/2026 a las 09:00");
    expect(when(parseWhen("2026-12-22"))).toBe("martes 22/12/2026 a las 09:00");
    expect(() => parseWhen("el viernes")).toThrow(/2026-12-22T09:00/);
  });

  it("crear, listar y borrar; una hora pasada no", async () => {
    expect(await callReminderTool("recordatorio_crear", { cuando: "2026-12-22T09:00", texto: "Enviar la bitácora 10" }, { conversationId: "c1" }, now)).toMatch(/^Listo: te aviso el martes 22\/12\/2026 a las 09:00: «Enviar la bitácora 10»/);
    const [r] = loadReminders();
    expect(r).toMatchObject({ texto: "Enviar la bitácora 10", conversationId: "c1" });
    expect(await callReminderTool("recordatorio_listar", {}, {}, now)).toContain(`${r.id}: martes 22/12/2026 a las 09:00 — Enviar la bitácora 10`);
    await expect(callReminderTool("recordatorio_crear", { cuando: "2026-12-18T09:00", texto: "x" }, {}, now)).rejects.toThrow(/ya pasó/);
    expect(await callReminderTool("recordatorio_borrar", { id: r.id }, {}, now)).toContain("Quitado");
    expect(loadReminders()).toEqual([]);
  });

  it("avisa en su conversación cuando toca, una sola vez; si tocó con el PC apagado, atrasado", async () => {
    await callReminderTool("recordatorio_crear", { cuando: "2026-12-19T12:30", texto: "Llamar a Juan" }, { conversationId: "c1" }, now);
    await callReminderTool("recordatorio_crear", { cuando: "2026-12-20T08:00", texto: "Otro" }, {}, now);
    const got: any[] = [];
    expect(fireDue((e) => got.push(e), new Date(2026, 11, 19, 12, 29).getTime())).toBe(0);
    expect(fireDue((e) => got.push(e), new Date(2026, 11, 19, 12, 30, 10).getTime())).toBe(1);
    expect(got[0]).toMatchObject({ type: "reminder", texto: "Llamar a Juan", conversationId: "c1", atrasado: false });
    expect(fireDue((e) => got.push(e), new Date(2026, 11, 19, 12, 31).getTime())).toBe(0);
    expect(fireDue((e) => got.push(e), new Date(2026, 11, 21, 10, 0).getTime())).toBe(1);
    expect(got[1]).toMatchObject({ texto: "Otro", atrasado: true });
  });

  it("por el servidor local, el recordatorio queda en la conversación de la dirección", async () => {
    const s = await startServer({ recordatorios: SERVICES.recordatorios });
    try {
      const [rec] = (await localIntegrations([], "conv-9")).filter((i) => i.id === "recordatorios");
      expect(rec.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/recordatorios\?c=conv-9$/);
      const url = `${s.url}/recordatorios?c=conv-9`;
      const r = await fetch(url, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "recordatorio_crear", arguments: { cuando: "2099-01-01T09:00", texto: "Año nuevo" } } }) });
      expect(((await r.json()) as any).result.content[0].text).toMatch(/^Listo/);
      expect(loadReminders()[0].conversationId).toBe("conv-9");
    } finally {
      s.close();
    }
  });

  it("Alfred recibe la hora del PC con cada mensaje", () => {
    expect(withClock("Hola", new Date(2026, 11, 19, 12, 5))).toBe("[Excubia] Ahora: sábado 2026-12-19 12:05 (hora del PC).\n\nHola");
  });
});
