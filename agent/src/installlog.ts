// Lo que Alfred instaló en el PC (con la tarjeta permitida): para revisarlo y quitarlo después.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Install } from "./policy.ts";

export type Installed = Install & { fecha: string; conversacion: string; carpeta: string; comando: string; quitar?: string };

const file = () => path.join(process.env.EXCUBIA_DATA_DIR ?? path.join(os.homedir(), ".excubia"), "instalaciones.json");

/** Cómo se quita, si el gestor lo dice claro (una instalación fuera del proyecto, en la carpeta temporal, se borra con ella). */
export function uninstallCommand(i: Install): string | undefined {
  const p = i.paquetes.map((x) => x.replace(/(?<=.)@[^/]*$/, "").replace(/==.*$/, "")).join(" ");
  if (!p) return undefined;
  if (i.donde === "sistema" && ["npm", "pnpm", "bun"].includes(i.gestor)) return `${i.gestor} uninstall -g ${p}`;
  if (i.gestor === "yarn" && i.donde === "sistema") return `yarn global remove ${p}`;
  if (i.gestor === "pip") return `python -m pip uninstall ${p}`;
  if (["winget", "choco", "scoop", "pipx", "cargo", "gem"].includes(i.gestor)) return `${i.gestor} uninstall ${p}`;
  if (i.gestor === "uv tool") return `uv tool uninstall ${p}`;
  if (i.gestor === "dotnet tool") return `dotnet tool uninstall -g ${p}`;
  if (i.gestor === "PowerShell") return `Uninstall-Module ${p}`;
  return undefined;
}

export function readInstalls(): Installed[] {
  try {
    return existsSync(file()) ? (JSON.parse(readFileSync(file(), "utf8")) as Installed[]) : [];
  } catch {
    return [];
  }
}

export function recordInstalls(list: Install[], ctx: { conversacion: string; carpeta: string; comando: string }, now = new Date()): void {
  if (!list.length) return;
  const all = readInstalls();
  // Un reintento de lo mismo (falló la primera vez) no se apunta dos veces.
  const same = (x: Install, y: Install) => x.gestor === y.gestor && x.donde === y.donde && x.paquetes.join(" ") === y.paquetes.join(" ");
  for (const i of list.filter((n) => !all.some((x) => same(x, n)))) all.push({ ...i, fecha: now.toISOString(), ...ctx, comando: ctx.comando.slice(0, 2000), quitar: uninstallCommand(i) });
  mkdirSync(path.dirname(file()), { recursive: true });
  writeFileSync(file(), JSON.stringify(all.slice(-500), null, 2));
}
