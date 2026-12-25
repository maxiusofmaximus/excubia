import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

it("Alfred conoce por su nombre todas las integraciones del catálogo", () => {
  const catalog = JSON.parse(readFileSync(path.join(import.meta.dirname, "../../core/crates/server/src/integraciones.json"), "utf8")) as Array<{ nombre: string }>;
  const line = readFileSync(path.join(import.meta.dirname, "main.ts"), "utf8").split("\n").find((l) => l.startsWith("Excubia tiene la pantalla Integraciones")) ?? "";
  expect(catalog.map((i) => i.nombre).filter((n) => !line.includes(n))).toEqual([]);
});
