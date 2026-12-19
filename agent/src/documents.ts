// Documentos de la vida diaria (Word y Excel): leer uno y crear otro a partir de él. Va como servidor MCP local para que
// todos los motores lo tengan. Crear o reemplazar un archivo pasa siempre por la tarjeta de Excubia.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { docxReplace, docxText } from "./docx.ts";
import { xlsxCreate, xlsxText } from "./xlsx.ts";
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
    default:
      throw new Error(`No existe la herramienta ${name}.`);
  }
}
