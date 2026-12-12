// La comprobación final: al terminar, Excubia ejecuta las pruebas del proyecto y muestra el resultado.
import { exec, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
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
      const test: unknown = JSON.parse(readFileSync(pkg, "utf8"))?.scripts?.test;
      if (typeof test === "string" && !/no test specified/i.test(test)) return `${nodeManager(folder)} test`;
    } catch {
      return undefined;
    }
  }
  if (existsSync(path.join(folder, "Cargo.toml"))) return "cargo test";
  if (existsSync(path.join(folder, "pyproject.toml")) || existsSync(path.join(folder, "pytest.ini"))) return "python -m pytest -q";
  if (existsSync(path.join(folder, "pubspec.yaml"))) return "flutter test";
  return undefined;
}

export interface CheckResult { command: string; ok: boolean; output: string }

export function runCheck(folder: string, timeoutMs = 10 * 60_000): Promise<CheckResult | undefined> {
  const command = detectTestCommand(folder);
  if (!command) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    exec(command, { cwd: folder, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      const output = `${stdout}${stderr}`.slice(-4000);
      resolve({ command, ok: !err, output });
    });
  });
}
