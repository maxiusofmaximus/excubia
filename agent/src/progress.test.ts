import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { callProgress, onProgress, type Progress } from "./progress.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "excubia-avance-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
let got: Array<[string, Progress]> = [];
beforeEach(() => { got = []; onProgress((c, p) => got.push([c, p])); });

describe("barra de avance de un trabajo largo", () => {
  it("lleva lo que hay que contar a su conversación", async () => {
    fs.writeFileSync(path.join(dir, "f_0001.PNG"), "x");
    const r = await callProgress("progreso_mostrar", { titulo: "Render", carpeta: dir, extension: ".png", total: 720, resultado: path.join(dir, "v.mp4") }, { conversationId: "c1" });
    expect(r).toContain("1 de 720");
    expect(got).toEqual([["c1", { titulo: "Render", carpeta: dir, extension: "png", total: 720, resultado: path.join(dir, "v.mp4"), desde: expect.any(Number) }]]);
  });

  it("no pone una barra que mentiría", async () => {
    await expect(callProgress("progreso_mostrar", { titulo: "x", carpeta: dir, extension: "png", total: 1 })).rejects.toThrow("carpeta nueva");
    await expect(callProgress("progreso_mostrar", { titulo: "x", carpeta: "frames", extension: "png", total: 5 })).rejects.toThrow("ruta completa");
    await expect(callProgress("progreso_mostrar", { titulo: "x", carpeta: dir, extension: "p/g", total: 5 })).rejects.toThrow("extension");
    expect(got).toEqual([]);
  });
});
