// Trabajos largos que van dejando archivos (un render, una conversión): Alfred dice qué mirar una vez y Excubia
// cuenta los archivos de verdad, también cuando el turno ya acabó. Nada de porcentajes inventados.
import fs from "node:fs";
import path from "node:path";

export type Progress = { titulo: string; carpeta: string; extension: string; total: number; resultado?: string; desde: number };

export const PROGRESS_TOOLS = [{
  name: "progreso_mostrar",
  description: "Enseña a la persona una barra de avance real de un trabajo largo (más de un minuto) que va dejando archivos numerados en una carpeta: los fotogramas de un render, imágenes o audios que se convierten. Excubia cuenta los archivos sola, calcula cuánto falta, enseña el último fotograma y pone el botón de ver el resultado, aunque tu turno termine. Úsala una vez por trabajo, justo después de lanzarlo. No sirve si el trabajo no deja archivos en una carpeta.",
  inputSchema: {
    type: "object",
    properties: {
      titulo: { type: "string", description: "Qué se está haciendo, corto (por ejemplo «Render del video de Año Nuevo»)" },
      carpeta: { type: "string", description: "Ruta completa de la carpeta donde van apareciendo los archivos. Que sea solo de este trabajo" },
      extension: { type: "string", description: "Extensión de los archivos que se cuentan, sin punto (por ejemplo «png»)" },
      total: { type: "integer", minimum: 1, description: "Cuántos archivos habrá al terminar" },
      resultado: { type: "string", description: "Ruta completa del archivo final (por ejemplo el .mp4), si después se unen. Sin esto, acaba al llegar al total" },
    },
    required: ["titulo", "carpeta", "extension", "total"],
  },
}];

let sink: ((conversationId: string, p: Progress) => void) | undefined;
/** Adónde va el avance: main lo lleva a la conversación que corre. */
export function onProgress(f: typeof sink): void {
  sink = f;
}

export async function callProgress(_name: string, args: Record<string, unknown>, ctx: { conversationId?: string } = {}): Promise<string> {
  const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  const carpeta = text(args.carpeta, 1000);
  const extension = text(args.extension, 12).replace(/^\*?\./, "").toLowerCase();
  const total = Math.floor(Number(args.total));
  const resultado = text(args.resultado, 1000);
  if (!path.isAbsolute(carpeta)) throw new Error("«carpeta» tiene que ser una ruta completa.");
  if (resultado && !path.isAbsolute(resultado)) throw new Error("«resultado» tiene que ser una ruta completa.");
  if (!/^[a-z0-9]+$/.test(extension)) throw new Error("«extension» va sin punto, por ejemplo png.");
  if (!(total >= 1)) throw new Error("«total» tiene que ser un número mayor que cero.");
  const now = fs.existsSync(carpeta) ? fs.readdirSync(carpeta).filter((f) => f.toLowerCase().endsWith(`.${extension}`)).length : 0;
  if (now >= total) throw new Error(`Esa carpeta ya tiene ${now} archivos .${extension}: si son de un intento anterior, trabaja en una carpeta nueva para que la barra diga la verdad.`);
  sink?.(ctx.conversationId ?? "principal", { titulo: text(args.titulo, 120) || "Trabajo en marcha", carpeta, extension, total, ...(resultado ? { resultado } : {}), desde: Date.now() });
  return `Barra puesta: ahora hay ${now} de ${total}. Se actualiza sola; no vuelvas a ponerla para este trabajo.`;
}
