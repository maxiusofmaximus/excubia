// Escritorio, Documentos y Descargas de la persona, para que Alfred no tenga que buscarlos con un comando (eso
// sacaba una tarjeta rara en la prueba de usuario nuevo). En Windows se leen del registro: pueden estar en OneDrive.
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

export type Folders = { escritorio: string; documentos: string; descargas: string };

/** El valor de «User Shell Folders» ya con las %VARIABLES% resueltas. */
export function shellFolder(regOutput: string, env: Record<string, string | undefined>): string | undefined {
  const m = /REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/m.exec(regOutput);
  return m?.[1].replace(/%([^%]+)%/g, (all, v: string) => env[v] ?? env[v.toUpperCase()] ?? all);
}

let cache: Folders | undefined;

export function personalFolders(): Folders {
  if (cache) return cache;
  const home = os.homedir();
  const read = (name: string) => {
    if (process.platform !== "win32") return undefined;
    try {
      const out = execFileSync("reg", ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders", "/v", name], { encoding: "utf8", windowsHide: true, timeout: 5000 });
      return shellFolder(out, process.env);
    } catch {
      return undefined;
    }
  };
  cache = {
    escritorio: read("Desktop") ?? path.join(home, "Desktop"),
    documentos: read("Personal") ?? path.join(home, "Documents"),
    descargas: read("{374DE290-123F-4565-9164-39C4925E467B}") ?? path.join(home, "Downloads"),
  };
  return cache;
}

export type Region = { pais?: string; formato?: string };

/** País (en español) y formato regional a partir de lo que guarda Windows: «Geo\Name» (CO) y «LocaleName» (es-CO). */
export function regionFrom(geo: string | undefined, localeName: string | undefined): Region | undefined {
  let pais: string | undefined;
  if (geo && /^[A-Z]{2}$/.test(geo)) {
    try {
      pais = new Intl.DisplayNames(["es"], { type: "region" }).of(geo);
    } catch {
      pais = undefined;
    }
  }
  const formato = localeName && /^[a-z]{2,3}(-[A-Za-z0-9]+)*$/.test(localeName) ? localeName : undefined;
  return pais || formato ? { pais, formato } : undefined;
}

let regionCache: Region | undefined | null = null;

/** La región de Windows de la persona, para que Alfred no hable con expresiones de España a quien no es de allí. */
export function windowsRegion(): Region | undefined {
  if (regionCache !== null) return regionCache;
  const read = (key: string, name: string) => {
    if (process.platform !== "win32") return undefined;
    try {
      const out = execFileSync("reg", ["query", key, "/v", name], { encoding: "utf8", windowsHide: true, timeout: 5000 });
      return /REG_SZ\s+(.+?)\s*$/m.exec(out)?.[1];
    } catch {
      return undefined;
    }
  };
  regionCache = regionFrom(read("HKCU\\Control Panel\\International\\Geo", "Name"), read("HKCU\\Control Panel\\International", "LocaleName"));
  return regionCache;
}
