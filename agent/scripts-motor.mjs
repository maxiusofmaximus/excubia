// Escribe app/src-tauri/resources/motor.json: de dónde descargar el motor y su hash (del lockfile).
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const sdkDir = require.resolve("@anthropic-ai/claude-agent-sdk").replace(/[\\/][^\\/]+$/, "");
const pkg = JSON.parse(readFileSync(require.resolve("@anthropic-ai/claude-agent-sdk-win32-x64/package.json", { paths: [sdkDir] }), "utf8"));
const lock = readFileSync(new URL("./pnpm-lock.yaml", import.meta.url), "utf8");
const m = new RegExp(`'@anthropic-ai/claude-agent-sdk-win32-x64@${pkg.version.replace(/\./g, "\\.")}':\\s+resolution: \\{integrity: (sha512-[^}]+)\\}`).exec(lock);
if (!m) throw new Error("No encuentro el hash del motor en pnpm-lock.yaml");
const spec = {
  version: pkg.version,
  url: `https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-win32-x64/-/claude-agent-sdk-win32-x64-${pkg.version}.tgz`,
  integrity: m[1],
};
mkdirSync(new URL("../app/src-tauri/resources/", import.meta.url), { recursive: true });
writeFileSync(new URL("../app/src-tauri/resources/motor.json", import.meta.url), JSON.stringify(spec, null, 2) + "\n");
console.log("motor.json:", spec.version);
