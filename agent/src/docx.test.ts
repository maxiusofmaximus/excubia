import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { docxReplace, docxText, readZip, replaceInXml, writeZip } from "./docx.ts";
import { callDocumentTool } from "./documents.ts";

const p = (...runs: string[]) => `<w:p><w:pPr/>${runs.map((r) => `<w:r><w:rPr><w:b/></w:rPr><w:t>${r}</w:t></w:r>`).join("")}</w:p>`;
const doc = (body: string) =>
  writeZip([
    { name: "[Content_Types].xml", data: Buffer.from("<Types/>") },
    { name: "word/document.xml", data: Buffer.from(`<?xml version="1.0"?><w:document><w:body>${body}</w:body></w:document>`) },
  ]);

describe("Word (.docx)", () => {
  it("el zip que escribe se vuelve a leer igual", () => {
    const z = readZip(writeZip([{ name: "a.txt", data: Buffer.from("hola ñ") }]));
    expect(z[0]).toEqual({ name: "a.txt", data: Buffer.from("hola ñ") });
  });

  it("lee párrafos y tablas", () => {
    const table = `<w:tbl><w:tr><w:tc>${p("Desde")}</w:tc><w:tc>${p("8 de noviembre")}</w:tc></w:tr></w:tbl>`;
    expect(docxText(doc(p("Bitácora ", "8") + table))).toBe("Bitácora 8\nDesde | 8 de noviembre");
  });

  it("cambia un texto aunque Word lo haya partido en trozos, y conserva el formato", () => {
    const r = replaceInXml(p("Del 8 de nov", "iembre al 23 de noviembre"), "8 de noviembre al 23 de noviembre", "24 de noviembre al 9 de diciembre");
    expect(r.count).toBe(1);
    expect(r.xml).toContain("<w:b/></w:rPr><w:t>Del 24 de noviembre al 9 de diciembre</w:t>");
    expect(r.xml.match(/<w:t>/g)).toHaveLength(2);
  });

  it("escapa lo que pone y guarda los espacios de los bordes", () => {
    const r = replaceInXml(p("A"), "A", " x & <y> ");
    expect(r.xml).toContain('<w:t xml:space="preserve"> x &amp; &lt;y&gt; </w:t>');
  });

  it("crea uno nuevo desde otro: cuenta los cambios y el original no cambia", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "excubia-word-"));
    const from = path.join(dir, "Bitácora 8.docx");
    writeFileSync(from, doc(p("Bitácora 8") + p("Del 8 al 23 de noviembre")));
    process.env.EXCUBIA_DOCS = dir;
    return (async () => {
      try {
        const out = await callDocumentTool("word_crear", { plantilla: from, destino: "Bitácora 9.docx", cambios: [{ buscar: "Bitácora 8", poner: "Bitácora 9" }, { buscar: "Del 8 al 23 de noviembre", poner: "Del 24 de noviembre al 9 de diciembre" }, { buscar: "no está", poner: "x" }] });
        expect(out).toContain("(2 cambios)");
        expect(out).toContain("No se encontró: «no está»");
        expect(await callDocumentTool("word_leer", { ruta: path.join(dir, "Bitácora 9.docx") })).toBe("Bitácora 9\nDel 24 de noviembre al 9 de diciembre");
        expect(docxText(readFileSync(from))).toBe("Bitácora 8\nDel 8 al 23 de noviembre");
        await expect(callDocumentTool("word_crear", { plantilla: from, destino: "Bitácora 9.docx", cambios: [] })).rejects.toThrow(/Ya existe/);
      } finally {
        delete process.env.EXCUBIA_DOCS;
      }
    })();
  });

  it("un .docx real de Word (con otras partes) conserva todo lo que no cambia", () => {
    const z = writeZip([{ name: "word/document.xml", data: Buffer.from(`<w:document>${p("hola")}</w:document>`) }, { name: "word/media/image1.png", data: Buffer.from([1, 2, 3]) }]);
    const { doc: out } = docxReplace(z, [{ buscar: "hola", poner: "adiós" }]);
    expect(readZip(out).find((e) => e.name === "word/media/image1.png")?.data).toEqual(Buffer.from([1, 2, 3]));
  });
});

describe("orden de los cambios", () => {
  it("un cambio corto contenido en uno largo no rompe el largo (el caso de la bitácora)", () => {
    const z = doc(p("Fin: 23 de noviembre de 2026") + p("Periodo: del 8 de noviembre al 23 de noviembre de 2026"));
    const { doc: out, counts } = docxReplace(z, [{ buscar: "23 de noviembre de 2026", poner: "9 de diciembre de 2026" }, { buscar: "del 8 de noviembre al 23 de noviembre de 2026", poner: "del 24 de noviembre al 9 de diciembre de 2026" }]);
    expect(counts).toEqual([1, 1]);
    expect(docxText(out)).toBe("Fin: 9 de diciembre de 2026\nPeriodo: del 24 de noviembre al 9 de diciembre de 2026");
  });
});
