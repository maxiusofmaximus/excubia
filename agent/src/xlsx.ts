// Hojas de Excel (.xlsx) sin dependencias, como los .docx: un zip con XML. Leer las celdas y crear un libro nuevo a
// partir de otro (un formato oficial, por ejemplo) cambiando textos o escribiendo en celdas, sin tocar el resto:
// estilos, celdas combinadas, imágenes y logos quedan igual.
import { escapeXml, readZip, replaceInXml, unescapeXml, writeZip } from "./docx.ts";

type Entry = { name: string; data: Buffer };
type Sheet = { name: string; path: string };

const text = (e: Entry | undefined) => (e ? e.data.toString("utf8") : "");

export function sheetsOf(entries: Entry[]): Sheet[] {
  const wb = text(entries.find((e) => e.name === "xl/workbook.xml"));
  const rels = text(entries.find((e) => e.name === "xl/_rels/workbook.xml.rels"));
  if (!wb) throw new Error("No es un libro de Excel (.xlsx) válido.");
  const target = new Map([...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => [/\bId="([^"]+)"/.exec(m[0])?.[1], /\bTarget="([^"]+)"/.exec(m[0])?.[1]]));
  return [...wb.matchAll(/<sheet\b[^>]*>/g)].map((m) => {
    const name = unescapeXml(/\bname="([^"]*)"/.exec(m[0])?.[1] ?? "");
    const t = target.get(/\br:id="([^"]+)"/.exec(m[0])?.[1]) ?? "";
    return { name, path: t.startsWith("/") ? t.slice(1) : `xl/${t}` };
  });
}

const tText = (xml: string) => [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => unescapeXml(m[1])).join("");

export function sharedStrings(entries: Entry[]): string[] {
  return [...text(entries.find((e) => e.name === "xl/sharedStrings.xml")).matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)].map((m) => tText(m[1] ?? ""));
}

/** «AB12» → columna 28, fila 12. */
export function cellRef(ref: string): { col: number; row: number } {
  const m = /^([A-Z]{1,3})(\d+)$/.exec(ref.toUpperCase().trim());
  if (!m) throw new Error(`«${ref}» no es una celda (por ejemplo B7).`);
  return { col: [...m[1]].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0), row: Number(m[2]) };
}

const CELL_RE = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;

/** El texto del libro: por hoja, cada celda con algo, «B7: valor». */
export function xlsxText(buf: Buffer, max = 4000): string {
  const entries = readZip(buf);
  const shared = sharedStrings(entries);
  const out: string[] = [];
  let n = 0;
  for (const s of sheetsOf(entries)) {
    out.push(`== Hoja «${s.name}»`);
    const xml = text(entries.find((e) => e.name === s.path));
    const merged = [...xml.matchAll(/<mergeCell\b[^>]*\bref="([^"]+)"/g)].map((m) => m[1]);
    for (const m of xml.matchAll(CELL_RE)) {
      const attrs = m[1], inner = m[2] ?? "";
      const ref = /\br="([^"]+)"/.exec(attrs)?.[1];
      const t = /\bt="([^"]+)"/.exec(attrs)?.[1];
      const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
      const val = t === "s" ? shared[Number(v)] : t === "inlineStr" ? tText(inner) : v !== undefined ? unescapeXml(v) : "";
      if (!ref || val === undefined || val === "") continue;
      if (++n > max) { out.push(`… (más de ${max} celdas; el resto no se muestra)`); return out.join("\n"); }
      out.push(`${ref}: ${val.replace(/\r?\n/g, " ⏎ ")}${/<f[ >]/.test(inner) ? " (fórmula)" : ""}`);
    }
    if (merged.length) out.push(`Celdas combinadas: ${merged.join(", ")} (escribe en la primera de cada una).`);
  }
  return out.join("\n");
}

/** Escribe un valor en una celda de una hoja (la crea si no existe), conservando su estilo. */
export function setCell(xml: string, ref: string, value: string | number): { xml: string; hadFormula: boolean } {
  const { col, row } = cellRef(ref);
  const R = ref.toUpperCase();
  const body = typeof value === "number" ? `<v>${value}</v>` : `<is><t xml:space="preserve">${escapeXml(value)}</t></is>`;
  const make = (style: string) => `<c r="${R}"${style}${typeof value === "number" ? "" : ' t="inlineStr"'}>${body}</c>`;
  let hadFormula = false;
  const existing = new RegExp(`<c\\b(?=[^>]*\\br="${R}")([^>]*?)(?:/>|>([\\s\\S]*?)</c>)`);
  const m = existing.exec(xml);
  if (m) {
    hadFormula = /<f[ >]/.test(m[2] ?? "");
    const style = / s="\d+"/.exec(m[1])?.[0] ?? "";
    return { xml: xml.slice(0, m.index) + make(style) + xml.slice(m.index + m[0].length), hadFormula };
  }
  const cell = make("");
  const rowRe = new RegExp(`<row\\b(?=[^>]*\\br="${row}")([^>]*?)(/>|>([\\s\\S]*?)</row>)`);
  const r = rowRe.exec(xml);
  if (r) {
    const inner = r[3] ?? "";
    const cells = [...inner.matchAll(CELL_RE)];
    const after = cells.find((c) => cellRef(/\br="([^"]+)"/.exec(c[1])![1]).col > col);
    const newInner = after ? inner.slice(0, after.index) + cell + inner.slice(after.index) : inner + cell;
    return { xml: xml.slice(0, r.index) + `<row${r[1]}>${newInner}</row>` + xml.slice(r.index + r[0].length), hadFormula };
  }
  const newRow = `<row r="${row}">${cell}</row>`;
  if (/<sheetData\s*\/>/.test(xml)) return { xml: xml.replace(/<sheetData\s*\/>/, `<sheetData>${newRow}</sheetData>`), hadFormula };
  const rows = [...xml.matchAll(/<row\b[^>]*\br="(\d+)"[^>]*?(?:\/>|>[\s\S]*?<\/row>)/g)];
  const next = rows.find((x) => Number(x[1]) > row);
  if (next) return { xml: xml.slice(0, next.index) + newRow + xml.slice(next.index), hadFormula };
  return { xml: xml.replace("</sheetData>", `${newRow}</sheetData>`), hadFormula };
}

export type CellWrite = { hoja?: string; celda: string; valor: string | number };

/** Un libro nuevo a partir de otro: textos cambiados (el más largo primero) y celdas escritas. */
export function xlsxCreate(buf: Buffer, changes: Array<{ buscar: string; poner: string }>, cells: CellWrite[] = []): { doc: Buffer; counts: number[]; missingSheets: string[] } {
  let entries = readZip(buf);
  const sheets = sheetsOf(entries);
  const counts = changes.map(() => 0);
  const order = changes.map((_, i) => i).sort((x, y) => changes[y].buscar.length - changes[x].buscar.length);
  const sheetPaths = new Set(sheets.map((s) => s.path));
  entries = entries.map((e) => {
    if (e.name !== "xl/sharedStrings.xml" && !sheetPaths.has(e.name)) return e;
    let xml = e.data.toString("utf8");
    for (const i of order) {
      const r = replaceInXml(xml, changes[i].buscar, changes[i].poner, "excel");
      xml = r.xml;
      counts[i] += r.count;
    }
    return { name: e.name, data: Buffer.from(xml, "utf8") };
  });
  const missingSheets: string[] = [];
  let formulas = false;
  for (const c of cells) {
    const sheet = c.hoja ? sheets.find((s) => s.name.toLowerCase() === c.hoja!.toLowerCase()) : sheets[0];
    if (!sheet) { missingSheets.push(c.hoja!); continue; }
    const e = entries.find((x) => x.name === sheet.path)!;
    const r = setCell(e.data.toString("utf8"), c.celda, c.valor);
    formulas ||= r.hadFormula;
    e.data = Buffer.from(r.xml, "utf8");
  }
  if (cells.length) {
    // Que Excel recalcule al abrir: las fórmulas que dependen de lo escrito no se quedan con el valor viejo.
    const wb = entries.find((e) => e.name === "xl/workbook.xml")!;
    let x = wb.data.toString("utf8");
    x = /<calcPr\b/.test(x) ? x.replace(/<calcPr\b(?![^>]*fullCalcOnLoad)/, '<calcPr fullCalcOnLoad="1"') : x.replace("</workbook>", '<calcPr fullCalcOnLoad="1"/></workbook>');
    wb.data = Buffer.from(x, "utf8");
  }
  if (formulas) {
    // Una fórmula sustituida deja la cadena de cálculo desfasada: sin ella, Excel la rehace sin pedir reparar el libro.
    entries = entries.filter((e) => e.name !== "xl/calcChain.xml").map((e) => {
      if (e.name === "[Content_Types].xml") return { ...e, data: Buffer.from(e.data.toString("utf8").replace(/<Override\b[^>]*calcChain[^>]*\/>/, ""), "utf8") };
      if (e.name === "xl/_rels/workbook.xml.rels") return { ...e, data: Buffer.from(e.data.toString("utf8").replace(/<Relationship\b[^>]*calcChain[^>]*\/>/, ""), "utf8") };
      return e;
    });
  }
  return { doc: writeZip(entries), counts, missingSheets };
}
