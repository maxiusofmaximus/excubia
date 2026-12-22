import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { callDocumentTool } from "./documents.ts";
import { columnName, xlsxNew } from "./xlsxnew.ts";
import { xlsxText } from "./xlsx.ts";

describe("Excel nuevo desde cero", () => {
  it("columnas A…Z, AA", () => {
    expect([0, 25, 26, 27, 701].map(columnName)).toEqual(["A", "Z", "AA", "AB", "ZZ"]);
  });

  it("las filas se leen igual que se escribieron", async () => {
    const book = xlsxNew([{ nombre: "Gastos", filas: [["Fecha", "Concepto", "Valor"], ["2026-12-01", "Mercado", 85000], ["2026-12-03", "Bus", "4200"], ["", "Total", "=SUM(C2:C3)"]] }]);
    const text = await xlsxText(book);
    expect(text).toContain("Gastos");
    expect(text).toContain("Mercado");
    expect(text).toContain("85000");
    expect(text).toContain("4200");
  });

  it("la herramienta lo deja en la carpeta pedida y no pisa otro", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "xl-"));
    const to = path.join(dir, "gastos.xlsx");
    const args = { destino: to, hojas: [{ filas: [["A", "B"], [1, 2]] }] };
    expect(await callDocumentTool("excel_nuevo", args)).toMatch(/^Creado .*gastos\.xlsx \(1 hoja, 2 filas\)\.$/);
    await expect(callDocumentTool("excel_nuevo", args)).rejects.toThrow(/Ya existe/);
  });
});

describe("la tarjeta de excel_nuevo", () => {
  it("muestra las filas como tabla, no en JSON", async () => {
    const { summarize } = await import("./protocol.ts");
    const s = summarize({ destino: "gastos.xlsx", hojas: [{ nombre: "Gastos", filas: [["Fecha", "Valor"], ["2026-12-01", 85000]] }] }, 2000);
    expect(s).toBe("Hojas: \n  Gastos: 2 filas\n    Fecha | Valor\n    2026-12-01 | 85000\nArchivo nuevo: gastos.xlsx");
  });
});
