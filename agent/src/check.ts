// La comprobación final: al terminar, Excubia ejecuta las pruebas del proyecto y muestra el resultado.
import { exec, execSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const LOCKFILES: Array<[string, string]> = [
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["package-lock.json", "npm"],
];

function onPath(cmd: string): boolean {
  const finder = process.platform === "win32" ? "where" : "which";
  return spawnSync(finder, [cmd], { stdio: "ignore" }).status === 0;
}

/** El gestor del lockfile; sin lockfile, el primero instalado (en este PC puede no haber npm). */
export function nodeManager(folder: string, available: (cmd: string) => boolean = onPath): string {
  const fromLock = LOCKFILES.find(([f]) => existsSync(path.join(folder, f)))?.[1];
  if (fromLock) return fromLock;
  return ["npm", "pnpm", "bun", "yarn"].find(available) ?? "npm";
}

export function detectTestCommand(folder: string): string | undefined {
  const pkg = path.join(folder, "package.json");
  if (existsSync(pkg)) {
    try {
      // Sin la marca BOM: PowerShell 5 la pone al escribir UTF-8 y JSON.parse falla con ella.
      const test: unknown = JSON.parse(readFileSync(pkg, "utf8").replace(/^\uFEFF/, ""))?.scripts?.test;
      if (typeof test === "string" && !/no test specified/i.test(test)) return `${nodeManager(folder)} test`;
    } catch {
      // package.json roto: se sigue buscando pruebas por otro lado.
    }
  }
  if (existsSync(path.join(folder, "Cargo.toml"))) return "cargo test";
  if (existsSync(path.join(folder, "pyproject.toml")) || existsSync(path.join(folder, "pytest.ini"))) return "python -m pytest -q";
  if (existsSync(path.join(folder, "pubspec.yaml"))) return "flutter test";
  // Sin package.json pero con pruebas de Node (*.test.js / *.test.mjs): el ejecutor de pruebas de Node.
  try {
    if (readdirSync(folder).some((f) => /\.test\.(c|m)?js$/.test(f))) return "node --test";
  } catch {
    return undefined;
  }
  return undefined;
}

/** `missing`: el programa de las pruebas (node, cargo…) no está instalado; no es que fallen. */
export interface CheckResult { command: string; ok: boolean; output: string; missing?: string }

/**
 * Huella del estado de trabajo de un repo git (cambios sin commit y último commit), para saber si un turno
 * cambió algo. Sin git, nada: entonces cuenta si Alfred usó herramientas que escriben.
 */
export function workSnapshot(folder: string): string | undefined {
  if (!existsSync(path.join(folder, ".git"))) return undefined;
  try {
    const run = (args: string) => execSync(`git ${args}`, { cwd: folder, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 15_000 });
    const status = run("status --porcelain");
    // Editar otra vez un archivo que ya estaba cambiado deja el mismo «status»: la fecha y el tamaño lo delatan.
    const stamps = status.split("\n").filter(Boolean).slice(0, 500).map((l) => {
      try {
        const st = statSync(path.join(folder, l.slice(3).split(" -> ").pop()!.replace(/^"|"$/g, "")));
        return `${st.mtimeMs}:${st.size}`;
      } catch {
        return "-";
      }
    });
    return `${run("rev-parse HEAD").trim()}\n${status}\n${stamps.join(",")}`;
  } catch {
    return undefined;
  }
}

export function runCheck(folder: string, timeoutMs = 10 * 60_000, available: (cmd: string) => boolean = onPath): Promise<CheckResult | undefined> {
  const command = detectTestCommand(folder);
  if (!command) return Promise.resolve(undefined);
  const program = command.split(" ")[0];
  if (!available(program)) return Promise.resolve({ command, ok: false, output: "", missing: program });
  return new Promise((resolve) => {
    exec(command, { cwd: folder, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      const output = `${stdout}${stderr}`.slice(-4000);
      resolve({ command, ok: !err, output });
    });
  });
}
