// Documentos Word (.docx) sin dependencias: un .docx es un zip con XML. Leer su texto y crear uno nuevo a partir de
// otro cambiando textos (fechas, nombres, actividades), conservando el formato del original.
import { deflateRawSync, inflateRawSync } from "node:zlib";

type Entry = { name: string; data: Buffer };

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(b: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Las entradas de un zip (método guardado o deflate), leídas desde el directorio central. */
export function readZip(buf: Buffer): Entry[] {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("No es un documento Word (.docx) válido.");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out: Entry[] = [];
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("El .docx está dañado.");
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + size);
    out.push({ name, data: method === 0 ? Buffer.from(raw) : method === 8 ? inflateRawSync(raw) : (() => { throw new Error(`Compresión ${method} no admitida.`); })() });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

export function writeZip(entries: Entry[]): Buffer {
  const locals: Buffer[] = [], centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, "utf8");
    const comp = deflateRawSync(e.data);
    const crc = crc32(e.data);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(8, 8);
    h.writeUInt32LE(0x00210000, 10); h.writeUInt32LE(crc, 14); h.writeUInt32LE(comp.length, 18); h.writeUInt32LE(e.data.length, 22);
    h.writeUInt16LE(name.length, 26); h.writeUInt16LE(0, 28);
    locals.push(h, name, comp);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(8, 10);
    c.writeUInt32LE(0x00210000, 12); c.writeUInt32LE(crc, 16); c.writeUInt32LE(comp.length, 20); c.writeUInt32LE(e.data.length, 24);
    c.writeUInt16LE(name.length, 28); c.writeUInt32LE(offset, 42);
    centrals.push(c, name);
    offset += 30 + name.length + comp.length;
  }
  const central = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, end]);
}

export const unescapeXml = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
export const escapeXml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Las partes con texto visible: el cuerpo, encabezados, pies y notas. */
const TEXT_PART = /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/;

const T_RE = /(<w:t(?:\s[^>]*)?>)([\s\S]*?)(<\/w:t>)|<w:t(?:\s[^>]*)?\/>/g;
/** En Excel, el texto de una cadena compartida o en línea (<si>/<is>). */
const XT_RE = /(<t(?:\s[^>]*)?>)([\s\S]*?)(<\/t>)|<t(?:\s[^>]*)?\/>/g;

/** El texto de un párrafo (o de cualquier trozo de XML de Word). */
function paragraphText(xml: string): string {
  let s = "";
  for (const m of xml.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br\/>/g)) s += m[1] !== undefined ? unescapeXml(m[1]) : m[0] === "<w:tab/>" ? "\t" : "\n";
  return s;
}

/** El texto del documento: un párrafo por línea; las celdas de una fila de tabla, separadas por « | ». */
export function docxText(buf: Buffer): string {
  const doc = readZip(buf).find((e) => e.name === "word/document.xml");
  if (!doc) throw new Error("No es un documento Word (.docx) válido.");
  const xml = doc.data.toString("utf8");
  const lines: string[] = [];
  const body = xml.replace(/<w:tr[ >][\s\S]*?<\/w:tr>/g, (row) => {
    const cells = [...row.matchAll(/<w:tc[ >][\s\S]*?<\/w:tc>/g)].map((c) => [...c[0].matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)].map((p) => paragraphText(p[0])).join(" ").trim());
    return `<w:p><w:r><w:t>${escapeXml(cells.join(" | "))}</w:t></w:r></w:p>`;
  });
  for (const p of body.matchAll(/<w:p[ >][\s\S]*?<\/w:p>|<w:p\/>/g)) lines.push(paragraphText(p[0]));
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Cambia `find` por `put` dentro de cada párrafo, aunque Word haya partido el texto en varios trozos con formato
 * distinto: el cambio queda en el trozo donde empieza la coincidencia (con su formato) y se quita de los demás.
 */
export function replaceInXml(xml: string, find: string, put: string, kind: "word" | "excel" = "word"): { xml: string; count: number } {
  const [block, tRe, ns] = kind === "word" ? [/<w:p[ >][\s\S]*?<\/w:p>/g, T_RE, "w:"] : [/<(si|is)>[\s\S]*?<\/\1>/g, XT_RE, ""];
  if (!find) return { xml, count: 0 };
  let count = 0;
  const out = xml.replace(block, (p) => {
    const runs: Array<{ start: number; end: number; open: string; text: string; close: string }> = [];
    for (const m of p.matchAll(tRe)) {
      if (m[1] === undefined) continue;
      runs.push({ start: m.index!, end: m.index! + m[0].length, open: m[1], text: unescapeXml(m[2]), close: m[3] });
    }
    let full = runs.map((r) => r.text).join("");
    if (!full.includes(find)) return p;
    const texts = runs.map((r) => r.text);
    let from = 0;
    for (;;) {
      const at = full.indexOf(find, from);
      if (at < 0) break;
      count++;
      // Qué trozo tiene cada carácter de la coincidencia.
      let pos = 0, first = -1;
      let left = find.length;
      for (let i = 0; i < texts.length && left > 0; i++) {
        const len = texts[i].length;
        const s = Math.max(at, pos), e = Math.min(at + find.length, pos + len);
        if (s < e) {
          const a = s - pos, b = e - pos;
          if (first < 0) { first = i; texts[i] = texts[i].slice(0, a) + put + texts[i].slice(b); }
          else texts[i] = texts[i].slice(0, a) + texts[i].slice(b);
          left -= e - s;
        }
        pos += len;
      }
      full = texts.join("");
      from = at + put.length;
    }
    let res = "", last = 0;
    runs.forEach((r, i) => {
      const open = /\s(\w+:)?space="preserve"/.test(r.open) || !/^\s|\s$/.test(texts[i]) ? r.open : r.open.replace(new RegExp(`^<${ns}t`), `<${ns}t xml:space="preserve"`);
      res += p.slice(last, r.start) + open + escapeXml(texts[i]) + r.close;
      last = r.end;
    });
    return res + p.slice(last);
  });
  return { xml: out, count };
}

/** Un .docx nuevo a partir de otro, con los cambios hechos. Devuelve cuántas veces se aplicó cada cambio. */
export function docxReplace(buf: Buffer, changes: Array<{ buscar: string; poner: string }>): { doc: Buffer; counts: number[] } {
  const entries = readZip(buf);
  if (!entries.some((e) => e.name === "word/document.xml")) throw new Error("No es un documento Word (.docx) válido.");
  const counts = changes.map(() => 0);
  const order = changes.map((_, i) => i).sort((x, y) => changes[y].buscar.length - changes[x].buscar.length);
  const out = entries.map((e) => {
    if (!TEXT_PART.test(e.name)) return e;
    let xml = e.data.toString("utf8");
    // El texto más largo primero: si uno contiene a otro («del 8 al 23 de noviembre» y «23 de noviembre»), el
    // corto no rompe al largo antes de tiempo.
    order.forEach((i) => {
      const r = replaceInXml(xml, changes[i].buscar, changes[i].poner);
      xml = r.xml;
      counts[i] += r.count;
    });
    return { name: e.name, data: Buffer.from(xml, "utf8") };
  });
  return { doc: writeZip(out), counts };
}
