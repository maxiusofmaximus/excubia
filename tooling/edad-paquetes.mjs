// Contra paquetes infectados: falla si mobile/pubspec.lock trae algo nuevo publicado hace menos de 7 días.
// pnpm y Cargo ya lo aplican solos (pnpm-workspace.yaml, .cargo/config.toml). Uso, tras «flutter pub upgrade»:
//   node tooling/edad-paquetes.mjs
import { execFileSync } from "node:child_process";
import fs from "node:fs";

const DAYS = 7;
const root = new URL("..", import.meta.url);
const read = (text) => new Map([...text.replace(/\r/g, "").matchAll(/\n  (\w+):\n    dependency: [^\n]*\n[\s\S]*?source: (\w+)\n    version: "([^"]+)"/g)].filter((m) => m[2] === "hosted").map((m) => [m[1], m[3]]));
const before = read(execFileSync("git", ["show", "HEAD:mobile/pubspec.lock"], { cwd: root, encoding: "utf8" }));
const now = read(fs.readFileSync(new URL("mobile/pubspec.lock", root), "utf8"));
if (!now.size) throw new Error("No se pudo leer mobile/pubspec.lock");
const changed = [...now].filter(([n, v]) => before.get(n) !== v);
let young = 0;
for (const [name, version] of changed) {
  const r = await fetch(`https://pub.dev/api/packages/${name}/versions/${version}`);
  if (!r.ok) throw new Error(`${name} ${version}: pub.dev respondió ${r.status}`);
  const age = (Date.now() - Date.parse((await r.json()).published)) / 864e5;
  if (!(age >= DAYS)) { young++; console.log(`DEMASIADO NUEVO: ${name} ${version} (${age.toFixed(1)} días)`); }
}
console.log(`${changed.length} paquetes cambiados, ${young} con menos de ${DAYS} días.`);
process.exit(young ? 1 : 0);
