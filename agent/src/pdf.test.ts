import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { writeZip } from "./docx.ts";
import { callDocumentTool } from "./documents.ts";
import { edgePath, pdfText } from "./pdf.ts";
import { docxHtml, excelDate, xlsxHtml } from "./render.ts";

/** Un PDF mínimo hecho a mano, con el contenido comprimido. */
function tinyPdf(content: string): Buffer {
  const stream = deflateSync(Buffer.from(content, "latin1"));
  const parts = [
    "%PDF-1.4\n",
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n",
    "3 0 obj << /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >> endobj\n",
  ];
  const head = Buffer.from(parts.join("") + `4 0 obj << /Length ${stream.length} /Filter /FlateDecode >>\nstream\n`, "latin1");
  const tail = Buffer.from("\nendstream\nendobj\n5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF", "latin1");
  return Buffer.concat([head, stream, tail]);
}

const p = (t: string, b = false) => `<w:p><w:r>${b ? "<w:rPr><w:b/></w:rPr>" : ""}<w:t xml:space="preserve">${t}</w:t></w:r></w:p>`;
const docx = (body: string) => writeZip([{ name: "word/document.xml", data: Buffer.from(`<w:document><w:body>${body}</w:body></w:document>`) }]);
const xlsx = () => writeZip([
  { name: "xl/workbook.xml", data: Buffer.from('<workbook><sheets><sheet name="Bitácora" sheetId="1" r:id="rId1"/></sheets></workbook>') },
  { name: "xl/_rels/workbook.xml.rels", data: Buffer.from('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>') },
  { name: "xl/sharedStrings.xml", data: Buffer.from("<sst><si><t>BITÁCORA N.° 9</t></si><si><t>Fecha de inicio</t></si></sst>") },
  { name: "xl/styles.xml", data: Buffer.from('<styleSheet><fonts><font/><font><b/><sz val="14"/></font></fonts><fills><fill/><fill/><fill><patternFill patternType="solid"><fgColor rgb="FFD9E1F2"/></patternFill></fill></fills><borders><border/><border><left style="thin"/><top style="thin"/></border></borders><cellXfs><xf/><xf fontId="1" fillId="2" borderId="1"><alignment horizontal="center"/></xf><xf numFmtId="14"/></cellXfs></styleSheet>') },
  { name: "xl/worksheets/sheet1.xml", data: Buffer.from('<worksheet><cols><col min="1" max="1" width="20"/></cols><sheetData><row r="1"><c r="A1" s="1" t="s"><v>0</v></c></row><row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2" s="2"><v>46350</v></c></row></sheetData><mergeCells><mergeCell ref="A1:C1"/></mergeCells></worksheet>') },
]);

describe("PDF", () => {
  it("lee el texto de un PDF con el contenido comprimido", () => {
    expect(pdfText(tinyPdf("BT /F1 12 Tf 72 720 Td (Bit\\341cora 9) Tj 0 -20 Td [(Del 24 ) -300 (de noviembre)] TJ ET")).pages).toEqual(["Bitácora 9\nDel 24  de noviembre"]);
  });

  it("dice que no es un PDF", () => {
    expect(() => pdfText(Buffer.from("hola"))).toThrow(/No es un PDF/);
  });

  it("Word a HTML: negrita, tablas con celdas combinadas", () => {
    const tbl = '<w:tbl><w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>' + p("Periodo") + "</w:tc></w:tr><w:tr><w:tc>" + p("Inicio") + "</w:tc><w:tc>" + p("24/11/2026") + "</w:tc></w:tr></w:tbl>";
    const h = docxHtml(docx(p("BITÁCORA 9", true) + tbl));
    expect(h).toContain('<span style="font-weight:bold">BITÁCORA 9</span>');
    expect(h).toMatch(/<td colspan="2"[^>]*><p[^>]*>Periodo<\/p><\/td>/);
  });

  it("Excel a HTML: combinadas, estilo, relleno, bordes y fechas", () => {
    expect(excelDate(46350)).toBe("24/11/2026");
    const h = xlsxHtml(xlsx());
    expect(h).toMatch(/<td colspan="3" style="[^"]*font-weight:bold;font-size:14pt;background:#D9E1F2;border-left:1px solid #000;border-top:1px solid #000;text-align:center[^"]*"><div style="white-space:nowrap">BITÁCORA N.° 9<\/div><\/td>/);
    expect(h).toContain(">24/11/2026</div></td>");
    expect(h).toContain('<col style="width:145px">');
  });

  it.skipIf(!edgePath())("de verdad: Edge imprime el Word y el Excel a PDF y el lector recupera el texto", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "excubia-pdf-test-"));
    process.env.EXCUBIA_DOCS = dir;
    try {
      writeFileSync(path.join(dir, "b9.docx"), docx(p("Bitácora de seguimiento N.° 9", true) + p("Periodo: del 24 de noviembre al 9 de diciembre de 2026")));
      writeFileSync(path.join(dir, "b9.xlsx"), xlsx());
      expect(await callDocumentTool("pdf_crear", { origen: path.join(dir, "b9.docx") })).toContain(path.join(dir, "b9.pdf"));
      const word = await callDocumentTool("pdf_leer", { ruta: path.join(dir, "b9.pdf") });
      expect(word).toContain("Bitácora de seguimiento N.° 9");
      expect(word).toContain("del 24 de noviembre al 9 de diciembre de 2026");
      await callDocumentTool("pdf_crear", { origen: path.join(dir, "b9.xlsx"), destino: "hoja" });
      const excel = await callDocumentTool("pdf_leer", { ruta: path.join(dir, "hoja.pdf") });
      expect(excel).toContain("BITÁCORA N.° 9");
      expect(excel).toContain("24/11/2026");
      expect(readFileSync(path.join(dir, "hoja.pdf")).subarray(0, 5).toString()).toBe("%PDF-");
      await expect(callDocumentTool("pdf_crear", { origen: path.join(dir, "b9.docx") })).rejects.toThrow(/Ya existe/);
    } finally {
      delete process.env.EXCUBIA_DOCS;
    }
  }, 120_000);
});
