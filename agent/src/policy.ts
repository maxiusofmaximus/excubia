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
];

function isInside(folder: string, target: string): boolean {
  const base = path.resolve(folder);
  const full = path.resolve(base, target);
  const rel = path.relative(base, full);
  // path.relative ya compara sin mayúsculas en Windows.
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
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
    for (const [id, pattern, reason] of RISKY_COMMANDS) {
      if (pattern.test(command)) return { kind: "ask", reason: `El comando ${reason}.`, rule: `Bash:${id}` };
    }
    return { kind: "allow" };
  }

  return { kind: "ask", reason: `Herramienta sin regla: ${toolName}`, rule: `tool:${toolName}` };
}
