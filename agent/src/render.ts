// Word y Excel a HTML para imprimirlos a PDF (con Edge, que trae todo Windows). No pretende ser Office: párrafos,
// negrita/cursiva/subrayado, tamaños, colores, alineación, listas, tablas con celdas combinadas, imágenes; y en
// Excel, anchos de columna, altos de fila, celdas combinadas, rellenos, bordes, fechas y el logo de la hoja.
import path from "node:path";
import { readZip, unescapeXml } from "./docx.ts";
import { cellRef, sharedStrings, sheetsOf } from "./xlsx.ts";

type Entry = { name: string; data: Buffer };
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const attr = (xml: string, name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(xml)?.[1];
const get = (entries: Entry[], name: string) => entries.find((e) => e.name === name);
const IMG: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", bmp: "image/bmp", emf: "image/emf", wmf: "image/wmf" };

function rels(entries: Entry[], relsPath: string, base: string): Map<string, string> {
  const x = get(entries, relsPath)?.data.toString("utf8") ?? "";
  return new Map([...x.matchAll(/<Relationship\b[^>]*>/g)].map((m) => {
    const t = attr(m[0], "Target") ?? "";
    return [attr(m[0], "Id") ?? "", t.startsWith("/") ? t.slice(1) : path.posix.normalize(path.posix.join(base, t))];
  }));
}

function dataUri(entries: Entry[], name: string | undefined): string | undefined {
  const e = name ? get(entries, name) : undefined;
  const type = e && IMG[path.extname(e.name).slice(1).toLowerCase()];
  return e && type && !/emf|wmf/.test(type) ? `data:${type};base64,${e.data.toString("base64")}` : undefined;
}

const page = (body: string, css: string, landscape = false) =>
  `<!doctype html><html><head><meta charset="utf-8"><style>@page{size:A4${landscape ? " landscape" : ""};margin:15mm}body{font-family:Calibri,Arial,sans-serif;font-size:11pt;color:#000}table{border-collapse:collapse}img{max-width:100%}${css}</style></head><body>${body}</body></html>`;

// ——— Word ———

function runHtml(r: string, imgs: Map<string, string>, entries: Entry[]): string {
  const pr = /<w:rPr>([\s\S]*?)<\/w:rPr>/.exec(r)?.[1] ?? "";
  let inner = "";
  for (const m of r.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br\/>|<w:drawing>[\s\S]*?<\/w:drawing>/g)) {
    if (m[1] !== undefined) inner += esc(unescapeXml(m[1]));
    else if (m[0] === "<w:tab/>") inner += "&emsp;";
    else if (m[0] === "<w:br/>") inner += "<br>";
    else {
      const src = dataUri(entries, imgs.get(attr(m[0], "r:embed") ?? ""));
      const cx = Number(attr(m[0], "cx") ?? 0) / 9525; // EMU → px
      if (src) inner += `<img src="${src}"${cx ? ` style="width:${Math.round(cx)}px"` : ""}>`;
    }
  }
  if (!inner) return "";
  const css: string[] = [];
  if (/<w:b\/>|<w:b w:val="(1|true)"\/>/.test(pr)) css.push("font-weight:bold");
  if (/<w:i\/>|<w:i w:val="(1|true)"\/>/.test(pr)) css.push("font-style:italic");
  if (/<w:u w:val="(?!none)/.test(pr)) css.push("text-decoration:underline");
  const sz = attr(/<w:sz [^>]*>/.exec(pr)?.[0] ?? "", "w:val");
  if (sz) css.push(`font-size:${Number(sz) / 2}pt`);
  const color = attr(/<w:color [^>]*>/.exec(pr)?.[0] ?? "", "w:val");
  if (color && color !== "auto") css.push(`color:#${color}`);
  return css.length ? `<span style="${css.join(";")}">${inner}</span>` : inner;
}

function paraHtml(p: string, imgs: Map<string, string>, entries: Entry[]): string {
  const ppr = /<w:pPr>([\s\S]*?)<\/w:pPr>/.exec(p)?.[1] ?? "";
  const jc = attr(/<w:jc [^>]*>/.exec(ppr)?.[0] ?? "", "w:val");
  const style = attr(/<w:pStyle [^>]*>/.exec(ppr)?.[0] ?? "", "w:val") ?? "";
  const runs = [...p.matchAll(/<w:r[ >][\s\S]*?<\/w:r>/g)].map((r) => runHtml(r[0], imgs, entries)).join("");
  const css = [`margin:0 0 6pt 0`, jc ? `text-align:${jc === "both" ? "justify" : jc === "center" ? "center" : jc === "right" || jc === "end" ? "right" : "left"}` : ""].filter(Boolean).join(";");
  const bullet = /<w:numPr>/.test(ppr) ? "•&nbsp;" : "";
  const h = /^(Heading|Ttulo|Título)(\d)$/i.exec(style);
  return h ? `<h${h[2]} style="${css}">${runs}</h${h[2]}>` : `<p style="${css}">${bullet}${runs || "&nbsp;"}</p>`;
}

function tableHtml(t: string, imgs: Map<string, string>, entries: Entry[]): string {
  const rows = [...t.matchAll(/<w:tr[ >][\s\S]*?<\/w:tr>/g)].map((r) => [...r[0].matchAll(/<w:tc>[\s\S]*?<\/w:tc>|<w:tc [\s\S]*?<\/w:tc>/g)].map((c) => c[0]));
  // vMerge: la celda «restart» abarca las de debajo que «continúan» en la misma columna de la cuadrícula.
  const grid = rows.map((cells) => {
    let col = 0;
    return cells.map((c) => {
      const span = Number(attr(/<w:gridSpan [^>]*>/.exec(c)?.[0] ?? "", "w:val") ?? 1);
      const vm = /<w:vMerge\/>|<w:vMerge w:val="continue"\/>/.test(c) ? "continue" : /<w:vMerge w:val="restart"\/>/.test(c) ? "restart" : "";
      const cell = { c, span, vm, col, rowspan: 1 };
      col += span;
      return cell;
    });
  });
  grid.forEach((cells, ri) => cells.forEach((cell) => {
    if (cell.vm !== "restart") return;
    for (let k = ri + 1; k < grid.length; k++) {
      if (grid[k].find((x) => x.col === cell.col)?.vm === "continue") cell.rowspan++;
      else break;
    }
  }));
  const body = grid.map((cells) => `<tr>${cells.filter((x) => x.vm !== "continue").map((x) => {
    const content = [...x.c.matchAll(/<w:p[ >][\s\S]*?<\/w:p>|<w:p\/>/g)].map((p) => paraHtml(p[0], imgs, entries)).join("");
    const shade = attr(/<w:shd [^>]*>/.exec(x.c)?.[0] ?? "", "w:fill");
    return `<td${x.span > 1 ? ` colspan="${x.span}"` : ""}${x.rowspan > 1 ? ` rowspan="${x.rowspan}"` : ""} style="border:1px solid #000;padding:3px 5px;vertical-align:top${shade && shade !== "auto" ? `;background:#${shade}` : ""}">${content}</td>`;
  }).join("")}</tr>`).join("");
  return `<table style="width:100%;margin:0 0 8pt 0">${body}</table>`;
}

export function docxHtml(buf: Buffer): string {
  const entries = readZip(buf);
  const xml = get(entries, "word/document.xml")?.data.toString("utf8");
  if (!xml) throw new Error("No es un documento Word (.docx) válido.");
  const imgs = rels(entries, "word/_rels/document.xml.rels", "word");
  const body = /<w:body>([\s\S]*)<\/w:body>/.exec(xml)?.[1] ?? "";
  const out: string[] = [];
  for (const m of body.matchAll(/<w:tbl>[\s\S]*?<\/w:tbl>|<w:p[ >][\s\S]*?<\/w:p>|<w:p\/>/g)) out.push(m[0].startsWith("<w:tbl") ? tableHtml(m[0], imgs, entries) : paraHtml(m[0], imgs, entries));
  const landscape = /<w:pgSz [^>]*w:orient="landscape"/.test(xml);
  return page(out.join(""), "h1,h2,h3{font-weight:bold}", landscape);
}

// ——— Excel ———

/** Una fecha de Excel (días desde 1900) en dd/mm/aaaa. */
export function excelDate(serial: number): string {
  const d = new Date(Date.UTC(1899, 11, 30) + Math.round(serial * 86_400_000));
  return `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${d.getUTCFullYear()}`;
}

type Style = { css: string; date: boolean };

function styles(entries: Entry[]): Style[] {
  const x = get(entries, "xl/styles.xml")?.data.toString("utf8") ?? "";
  const section = (tag: string) => new RegExp(`<(\\w+:)?${tag}\\b[^>]*>([\\s\\S]*?)</(\\w+:)?${tag}>`).exec(x)?.[2] ?? "";
  const items = (s: string, tag: string) => [...s.matchAll(new RegExp(`<${tag}\\b[^>]*?(?:/>|>[\\s\\S]*?</${tag}>)`, "g"))].map((m) => m[0]);
  const fonts = items(section("fonts"), "font");
  const fills = items(section("fills"), "fill");
  const borders = items(section("borders"), "border");
  const customDates = new Set([...section("numFmts").matchAll(/<numFmt\b[^>]*>/g)].filter((m) => /[dmy]/i.test((attr(m[0], "formatCode") ?? "").replace(/\[[^\]]*\]|"[^"]*"/g, ""))).map((m) => Number(attr(m[0], "numFmtId"))));
  const rgb = (s: string) => { const v = attr(s, "rgb"); return v && v.length >= 6 ? `#${v.slice(-6)}` : undefined; };
  return items(section("cellXfs"), "xf").map((xf) => {
    const css: string[] = [];
    const font = fonts[Number(attr(xf, "fontId") ?? 0)] ?? "";
    if (/<b\/>|<b val="(1|true)"\/>/.test(font)) css.push("font-weight:bold");
    if (/<i\/>/.test(font)) css.push("font-style:italic");
    const sz = attr(/<sz [^>]*>/.exec(font)?.[0] ?? "", "val");
    if (sz) css.push(`font-size:${sz}pt`);
    const fc = rgb(/<color [^>]*>/.exec(font)?.[0] ?? "");
    if (fc && fc !== "#000000") css.push(`color:${fc}`);
    const fill = fills[Number(attr(xf, "fillId") ?? 0)] ?? "";
    const bg = /patternType="solid"/.test(fill) ? rgb(/<fgColor [^>]*>/.exec(fill)?.[0] ?? "") : undefined;
    if (bg) css.push(`background:${bg}`);
    const border = borders[Number(attr(xf, "borderId") ?? 0)] ?? "";
    for (const side of ["left", "right", "top", "bottom"]) if (new RegExp(`<${side} style="`).test(border)) css.push(`border-${side}:1px solid #000`);
    const al = /<alignment\b[^>]*>/.exec(xf)?.[0] ?? "";
    const h = attr(al, "horizontal"), v = attr(al, "vertical");
    if (h) css.push(`text-align:${h === "centerContinuous" ? "center" : h}`);
    css.push(`vertical-align:${v === "center" ? "middle" : v === "top" ? "top" : "bottom"}`);
    css.push(/wrapText="(1|true)"/.test(al) ? "white-space:pre-wrap" : "white-space:nowrap");
    const fmt = Number(attr(xf, "numFmtId") ?? 0);
    return { css: css.join(";"), date: (fmt >= 14 && fmt <= 22) || (fmt >= 45 && fmt <= 47) || customDates.has(fmt) };
  });
}

/** Las imágenes de una hoja (el logo del formato), en la celda donde empieza cada una. */
function sheetImages(entries: Entry[], sheetPath: string): Map<string, string> {
  const out = new Map<string, string>();
  const dir = path.posix.dirname(sheetPath);
  const sr = rels(entries, `${dir}/_rels/${path.posix.basename(sheetPath)}.rels`, dir);
  const sheet = get(entries, sheetPath)?.data.toString("utf8") ?? "";
  const drawingId = attr(/<drawing\b[^>]*>/.exec(sheet)?.[0] ?? "", "r:id");
  const drawing = drawingId ? sr.get(drawingId) : undefined;
  if (!drawing) return out;
  const ddir = path.posix.dirname(drawing);
  const dr = rels(entries, `${ddir}/_rels/${path.posix.basename(drawing)}.rels`, ddir);
  const x = get(entries, drawing)?.data.toString("utf8") ?? "";
  for (const a of x.matchAll(/<xdr:(twoCellAnchor|oneCellAnchor)\b[\s\S]*?<\/xdr:\1>/g)) {
    const col = Number(/<xdr:from>\s*<xdr:col>(\d+)<\/xdr:col>/.exec(a[0])?.[1] ?? -1);
    const row = Number(/<xdr:from>[\s\S]*?<xdr:row>(\d+)<\/xdr:row>/.exec(a[0])?.[1] ?? -1);
    const src = dataUri(entries, dr.get(attr(/<a:blip\b[^>]*>/.exec(a[0])?.[0] ?? "", "r:embed") ?? ""));
    const cx = Number(attr(/<a:ext\b[^>]*>/.exec(a[0])?.[0] ?? "", "cx") ?? 0) / 9525;
    if (src && col >= 0 && row >= 0) out.set(`${col + 1}:${row + 1}`, (out.get(`${col + 1}:${row + 1}`) ?? "") + `<img src="${src}" style="${cx ? `width:${Math.round(cx)}px;` : "max-height:80px;"}max-width:100%">`);
  }
  return out;
}

export function xlsxHtml(buf: Buffer): string {
  const entries = readZip(buf);
  const shared = sharedStrings(entries);
  const st = styles(entries);
  const parts: string[] = [];
  let landscape = false;
  for (const s of sheetsOf(entries)) {
    const xml = get(entries, s.path)?.data.toString("utf8") ?? "";
    const cells = new Map<string, { html: string; style: number }>();
    let maxCol = 0, maxRow = 0;
    for (const m of xml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = attr(m[1], "r");
      if (!ref) continue;
      const { col, row } = cellRef(ref);
      const t = attr(m[1], "t"), si = Number(attr(m[1], "s") ?? 0), inner = m[2] ?? "";
      const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
      let val = t === "s" ? shared[Number(v)] ?? "" : t === "inlineStr" ? [...inner.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((x) => unescapeXml(x[1])).join("") : v !== undefined ? unescapeXml(v) : "";
      if (val && !t && st[si]?.date && /^\d+(\.\d+)?$/.test(val)) val = excelDate(Number(val));
      if (t === "b") val = val === "1" ? "VERDADERO" : "FALSO";
      cells.set(`${col}:${row}`, { html: esc(val).replace(/\n/g, "<br>"), style: si });
      if (val || si) { maxCol = Math.max(maxCol, col); maxRow = Math.max(maxRow, row); }
    }
    const images = sheetImages(entries, s.path);
    for (const k of images.keys()) { const [c, r] = k.split(":").map(Number); maxCol = Math.max(maxCol, c); maxRow = Math.max(maxRow, r); }
    if (!maxRow) continue;
    const merges = [...xml.matchAll(/<mergeCell\b[^>]*\bref="([A-Z]+\d+):([A-Z]+\d+)"/g)].map((m) => ({ a: cellRef(m[1]), b: cellRef(m[2]) }));
    for (const { b } of merges) { maxCol = Math.max(maxCol, b.col); maxRow = Math.max(maxRow, b.row); }
    const covered = new Set<string>();
    const span = new Map<string, [number, number]>();
    for (const { a, b } of merges) {
      span.set(`${a.col}:${a.row}`, [b.col - a.col + 1, b.row - a.row + 1]);
      for (let r = a.row; r <= b.row; r++) for (let c = a.col; c <= b.col; c++) if (r !== a.row || c !== a.col) covered.add(`${c}:${r}`);
    }
    const widths = new Map<number, number>();
    for (const m of xml.matchAll(/<col\b[^>]*>/g)) {
      const w = Number(attr(m[0], "width") ?? 0), min = Number(attr(m[0], "min")), max = Number(attr(m[0], "max"));
      for (let c = min; c <= Math.min(max, 200); c++) widths.set(c, Math.round(w * 7 + 5));
    }
    const heights = new Map([...xml.matchAll(/<row\b[^>]*>/g)].filter((m) => attr(m[0], "ht")).map((m) => [Number(attr(m[0], "r")), Number(attr(m[0], "ht"))]));
    const cols = Array.from({ length: maxCol }, (_, i) => `<col style="width:${widths.get(i + 1) ?? 64}px">`).join("");
    // Como Excel: un texto que no cabe ocupa las celdas vacías de la derecha y se corta en la primera que tiene algo.
    const spill = (c: number, r: number, span: number, html: string) => {
      if (/white-space:pre-wrap/.test(st[cells.get(`${c}:${r}`)?.style ?? 0]?.css ?? "")) return html;
      let w = 0;
      for (let k = c; k < c + span; k++) w += widths.get(k) ?? 64;
      let k = c + span;
      for (; k <= maxCol && !cells.get(`${k}:${r}`)?.html && !covered.has(`${k}:${r}`); k++) w += widths.get(k) ?? 64;
      if (k > maxCol) return `<div style="white-space:nowrap">${html}</div>`;
      return `<div style="width:${w - 4}px;overflow:hidden;white-space:nowrap">${html}</div>`;
    };
    const rows: string[] = [];
    for (let r = 1; r <= maxRow; r++) {
      const tds: string[] = [];
      for (let c = 1; c <= maxCol; c++) {
        const k = `${c}:${r}`;
        if (covered.has(k)) continue;
        const cell = cells.get(k), sp = span.get(k);
        tds.push(`<td${sp && sp[0] > 1 ? ` colspan="${sp[0]}"` : ""}${sp && sp[1] > 1 ? ` rowspan="${sp[1]}"` : ""} style="padding:1px 2px;${st[cell?.style ?? 0]?.css ?? ""}">${images.get(k) ?? ""}${cell?.html ? spill(c, r, sp?.[0] ?? 1, cell.html) : ""}</td>`);
      }
      rows.push(`<tr${heights.get(r) ? ` style="height:${Math.round(heights.get(r)! * 1.33)}px"` : ""}>${tds.join("")}</tr>`);
    }
    const width = Array.from({ length: maxCol }, (_, i) => widths.get(i + 1) ?? 64).reduce((x, y) => x + y, 0);
    // Que quepa en la hoja: horizontal si es ancha, y reducida si aún no cabe (A4 menos márgenes, a 96 ppp).
    if (width > 680) landscape = true;
    const zoom = Math.min(1, (landscape ? 1010 : 680) / width);
    parts.push(`<table style="table-layout:fixed;width:${width}px${zoom < 1 ? `;zoom:${zoom.toFixed(3)}` : ""}">${cols}${rows.join("")}</table>`);
  }
  if (!parts.length) throw new Error("El libro no tiene celdas con datos.");
  return page(parts.join('<div style="break-after:page"></div>'), "td{overflow:visible;font-size:11pt;max-width:0}td>div{position:relative;z-index:1}", landscape);
}
