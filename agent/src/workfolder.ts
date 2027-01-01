// Dónde deja Alfred lo que crea en una conversación sin carpeta: Documentos\Excubia\<nombre de la conversación>.
// Se apunta por conversación, para que el sitio no cambie aunque cambie el título.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { excubiaDocs } from "./documents.ts";

const file = () => path.join(process.env.EXCUBIA_DATA_DIR ?? path.join(os.homedir(), ".excubia"), "trabajos.json");

/** Un nombre de carpeta válido en Windows y corto, sin partir la última palabra. */
export function folderName(title: string | undefined): string {
  const clean = (title ?? "").replace(/[\u0000-\u001f<>:"/\\|?*#%$`'…«»¿¡!]/g, " ").replace(/\s+/g, " ").trim();
  const short = clean.length <= 40 ? clean : clean.slice(0, 41).replace(/\s+\S*$/, "").slice(0, 40);
  // Cortado a media frase, que no acabe en «con», «desde el»…
  const whole = short === clean ? short : short.replace(/(\s+(a|al|con|de|del|desde|el|en|la|las|lo|los|o|para|por|que|su|sus|un|una|y))+$/i, "");
  const name = whole.replace(/[. ]+$/, "");
  return !name || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(name) ? "Conversación" : name;
}

/** La carpeta de esta conversación. Solo la decide y la apunta: se crea al guardar algo. */
export function workFolder(conversationId: string, title: string | undefined): string {
  let known: Record<string, string> = {};
  try {
    known = JSON.parse(readFileSync(file(), "utf8")) as Record<string, string>;
  } catch {
    // La primera vez no hay archivo.
  }
  if (typeof known[conversationId] === "string") return known[conversationId];
  const base = excubiaDocs(folderName(title));
  const used = new Set(Object.values(known).map((p) => p.toLowerCase()));
  let dir = base;
  for (let n = 2; used.has(dir.toLowerCase()) || existsSync(dir); n++) dir = `${base} ${n}`;
  known[conversationId] = dir;
  mkdirSync(path.dirname(file()), { recursive: true });
  writeFileSync(file(), JSON.stringify(known, null, 1));
  return dir;
}
