import { describe, expect, it } from "vitest";
import { readZip, writeZip } from "./docx.ts";
import { cellRef, setCell, xlsxCreate, xlsxText } from "./xlsx.ts";

const sheet = (rows: string, extra = "") => `<?xml version="1.0"?><worksheet><sheetData>${rows}</sheetData>${extra}</worksheet>`;
function book(sheetXml: string, shared: string[], calcChain = false) {
  const files = [
    { name: "[Content_Types].xml", data: Buffer.from(`<Types>${calcChain ? '<Override PartName="/xl/calcChain.xml" ContentType="calcChain"/>' : ""}</Types>`) },
    { name: "xl/workbook.xml", data: Buffer.from('<workbook><sheets><sheet name="Bitácora" sheetId="1" r:id="rId1"/></sheets><calcPr calcId="1"/></workbook>') },
    { name: "xl/_rels/workbook.xml.rels", data: Buffer.from(`<Relationships><Relationship Id="rId1" Type="ws" Target="worksheets/sheet1.xml"/>${calcChain ? '<Relationship Id="rId9" Type="calcChain" Target="calcChain.xml"/>' : ""}</Relationships>`) },
    { name: "xl/worksheets/sheet1.xml", data: Buffer.from(sheetXml) },
    { name: "xl/sharedStrings.xml", data: Buffer.from(`<sst>${shared.map((s) => `<si>${s}</si>`).join("")}</sst>`) },
    { name: "xl/media/logo.png", data: Buffer.from([9, 9, 9]) },
  ];
  if (calcChain) files.push({ name: "xl/calcChain.xml", data: Buffer.from("<calcChain/>") });
  return writeZip(files);
}
const part = (z: Buffer, name: string) => readZip(z).find((e) => e.name === name)?.data.toString("utf8");

const base = () =>
  book(
    sheet(`<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" s="3" t="s"><v>1</v></c></row><row r="3"><c r="A3" s="2"><v>8</v></c><c r="B3"><f>A3+1</f><v>9</v></c></row>`, '<mergeCells><mergeCell ref="C1:F1"/></mergeCells>'),
    ["<t>BITÁCORA N.° 8</t>", "<r><t>Del 8 de nov</t></r><r><rPr><b/></rPr><t>iembre al 23 de noviembre</t></r>"],
    true,
  );

describe("Excel (.xlsx)", () => {
  it("cellRef entiende columnas de varias letras", () => {
    expect(cellRef("AB12")).toEqual({ col: 28, row: 12 });
    expect(() => cellRef("12B")).toThrow();
  });

  it("lee celdas de texto compartido, números, fórmulas y combinadas", () => {
    expect(xlsxText(base())).toBe(["== Hoja «Bitácora»", "A1: BITÁCORA N.° 8", "C1: Del 8 de noviembre al 23 de noviembre", "A3: 8", "B3: 9 (fórmula)", "Celdas combinadas: C1:F1 (escribe en la primera de cada una)."].join("\n"));
  });

  it("muestra las fechas como en Excel, no como número de días", () => {
    const styles =
      '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="dd&quot; de &quot;mmmm"/><numFmt numFmtId="165" formatCode="0.00&quot;d&quot;"/></numFmts>' +
      '<cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"><alignment horizontal="center"/></xf><xf numFmtId="165"/></cellXfs></styleSheet>';
    const files = readZip(book(sheet('<row r="1"><c r="A1"><v>46350</v></c><c r="B1" s="1"><v>46350</v></c><c r="C1" s="2"><v>46350.5</v></c><c r="D1" s="3"><v>2</v></c></row>'), []));
    const z = writeZip([...files, { name: "xl/styles.xml", data: Buffer.from(styles) }]);
    expect(xlsxText(z).split("\n").slice(1)).toEqual(["A1: 46350", "B1: 24/11/2026", "C1: 24/11/2026", "D1: 2"]);
  });

  it("cambia textos aunque estén partidos en trozos con formato, y el más largo primero", () => {
    const { doc, counts } = xlsxCreate(base(), [{ buscar: "8", poner: "9" }, { buscar: "Del 8 de noviembre al 23 de noviembre", poner: "Del 24 de noviembre al 9 de diciembre" }]);
    expect(counts[1]).toBe(1);
    expect(xlsxText(doc)).toContain("C1: Del 24 de noviembre al 9 de diciembre");
    expect(xlsxText(doc)).toContain("A1: BITÁCORA N.° 9");
    expect(part(doc, "xl/sharedStrings.xml")).toContain("<b/>");
  });

  it("escribe en celdas: conserva el estilo, crea filas y celdas que faltan en su orden", () => {
    const { doc } = xlsxCreate(base(), [], [{ celda: "C1", valor: "Periodo nuevo" }, { celda: "B1", valor: "x" }, { celda: "A2", valor: 24 }, { hoja: "bitácora", celda: "D5", valor: "fin" }]);
    const xml = part(doc, "xl/worksheets/sheet1.xml")!;
    expect(xml).toContain('<c r="C1" s="3" t="inlineStr"><is><t xml:space="preserve">Periodo nuevo</t></is></c>');
    expect(xml.indexOf('r="A1"')).toBeLessThan(xml.indexOf('r="B1"'));
    expect(xml.indexOf('r="B1"')).toBeLessThan(xml.indexOf('r="C1"'));
    expect(xml).toMatch(/<row r="1">.*<\/row><row r="2"><c r="A2"><v>24<\/v><\/c><\/row><row r="3">/);
    expect(xml).toMatch(/<row r="5"><c r="D5" t="inlineStr">.*<\/sheetData>/);
    expect(part(doc, "xl/workbook.xml")).toContain('<calcPr fullCalcOnLoad="1" calcId="1"/>');
    expect(readZip(doc).find((e) => e.name === "xl/media/logo.png")?.data).toEqual(Buffer.from([9, 9, 9]));
  });

  it("al pisar una fórmula quita la cadena de cálculo para que Excel no pida reparar", () => {
    const { doc } = xlsxCreate(base(), [], [{ celda: "B3", valor: 10 }]);
    const names = readZip(doc).map((e) => e.name);
    expect(names).not.toContain("xl/calcChain.xml");
    expect(part(doc, "[Content_Types].xml")).not.toContain("calcChain");
    expect(part(doc, "xl/_rels/workbook.xml.rels")).not.toContain("calcChain");
  });

  it("una hoja que no existe se avisa", () => {
    expect(xlsxCreate(base(), [], [{ hoja: "Otra", celda: "A1", valor: "x" }]).missingSheets).toEqual(["Otra"]);
  });

  it("setCell en una hoja vacía", () => {
    expect(setCell(sheet(""), "A1", "x").xml).toContain('<sheetData><row r="1"><c r="A1" t="inlineStr">');
    expect(setCell("<worksheet><sheetData/></worksheet>", "B2", 3).xml).toBe('<worksheet><sheetData><row r="2"><c r="B2"><v>3</v></c></row></sheetData></worksheet>');
  });
});
