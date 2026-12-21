import { describe, expect, it } from "vitest";
import { docxText } from "./docx.ts";
import { wordBody, wordNew } from "./wordnew.ts";
import { shellFolder } from "./folders.ts";

describe("Word desde cero", () => {
  it("títulos, viñetas, numeradas, tabla con cabecera y negritas se leen de vuelta", () => {
    const doc = wordNew(["# Lista de compras", "Precios en **COP**.", "", "- arroz", "1. primero", "| Producto | Precio |", "|---|---|", "| Arroz | $10.000 |", "| Pan & leche | <$7.000> |"].join("\n"));
    expect(docxText(doc)).toBe(["Lista de compras", "Precios en COP.", "•\tarroz", "1.\tprimero", "Producto | Precio", "Arroz | $10.000", "Pan & leche | <$7.000>"].join("\n"));
  });

  it("marca el título, la cabecera de la tabla y la negrita", () => {
    const body = wordBody("# T\n**fuerte** y normal\n| a | b |\n| 1 | 2 |");
    expect(body).toContain('<w:pStyle w:val="Title"/>');
    expect(body).toContain("<w:tblHeader/>");
    expect(body).toMatch(/<w:b\/><\/w:rPr><w:t xml:space="preserve">fuerte</);
    expect(body).not.toContain("**");
  });
});

describe("carpetas de la persona", () => {
  it("resuelve %USERPROFILE% y OneDrive del registro", () => {
    const out = "\r\nHKEY_CURRENT_USER\\Software\\...\\User Shell Folders\r\n    Desktop    REG_EXPAND_SZ    %USERPROFILE%\\OneDrive\\Escritorio\r\n";
    expect(shellFolder(out, { USERPROFILE: "C:\\Users\\ana" })).toBe("C:\\Users\\ana\\OneDrive\\Escritorio");
    expect(shellFolder("nada", {})).toBeUndefined();
  });
});
