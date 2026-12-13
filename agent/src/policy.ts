// Qué puede hacer el agente sin preguntar. El límite es la carpeta concedida:
// dentro trabaja libre; lo que sale fuera, borra en masa o es irreversible pide tarjeta.
import path from "node:path";

/** `rule`: clave para «permitir siempre en este proyecto»; sin ella, la tarjeta no ofrece esa opción. */
export type Decision = { kind: "allow" } | { kind: "ask"; reason: string; rule?: string };

const READ_TOOLS = new Set(["Read", "Glob", "Grep", "LS"]);
const WRITE_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
const FREE_TOOLS = new Set([
  "TodoWrite",
  "Skill",
  "Task",
  "Agent",
  "WebFetch",
  "WebSearch",
  "mcp__excubia__problema_avisar",
]);

const RISKY_COMMANDS: Array<[string, RegExp, string]> = [
  ["push", /\bgit\s+push\b|\s--push\b/i, "sube cambios a un repositorio remoto"],
  ["github", /\bgh\s+(repo\s+(create|delete|edit|rename|archive|fork)|pr\s+(create|merge|close)|release\s+(create|delete|upload)|issue\s+(create|close|delete)|gist\s+create)\b|\bgh\s+api\b.*\s-X\s*(POST|PUT|PATCH|DELETE)\b/i, "crea o cambia algo en GitHub"],
  ["force", /--force\b|\s-f\s*$/i, "fuerza una operación"],
  ["borrado", /\brm\s+-[a-z]*r[a-z]*f|\brm\s+-[a-z]*f[a-z]*r/i, "borra en masa"],
  ["borrado", /\bRemove-Item\b[^|]*-Recurse/i, "borra en masa"],
  ["publicar", /\b(npm|pnpm|yarn|cargo|dotnet)\s+publish\b/i, "publica un paquete"],
  ["instalar", /\b(winget|choco|scoop)\s+install\b|\bnpm\s+(i|install)\s+-g\b/i, "instala programas en el sistema"],
  ["descarga", /\b(curl|wget|iwr|Invoke-WebRequest)\b[^|]*\|\s*(sh|bash|iex|pwsh|powershell)\b/i, "ejecuta código descargado"],
  ["sistema", /\bnet\s+user\b|\breg\s+(add|delete)\b|\bsetx\b/i, "cambia la configuración del sistema"],
  ["sistema", /\b(shutdown|format|diskpart)\b/i, "acción del sistema irreversible"],
  ["programa", /\bStart-Process\b|\bcmd(\.exe)?\s+\/c\s+start\b|\b(vmconnect|mmc|regedit|control|explorer|taskmgr|services\.msc|gpedit\.msc)(\.exe)?\b/i, "abre un programa en el PC"],
];

function isInside(folder: string, target: string): boolean {
  const base = path.resolve(folder);
  const full = path.resolve(base, target);
  const rel = path.relative(base, full);
  // path.relative ya compara sin mayúsculas en Windows.
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/** Git Bash escribe /d/x por D:\x. */
function nativePath(p: string): string {
  const m = /^\/([a-zA-Z])(\/.*)?$/.exec(p);
  return m ? `${m[1].toUpperCase()}:${m[2] ?? "\\"}` : p;
}

const PATH_TOKEN = /(?:^|[\s"'=(<>])((?:[A-Za-z]:[\\/]|\/[a-zA-Z]\/|\.\.(?:[\\/]|$))[^\s"';|&)<>]*)/g;

/**
 * Primera ruta fuera de la carpeta que toca un comando, siguiendo los `cd`. Es una comprobación de
 * texto (no un aislamiento real): pilla los casos normales, como `cd /otra && gh repo create --clone`.
 */
export function outsidePath(command: string, folder: string): string | undefined {
  let cwd = path.resolve(folder);
  for (const part of command.split(/&&|\|\||;|\n|\|/)) {
    const cd = /^\s*cd\s+("?)([^"]+?)\1\s*$/.exec(part);
    if (cd) {
      cwd = path.resolve(cwd, nativePath(cd[2]));
      if (!isInside(folder, cwd)) return cd[2];
      continue;
    }
    for (const m of part.matchAll(PATH_TOKEN)) {
      const token = m[1];
      if (token === "/dev/null") continue;
      if (!isInside(folder, path.resolve(cwd, nativePath(token)))) return token;
    }
  }
  return undefined;
}

function targetPath(input: Record<string, unknown>): string | undefined {
  const p = input.file_path ?? input.notebook_path ?? input.path;
  return typeof p === "string" && p.length > 0 ? p : undefined;
}

export function decide(toolName: string, input: Record<string, unknown>, folder: string): Decision {
  if (FREE_TOOLS.has(toolName)) return { kind: "allow" };

  if (READ_TOOLS.has(toolName) || WRITE_TOOLS.has(toolName)) {
    const p = targetPath(input);
    if (p === undefined || isInside(folder, p)) return { kind: "allow" };
    return { kind: "ask", reason: `Archivo fuera de la carpeta concedida: ${p}` };
  }

  if (toolName === "Bash" || toolName === "PowerShell") {
    const command = String(input.command ?? "");
    const outside = outsidePath(command, folder);
    if (outside !== undefined) return { kind: "ask", reason: `El comando trabaja fuera de la carpeta concedida: ${outside}` };
    for (const [id, pattern, reason] of RISKY_COMMANDS) {
      if (pattern.test(command)) return { kind: "ask", reason: `El comando ${reason}.`, rule: `Bash:${id}` };
    }
    return { kind: "allow" };
  }

  return { kind: "ask", reason: `Herramienta sin regla: ${toolName}`, rule: `tool:${toolName}` };
}
