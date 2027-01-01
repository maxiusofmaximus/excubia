import { describe, expect, it } from "vitest";
import { progressLine, span, type Reading } from "./JobProgress";
import { initialSession, reduce } from "@/lib/session";

const r = (o: Partial<Reading>): Reading => ({ hechos: 117, total: 720, estado: "marcha", faltan: 5400, quieto: 3, ...o });

describe("barra de un trabajo largo", () => {
  it("dice cuánto falta con palabras", () => {
    expect([span(20), span(600), span(5400), span(7200)]).toEqual(["menos de un minuto", "10 min", "1 h 30 min", "2 h"]);
    expect(progressLine(r({}))).toBe("117 de 720 · falta más o menos 1 h 30 min");
    expect(progressLine(r({ faltan: null }))).toContain("calculando");
  });
  it("no finge que avanza si está parado, ni que acabó si falta unirlo", () => {
    expect(progressLine(r({ estado: "parado", quieto: 900 }))).toContain("sin avanzar desde hace 15 min");
    expect(progressLine(r({ estado: "uniendo", hechos: 720 }))).toContain("preparando el archivo final");
  });
  it("entra en la conversación", () => {
    const s = reduce(initialSession, { type: "progress", titulo: "Render", carpeta: "C:\\x", extension: "png", total: 720, desde: 1 } as never);
    expect(s.thread[s.thread.length - 1]).toEqual({ kind: "progress", job: { titulo: "Render", carpeta: "C:\\x", extension: "png", total: 720, desde: 1 } });
  });
});
