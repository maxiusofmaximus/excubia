// Documentos de la vida diaria (Word): leer uno y crear otro a partir de él. Va como servidor MCP local para que
// todos los motores lo tengan. Crear o reemplazar un archivo pasa siempre por la tarjeta de Excubia.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { docxReplace, docxText } from "./docx.ts";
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
];

function docxPath(p: unknown): string {
  const s = String(p ?? "").trim();
  if (!s) throw new Error("Falta la ruta del documento.");
  const abs = path.resolve(s);
  if (privatePlace(abs)) throw new Error("Esa ruta tiene datos privados de otra aplicación; no se abre.");
  if (!/\.docx$/i.test(abs)) throw new Error("Solo documentos Word .docx (un .doc antiguo hay que guardarlo antes como .docx).");
  return abs;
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
    default:
      throw new Error(`No existe la herramienta ${name}.`);
  }
}
