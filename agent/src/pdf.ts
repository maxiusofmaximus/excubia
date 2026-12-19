// PDF sin dependencias. Leer: el texto de las páginas (objetos y flujos comprimidos, fuentes con tabla ToUnicode, como
// los que exportan Word o los navegadores). Un PDF escaneado no tiene texto: se dice. Crear: Edge (viene con Windows)
// imprime a PDF el HTML que hace Excubia de un Word o un Excel, sin abrir ninguna ventana.
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { inflateRawSync, inflateSync } from "node:zlib";

type Obj = { dict: string; stream?: Buffer };

function inflate(b: Buffer): Buffer {
  try {
    return inflateSync(b);
  } catch {
    try {
      return inflateRawSync(b.subarray(2));
    } catch {
      return Buffer.alloc(0);
    }
  }
}

/** Todos los objetos, también los guardados dentro de flujos de objetos (/ObjStm). */
export function pdfObjects(buf: Buffer): Map<number, Obj> {
  const s = buf.toString("latin1");
  const objs = new Map<number, Obj>();
  for (const m of s.matchAll(/(\d+)\s+\d+\s+obj\b([\s\S]*?)endobj/g)) {
    const body = m[2];
    const si = body.search(/stream\r?\n/);
    if (si < 0) { objs.set(Number(m[1]), { dict: body }); continue; }
    const dict = body.slice(0, si);
    const start = m.index! + m[0].indexOf(body) + si + (/stream\r\n/.test(body.slice(si, si + 8)) ? 8 : 7);
    const end = s.lastIndexOf("endstream", m.index! + m[0].length);
    let raw = buf.subarray(start, end);
    while (raw.length && (raw[raw.length - 1] === 0x0a || raw[raw.length - 1] === 0x0d)) raw = raw.subarray(0, raw.length - 1);
    objs.set(Number(m[1]), { dict, stream: /\/FlateDecode/.test(dict) ? inflate(raw) : /\/Filter/.test(dict) ? undefined : raw });
  }
  for (const [, o] of [...objs]) {
    if (!/\/Type\s*\/ObjStm/.test(o.dict) || !o.stream) continue;
    const first = Number(/\/First\s+(\d+)/.exec(o.dict)?.[1] ?? 0);
    const txt = o.stream.toString("latin1");
    const nums = txt.slice(0, first).trim().split(/\s+/).map(Number);
    for (let i = 0; i < nums.length; i += 2) {
      const from = first + nums[i + 1], to = i + 3 < nums.length ? first + nums[i + 3] : txt.length;
      if (!objs.has(nums[i])) objs.set(nums[i], { dict: txt.slice(from, to) });
    }
  }
  return objs;
}

/** El diccionario «<< … >>» que sigue a /clave, contando los anidados. */
export function inlineDict(d: string, key: string): string {
  const m = new RegExp(`/${key}\\s*<<`).exec(d);
  if (!m) return "";
  let depth = 0;
  for (let i = m.index + m[0].length - 2; i < d.length - 1; i++) {
    if (d[i] === "<" && d[i + 1] === "<") { depth++; i++; }
    else if (d[i] === ">" && d[i + 1] === ">") { depth--; i++; if (!depth) return d.slice(m.index + m[0].length - 2, i + 1); }
  }
  return "";
}

const ref = (d: string, key: string) => { const m = new RegExp(`/${key}\\s+(\\d+)\\s+\\d+\\s+R`).exec(d); return m ? Number(m[1]) : undefined; };

/** Una tabla ToUnicode: código → texto (bfchar y bfrange). */
function cmap(txt: string): { map: Map<number, string>; bytes: number } {
  const map = new Map<number, string>();
  const hex = (h: string) => { const b = Buffer.from(h.length % 4 ? h : h, "hex"); let out = ""; for (let i = 0; i + 1 < b.length; i += 2) out += String.fromCharCode(b.readUInt16BE(i)); return b.length === 1 ? String.fromCharCode(b[0]) : out; };
  let bytes = 1;
  for (const blk of txt.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) for (const m of blk[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g)) { bytes = Math.max(bytes, m[1].length / 2); map.set(parseInt(m[1], 16), hex(m[2])); }
  for (const blk of txt.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const m of blk[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<([0-9a-fA-F]+)>|\[([^\]]*)\])/g)) {
      bytes = Math.max(bytes, m[1].length / 2);
      const a = parseInt(m[1], 16), b = parseInt(m[2], 16);
      if (m[4] !== undefined) { const base = parseInt(m[4], 16); for (let c = a; c <= b && c - a < 65536; c++) map.set(c, String.fromCharCode(base + c - a)); }
      else [...(m[5] ?? "").matchAll(/<([0-9a-fA-F]+)>/g)].forEach((x, i) => map.set(a + i, hex(x[1])));
    }
  }
  return { map, bytes };
}

/** Bytes de una cadena literal «(…)» del PDF, con sus escapes. */
function literal(s: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch !== "\\") { out.push(s.charCodeAt(i) & 0xff); continue; }
    const n = s[++i];
    if (n === undefined) break;
    if (/[0-7]/.test(n)) { let o = n; while (o.length < 3 && /[0-7]/.test(s[i + 1] ?? "")) o += s[++i]; out.push(parseInt(o, 8) & 0xff); }
    else if (n === "\r" || n === "\n") { if (n === "\r" && s[i + 1] === "\n") i++; }
    else out.push(({ n: 10, r: 13, t: 9, b: 8, f: 12 } as Record<string, number>)[n] ?? n.charCodeAt(0));
  }
  return out;
}

function decode(bytes: number[], font: { map: Map<number, string>; bytes: number } | undefined): string {
  if (!font || !font.map.size) return String.fromCharCode(...bytes.map((b) => (b === 0 ? 32 : b)));
  let out = "";
  for (let i = 0; i < bytes.length; i += font.bytes) {
    const code = font.bytes === 2 ? (bytes[i] << 8) | (bytes[i + 1] ?? 0) : bytes[i];
    out += font.map.get(code) ?? (font.bytes === 1 ? String.fromCharCode(code) : "");
  }
  return out;
}

/** El texto de un flujo de contenido de una página. */
function contentText(c: string, fonts: Map<string, { map: Map<number, string>; bytes: number }>): string {
  let out = "", font: { map: Map<number, string>; bytes: number } | undefined;
  let lastY: number | undefined;
  const tok = /\/([^\s/<>\[\]()]+)\s+[-\d.]+\s+Tf|\((?:\\[\s\S]|[^\\)])*\)|<[0-9a-fA-F\s]*>|\[|\]|-?\d*\.?\d+|T\*|Tj|TJ|'|"|Td|TD|Tm|ET|BT/g;
  const stack: Array<string | number> = [];
  let inArray = false, arr: Array<string | number> = [];
  for (const m of c.matchAll(tok)) {
    const t = m[0];
    if (m[1]) { font = fonts.get(m[1]); continue; }
    if (t === "[") { inArray = true; arr = []; continue; }
    if (t === "]") { inArray = false; stack.push(JSON.stringify(arr)); continue; }
    if (t.startsWith("(") || t.startsWith("<")) {
      const bytes = t.startsWith("(") ? literal(t.slice(1, -1)) : [...Buffer.from(t.slice(1, -1).replace(/\s/g, "").padEnd(Math.ceil(t.slice(1, -1).replace(/\s/g, "").length / 2) * 2, "0"), "hex")];
      (inArray ? arr : stack).push(decode(bytes, font));
      continue;
    }
    if (/^-?\d*\.?\d+$/.test(t)) { (inArray ? arr : stack).push(Number(t)); continue; }
    if (t === "Tj" || t === "'" || t === '"') { if (t !== "Tj") out += "\n"; const v = stack.pop(); if (typeof v === "string") out += v; stack.length = 0; continue; }
    if (t === "TJ") {
      const v = stack.pop();
      try { for (const x of JSON.parse(String(v)) as Array<string | number>) out += typeof x === "string" ? x : x < -200 ? " " : ""; } catch { /* nada */ }
      stack.length = 0;
      continue;
    }
    if (t === "Td" || t === "TD" || t === "Tm") {
      const y = Number(stack[stack.length - 1]);
      const moved = t === "Tm" ? lastY !== undefined && Math.abs(y - lastY) > 1 : Math.abs(y) > 1;
      if (t === "Tm") lastY = y;
      if (moved && out && !out.endsWith("\n")) out += "\n";
      // Un movimiento en la misma línea no es un espacio: los espacios vienen como carácter (y en TJ, como hueco grande).
      stack.length = 0;
      continue;
    }
    if (t === "T*") { out += "\n"; continue; }
    if (t === "ET") { if (out && !out.endsWith("\n")) out += "\n"; stack.length = 0; continue; }
  }
  return out;
}

/** El texto de un PDF, página a página. */
export function pdfText(buf: Buffer): { pages: string[] } {
  if (!buf.subarray(0, 1024).toString("latin1").includes("%PDF")) throw new Error("No es un PDF.");
  if (/\/Encrypt\s/.test(buf.toString("latin1"))) throw new Error("El PDF está protegido con contraseña o cifrado; no se puede leer su texto.");
  const objs = pdfObjects(buf);
  const deref = (d: string, key: string): string => { const r = ref(d, key); return r !== undefined ? objs.get(r)?.dict ?? "" : inlineDict(d, key); };
  // Las páginas en orden, siguiendo el árbol desde /Root /Pages.
  const order: number[] = [];
  const root = [...objs.values()].find((o) => /\/Type\s*\/Catalog/.test(o.dict));
  const walk = (n: number | undefined, depth = 0) => {
    const o = n !== undefined ? objs.get(n) : undefined;
    if (!o || depth > 50) return;
    if (/\/Type\s*\/Page\b/.test(o.dict)) { order.push(n!); return; }
    for (const k of (/\/Kids\s*\[([^\]]*)\]/.exec(o.dict)?.[1] ?? "").matchAll(/(\d+)\s+\d+\s+R/g)) walk(Number(k[1]), depth + 1);
  };
  walk(root ? ref(root.dict, "Pages") : undefined);
  if (!order.length) for (const [n, o] of objs) if (/\/Type\s*\/Page\b/.test(o.dict)) order.push(n);
  const fontCache = new Map<number, { map: Map<number, string>; bytes: number }>();
  const pages = order.map((n) => {
    const pg = objs.get(n)!.dict;
    // Los recursos pueden venir del padre.
    let res = deref(pg, "Resources"), parent = ref(pg, "Parent");
    while (!res && parent !== undefined) { const p = objs.get(parent)?.dict ?? ""; res = deref(p, "Resources"); parent = ref(p, "Parent"); }
    const fontDict = deref(res, "Font");
    const fonts = new Map<string, { map: Map<number, string>; bytes: number }>();
    for (const f of fontDict.matchAll(/\/([^\s/<>\[\]()]+)\s+(\d+)\s+\d+\s+R/g)) {
      const fn = Number(f[2]);
      if (!fontCache.has(fn)) {
        const fd = objs.get(fn)?.dict ?? "";
        const tu = ref(fd, "ToUnicode");
        const cm = tu !== undefined ? objs.get(tu)?.stream?.toString("latin1") : undefined;
        fontCache.set(fn, cm ? cmap(cm) : { map: new Map(), bytes: /Identity-H/.test(fd) ? 2 : 1 });
      }
      fonts.set(f[1], fontCache.get(fn)!);
    }
    const contents = /\/Contents\s*\[([^\]]*)\]/.exec(pg)?.[1] ?? (/\/Contents\s+(\d+\s+\d+\s+R)/.exec(pg)?.[1] ?? "");
    const streams = [...contents.matchAll(/(\d+)\s+\d+\s+R/g)].map((m) => objs.get(Number(m[1]))?.stream?.toString("latin1") ?? "");
    return streams.map((c) => contentText(c, fonts)).join("\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  });
  return { pages };
}

/** Dónde está Edge (viene con Windows 10 y 11). */
export function edgePath(): string | undefined {
  const c = [process.env["ProgramFiles(x86)"], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean).map((d) => path.join(d!, "Microsoft", "Edge", "Application", "msedge.exe"));
  return c.find((p) => existsSync(p));
}

/** Imprime un HTML a PDF con Edge sin ventana, en un perfil aparte que se borra al terminar. */
export async function htmlToPdf(html: string, out: string, edge = edgePath()): Promise<void> {
  if (!edge) throw new Error("No encontré Microsoft Edge para crear el PDF.");
  const dir = mkdtempSync(path.join(os.tmpdir(), "excubia-pdf-"));
  const file = path.join(dir, "documento.html");
  writeFileSync(file, html, "utf8");
  try {
    await new Promise<void>((resolve, reject) => {
      execFile(edge, ["--headless=new", "--disable-gpu", "--no-first-run", "--no-pdf-header-footer", `--user-data-dir=${path.join(dir, "perfil")}`, `--print-to-pdf=${out}`, `file:///${file.replace(/\\/g, "/")}`], { timeout: 90_000, windowsHide: true }, (err) => (err && !existsSync(out) ? reject(new Error(`Edge no pudo crear el PDF: ${err.message}`)) : resolve()));
    });
    if (!existsSync(out)) throw new Error("Edge terminó sin crear el PDF.");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
