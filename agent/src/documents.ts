// Documentos de la vida diaria (Word, Excel y PDF): leer uno y crear otro a partir de él. Va como servidor MCP local para que
// todos los motores lo tengan. Crear o reemplazar un archivo pasa siempre por la tarjeta de Excubia.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { docxReplace, docxText } from "./docx.ts";
import { wordNew } from "./wordnew.ts";
import { xlsxNew, type Sheet } from "./xlsxnew.ts";
import { xlsxCreate, xlsxText } from "./xlsx.ts";
import { htmlToPdf, pdfText } from "./pdf.ts";
import { docxHtml, xlsxHtml } from "./render.ts";
import { privatePlace } from "./policy.ts";

/** Donde Excubia deja lo que crea o descarga para la persona: Documentos\Excubia. */
export function excubiaDocs(...parts: string[]): string {
  return path.join(process.env.EXCUBIA_DOCS ?? path.join(os.homedir(), "Documents", "Excubia"), ...parts);
}

type Tool = { name: string; description: string; inputSchema: { type: "object"; properties: Record<string, unknown>; required?: string[] } };

export const DOCUMENT_TOOLS: Tool[] = [
  { name: "word_leer", description: "Lee el texto de un documento Word (.docx): un párrafo por línea y las filas de las tablas con « | » entre celdas.", inputSchema: { type: "object", properties: { ruta: { type: "string", description: "Ruta completa del .docx." } }, required: ["ruta"] } },
  {
    name: "word_crear",
    description: "Crea un documento Word nuevo a partir de otro (por ejemplo la bitácora anterior), cambiando textos y conservando el formato. Lee antes el original con word_leer y usa textos exactos. Sin carpeta en «destino», va a Documentos\\Excubia.",
    inputSchema: {
      type: "object",
      properties: {
        plantilla: { type: "string", description: "Ruta del .docx de partida (no se cambia)." },
        destino: { type: "string", description: "Ruta o nombre del .docx nuevo." },
        cambios: { type: "array", items: { type: "object", properties: { buscar: { type: "string" }, poner: { type: "string" } }, required: ["buscar", "poner"] }, description: "Cada texto exacto a buscar y lo que se pone en su lugar." },
        reemplazar: { type: "boolean", description: "Solo si la persona pidió sobrescribir un archivo que ya existe." },
      },
      required: ["plantilla", "destino", "cambios"],
    },
  },
  {
    name: "word_nuevo",
    description:
      "Crea un documento Word nuevo desde cero (sin plantilla), por ejemplo una lista, una carta o un informe. «contenido» lleva marcas sencillas: «# Título», «## Subtítulo», «### Apartado», «- viñeta», «1. numerada», filas de tabla «| a | b |» (la primera es la cabecera) y **negrita**. Sin carpeta en «destino», va a Documentos\\Excubia; para el Escritorio u otra carpeta de la persona, usa la ruta completa que te da Excubia.",
    inputSchema: {
      type: "object",
      properties: {
        destino: { type: "string", description: "Ruta o nombre del .docx nuevo." },
        contenido: { type: "string", description: "El texto del documento con las marcas." },
        reemplazar: { type: "boolean", description: "Solo si la persona pidió sobrescribir un archivo que ya existe." },
      },
      required: ["destino", "contenido"],
    },
  },
  {
    name: "excel_nuevo",
    description:
      "Crea un libro de Excel nuevo desde cero (sin plantilla), por ejemplo una lista de gastos o un inventario. Cada hoja lleva sus filas; la primera fila es la cabecera. Los números van como números y un texto que empieza por «=» es una fórmula (=SUM(C2:C4)). Sin carpeta en «destino», va a Documentos\\Excubia; para el Escritorio u otra carpeta de la persona, usa la ruta completa que te da Excubia.",
    inputSchema: {
      type: "object",
      properties: {
        destino: { type: "string", description: "Ruta o nombre del .xlsx nuevo." },
        hojas: {
          type: "array",
          description: "Las hojas del libro, en orden.",
          items: {
            type: "object",
            properties: {
              nombre: { type: "string", description: "Nombre de la hoja (por defecto Hoja1, Hoja2…)." },
              filas: { type: "array", items: { type: "array", items: { type: ["string", "number", "boolean", "null"] } }, description: "Las filas; la primera es la cabecera." },
            },
            required: ["filas"],
          },
        },
        reemplazar: { type: "boolean", description: "Solo si la persona pidió sobrescribir un archivo que ya existe." },
      },
      required: ["destino", "hojas"],
    },
  },
  { name: "excel_leer", description: "Lee un libro de Excel (.xlsx): por hoja, cada celda con algo como «B7: valor», y qué celdas están combinadas.", inputSchema: { type: "object", properties: { ruta: { type: "string", description: "Ruta completa del .xlsx." } }, required: ["ruta"] } },
  {
    name: "excel_crear",
    description: "Crea un libro de Excel nuevo a partir de otro (por ejemplo un formato o la bitácora anterior): cambia textos y escribe en celdas concretas, conservando estilos, celdas combinadas e imágenes. Lee antes el original con excel_leer. Sin carpeta en «destino», va a Documentos\\Excubia.",
    inputSchema: {
      type: "object",
      properties: {
        plantilla: { type: "string", description: "Ruta del .xlsx de partida (no se cambia)." },
        destino: { type: "string", description: "Ruta o nombre del .xlsx nuevo." },
        cambios: { type: "array", items: { type: "object", properties: { buscar: { type: "string" }, poner: { type: "string" } }, required: ["buscar", "poner"] }, description: "Textos exactos a cambiar dentro de las celdas." },
        celdas: { type: "array", items: { type: "object", properties: { hoja: { type: "string", description: "Nombre de la hoja (por defecto la primera)." }, celda: { type: "string", description: "Por ejemplo B7; en una combinada, la primera." }, valor: { type: ["string", "number"] } }, required: ["celda", "valor"] }, description: "Celdas a escribir con su valor." },
        reemplazar: { type: "boolean", description: "Solo si la persona pidió sobrescribir un archivo que ya existe." },
      },
      required: ["plantilla", "destino"],
    },
  },
  { name: "pdf_leer", description: "Lee el texto de un PDF, página a página. Un PDF escaneado (una hoja firmada a mano, una foto) no tiene texto: entonces, si puedes ver archivos (Read), míralo como imagen.", inputSchema: { type: "object", properties: { ruta: { type: "string", description: "Ruta completa del .pdf." } }, required: ["ruta"] } },
  { name: "pdf_crear", description: "Crea un PDF a partir de un Word (.docx) o un Excel (.xlsx), por ejemplo para enviar la bitácora en PDF. Sin «destino», va a Documentos\\Excubia con el mismo nombre.", inputSchema: { type: "object", properties: { origen: { type: "string", description: "Ruta del .docx o .xlsx." }, destino: { type: "string", description: "Ruta o nombre del .pdf." }, reemplazar: { type: "boolean", description: "Solo si la persona pidió sobrescribir un archivo que ya existe." } }, required: ["origen"] } },
];

function officePath(p: unknown, ext: "docx" | "xlsx"): string {
  const s = String(p ?? "").trim();
  if (!s) throw new Error("Falta la ruta del documento.");
  const abs = path.resolve(s);
  if (privatePlace(abs)) throw new Error("Esa ruta tiene datos privados de otra aplicación; no se abre.");
  if (!abs.toLowerCase().endsWith(`.${ext}`)) throw new Error(ext === "docx" ? "Solo documentos Word .docx (un .doc antiguo hay que guardarlo antes como .docx)." : "Solo libros de Excel .xlsx (un .xls antiguo hay que guardarlo antes como .xlsx).");
  return abs;
}

function docxPath(p: unknown): string {
  return officePath(p, "docx");
}

export async function callDocumentTool(name: string, a: Record<string, unknown>): Promise<string> {
  switch (name) {
    case "word_leer": {
      const p = docxPath(a.ruta);
      if (!existsSync(p)) throw new Error(`No existe ${p}.`);
      return docxText(readFileSync(p));
    }
    case "word_crear": {
      const from = docxPath(a.plantilla);
      if (!existsSync(from)) throw new Error(`No existe ${from}.`);
      const raw = String(a.destino ?? "").trim();
      const to = docxPath(path.isAbsolute(raw) ? raw : excubiaDocs(raw));
      if (existsSync(to) && a.reemplazar !== true) throw new Error(`Ya existe ${to}. Elige otro nombre, o pide a la persona si quiere sobrescribirlo.`);
      const changes = (Array.isArray(a.cambios) ? a.cambios : []).map((c: any) => ({ buscar: String(c?.buscar ?? ""), poner: String(c?.poner ?? "") })).filter((c) => c.buscar);
      const { doc, counts } = docxReplace(readFileSync(from), changes);
      mkdirSync(path.dirname(to), { recursive: true });
      writeFileSync(to, doc);
      const missing = changes.filter((_, i) => !counts[i]).map((c) => `«${c.buscar}»`);
      return `Creado ${to} (${counts.reduce((x, y) => x + y, 0)} cambios).${missing.length ? ` No se encontró: ${missing.join(", ")}. Revisa el texto exacto con word_leer.` : ""}`;
    }
    case "word_nuevo": {
      const raw = String(a.destino ?? "").trim();
      const to = docxPath(path.isAbsolute(raw) ? raw : excubiaDocs(raw));
      if (existsSync(to) && a.reemplazar !== true) throw new Error(`Ya existe ${to}. Elige otro nombre, o pide a la persona si quiere sobrescribirlo.`);
      const content = String(a.contenido ?? "");
      if (!content.trim()) throw new Error("Falta el contenido del documento.");
      mkdirSync(path.dirname(to), { recursive: true });
      writeFileSync(to, wordNew(content));
      return `Creado ${to}.`;
    }
    case "excel_nuevo": {
      const raw = String(a.destino ?? "").trim();
      const to = officePath(path.isAbsolute(raw) ? raw : excubiaDocs(raw), "xlsx");
      if (existsSync(to) && a.reemplazar !== true) throw new Error(`Ya existe ${to}. Elige otro nombre, o pide a la persona si quiere sobrescribirlo.`);
      const hojas = (Array.isArray(a.hojas) ? a.hojas : []).map((h: any) => ({ nombre: h?.nombre ? String(h.nombre) : undefined, filas: Array.isArray(h?.filas) ? h.filas.filter(Array.isArray) : [] })) as Sheet[];
      const book = xlsxNew(hojas);
      mkdirSync(path.dirname(to), { recursive: true });
      writeFileSync(to, book);
      return `Creado ${to} (${hojas.length} ${hojas.length === 1 ? "hoja" : "hojas"}, ${hojas.reduce((n, h) => n + h.filas.length, 0)} filas).`;
    }
    case "excel_leer": {
      const p = officePath(a.ruta, "xlsx");
      if (!existsSync(p)) throw new Error(`No existe ${p}.`);
      return xlsxText(readFileSync(p));
    }
    case "excel_crear": {
      const from = officePath(a.plantilla, "xlsx");
      if (!existsSync(from)) throw new Error(`No existe ${from}.`);
      const raw = String(a.destino ?? "").trim();
      const to = officePath(path.isAbsolute(raw) ? raw : excubiaDocs(raw), "xlsx");
      if (existsSync(to) && a.reemplazar !== true) throw new Error(`Ya existe ${to}. Elige otro nombre, o pide a la persona si quiere sobrescribirlo.`);
      const changes = (Array.isArray(a.cambios) ? a.cambios : []).map((c: any) => ({ buscar: String(c?.buscar ?? ""), poner: String(c?.poner ?? "") })).filter((c) => c.buscar);
      const cells = (Array.isArray(a.celdas) ? a.celdas : []).map((c: any) => ({ hoja: c?.hoja ? String(c.hoja) : undefined, celda: String(c?.celda ?? ""), valor: typeof c?.valor === "number" ? c.valor : String(c?.valor ?? "") }));
      const { doc, counts, missingSheets } = xlsxCreate(readFileSync(from), changes, cells);
      mkdirSync(path.dirname(to), { recursive: true });
      writeFileSync(to, doc);
      const missing = changes.filter((_, i) => !counts[i]).map((c) => `«${c.buscar}»`);
      return `Creado ${to} (${counts.reduce((x, y) => x + y, 0)} textos cambiados, ${cells.length - missingSheets.length} celdas escritas).${missing.length ? ` No se encontró: ${missing.join(", ")}.` : ""}${missingSheets.length ? ` No existe la hoja: ${missingSheets.join(", ")}.` : ""}`;
    }
    case "pdf_leer": {
      const p = path.resolve(String(a.ruta ?? "").trim());
      if (privatePlace(p)) throw new Error("Esa ruta tiene datos privados de otra aplicación; no se abre.");
      if (!/\.pdf$/i.test(p)) throw new Error("Solo archivos .pdf.");
      if (!existsSync(p)) throw new Error(`No existe ${p}.`);
      const { pages } = pdfText(readFileSync(p));
      const chars = pages.join("").replace(/\s/g, "").length;
      if (chars < 20 * Math.max(1, pages.length)) return `El PDF tiene ${pages.length} página(s) y casi no tiene texto: parece escaneado (una hoja firmada, una foto). Si puedes ver archivos, ábrelo con Read para verlo como imagen.${chars ? `\n\nLo poco que tiene:\n${pages.join("\n")}` : ""}`;
      const text = pages.map((t, i) => `== Página ${i + 1}\n${t}`).join("\n\n");
      return text.length > 60_000 ? `${text.slice(0, 60_000)}…` : text;
    }
    case "pdf_crear": {
      const src = path.resolve(String(a.origen ?? "").trim());
      if (privatePlace(src)) throw new Error("Esa ruta tiene datos privados de otra aplicación; no se abre.");
      const kind = /\.docx$/i.test(src) ? "docx" : /\.xlsx$/i.test(src) ? "xlsx" : undefined;
      if (!kind) {
        const old = /\.(doc|xls)$/i.test(src) ? " Es un formato antiguo de Office: hay que abrirlo y guardarlo antes como .docx o .xlsx." : "";
        throw new Error(`El origen tiene que ser un Word (.docx) o un Excel (.xlsx).${old}`);
      }
      if (!existsSync(src)) throw new Error(`No existe ${src}.`);
      const raw = String(a.destino ?? "").trim() || path.basename(src).replace(/\.(docx|xlsx)$/i, ".pdf");
      const to = path.resolve(path.isAbsolute(raw) ? raw : excubiaDocs(raw.endsWith(".pdf") ? raw : `${raw}.pdf`));
      if (privatePlace(to)) throw new Error("No se guarda en una carpeta con datos privados de otra aplicación.");
      if (existsSync(to) && a.reemplazar !== true) throw new Error(`Ya existe ${to}. Elige otro nombre, o pide a la persona si quiere sobrescribirlo.`);
      mkdirSync(path.dirname(to), { recursive: true });
      const buf = readFileSync(src);
      await htmlToPdf(kind === "docx" ? docxHtml(buf) : xlsxHtml(buf), to);
      return `Creado ${to}. Es una versión impresa hecha por Excubia (sin Office): revisa que se vea como esperas antes de enviarla.`;
    }
    default:
      throw new Error(`No existe la herramienta ${name}.`);
  }
}
