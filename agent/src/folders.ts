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
