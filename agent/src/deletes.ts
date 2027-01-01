// Qué borra un comando, en palabras: la tarjeta lo dice aparte para que nadie apruebe un borrado sin darse cuenta.
import { splitCommands, unwrapShell } from "./policy.ts";

const VERB = /(?:^|[{(]\s*|&\s+|\bsudo\s+|\bxargs\s+(?:-\S+\s+)*|-exec\s+)(rm|rmdir|rd|del|erase|ri|unlink|shred|remove-item)(?:\.exe)?(?=\s|$)/i;
/** Opciones de PowerShell cuyo valor no es lo que se borra. */
const VALUED = /\s-(ErrorAction|EA|Filter|Include|Exclude|WarningAction)\s+("[^"]*"|'[^']*'|\S+)/gi;

/** «Remove-Item Env:X»: una variable de esa consola, que desaparece sola al acabar. No es un archivo. */
const SESSION_ITEM = /^(env|variable|function|alias):[\\/]?[\w*?-]+$/i;
/** Otras órdenes que borran o sobrescriben sin vuelta atrás. */
const OTHERS: Array<[RegExp, string]> = [
  [/\bfind\b.*\s-delete\b/i, "los archivos que encuentre la búsqueda"],
  [/\bgit\s+clean\s+-[a-z]*f/i, "los archivos sin guardar en git"],
  [/\bgit\s+reset\s+--hard\b|\bgit\s+checkout\s+--\s/i, "los cambios sin guardar en git"],
  [/\bgit\s+rm\b(?!.*--cached)/i, "archivos del repositorio"],
  [/\bgit\s+stash\s+(drop|clear)\b/i, "cambios apartados en git"],
  [/\bgit\s+branch\s+(-D|-d|--delete)\b/i, "una rama de git"],
  [/\bgit\s+push\b.*(\s--delete\b|\s-d\b|\s:[^\s:]+)/i, "una rama o etiqueta del repositorio remoto"],
  [/\bgit\s+push\b.*(\s--force\b(?!-)|\s-f\b|\s--mirror\b|\s--force-with-lease\b)/i, "historial del repositorio remoto (lo sobrescribe)"],
  [/\bgh\s+repo\s+delete\b/i, "un repositorio entero de GitHub"],
  [/\bgh\s+(release|issue|gist|secret|variable|label|run|cache)\s+(delete|remove)\b/i, "algo de tu GitHub"],
  [/\bgh\s+api\b.*(-X|--method)[\s=]*DELETE\b/i, "algo de tu GitHub"],
  [/\bcurl\b.*(-X|--request)[\s=]*DELETE\b|\b(iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b.*-Method\s+Delete\b/i, "algo en un servicio de internet"],
  [/\bdocker\s+(rm|rmi|volume\s+rm|image\s+rm|container\s+rm|network\s+rm|(system|volume|image|container|builder)\s+prune)\b|\bdocker[\s-]compose\b.*\bdown\b.*\s(-v|--volumes)\b/i, "contenedores, imágenes o datos de Docker"],
  [/\bterraform\s+destroy\b|\bkubectl\s+delete\b/i, "recursos del servidor"],
  [/\baws\s+s3\s+(rm|rb)\b|\baws\s+\S+\s+(delete|terminate)\S*/i, "algo de tu cuenta de AWS"],
  [/\bvercel\s+(rm|remove)\b|\bvercel\s+\S+\s+(rm|remove)\b|\bsupabase\b.*\b(delete|db\s+reset)\b/i, "algo de un servicio remoto"],
  [/\breg(\.exe)?\s+delete\b|\bRemove-ItemProperty\b/i, "claves del registro de Windows"],
  [/\brobocopy\b.*\s\/(mir|purge)\b/i, "lo que sobre en la carpeta de destino"],
  [/(^|\s)format(\.com)?\s+[a-z]:/i, "un disco entero"],
];
const CODE_RUNNER = /^(node|deno|bun|python3?|py|ruby|perl|php|pwsh|powershell)\b/i;
const CODE_DELETES = /\b(rmtree|os\.remove|os\.unlink|os\.rmdir|rmSync|unlinkSync|rmdirSync|fs\.rm|fs\.unlink|promises\.rm|promises\.unlink)\b|\.unlink\(|\[System\.IO\.(File|Directory)\]::Delete/i;
const SQL_RUNNER = /^(psql|mysql|mariadb|sqlite3|sqlcmd|supabase|duckdb)\b/i;

/** Lo que una consulta borra: filas, tablas o columnas. */
export function sqlDeletes(query: string): string[] {
  const sql = query.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, " ");
  const out: string[] = [];
  for (const m of sql.matchAll(/\bdelete\s+from\s+(?:only\s+)?([\w."]+)([^;]*)/gi)) out.push(/\bwhere\b/i.test(m[2]) ? `filas de ${m[1]}` : `TODAS las filas de ${m[1]}`);
  for (const m of sql.matchAll(/\btruncate\s+(?:table\s+)?(?:only\s+)?([\w."]+)/gi)) out.push(`TODAS las filas de ${m[1]}`);
  for (const m of sql.matchAll(/\bdrop\s+(table|schema|database|view|materialized\s+view|function|policy|column|type|index|trigger|extension)\s+(?:if\s+exists\s+)?([\w."]+)/gi)) {
    const kind: Record<string, string> = { table: "la tabla", schema: "el esquema", database: "la base de datos", column: "la columna", function: "la función", policy: "la regla" };
    out.push(`${kind[m[1].toLowerCase()] ?? m[1].toLowerCase()} ${m[2]}`);
  }
  return out;
}

/** Lo que va entre comillas, tapado sin cambiar las posiciones: «git commit -m "rm viejo"» no borra nada. */
const mask = (s: string) => s.replace(/"[^"]*"|'[^']*'/g, (q) => q[0] + "_".repeat(q.length - 2) + q[0]);

function targets(rest: string): string[] {
  const words = [...rest.replace(VALUED, " ").matchAll(/"([^"]*)"|'([^']*)'|([^\s,]+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
  const out: string[] = [];
  for (const w of words) {
    if (/^\d?>/.test(w) || w === "}" || w === ")") break;
    if (w && !/^-/.test(w) && !/^\/[a-z]$/i.test(w) && !/^(\\;|\{\}|\+)$/.test(w)) out.push(w.replace(/[})]+$/, ""));
  }
  return out;
}

export function commandDeletes(raw: string, depth = 0): string[] {
  const out: string[] = [];
  const all = unwrapShell(raw);
  for (const part of splitCommands(all)) {
    const bare = mask(part);
    // «ssh servidor "rm -rf x"», «bash -c '…'»: lo que se ejecuta va entre comillas.
    if (depth < 3 && /^(ssh|wsl|bash|sh|zsh|cmd|pwsh|powershell|docker\s+exec)\b/i.test(part))
      for (const m of part.matchAll(/"([^"]*)"|'([^']*)'/g)) out.push(...commandDeletes(m[1] ?? m[2], depth + 1));
    const v = VERB.exec(bare);
    if (v) {
      const t = targets(part.slice(v.index + v[0].length));
      const real = /^(ri|remove-item)$/i.test(v[1]) ? t.filter((x) => !SESSION_ITEM.test(x)) : t;
      out.push(...(t.length ? real : ["lo que le pase la orden anterior"]));
    }
    for (const [re, what] of OTHERS) if (re.test(bare)) out.push(what);
    if (CODE_RUNNER.test(part) && CODE_DELETES.test(part)) out.push("archivos, desde un programa");
    if (SQL_RUNNER.test(part)) out.push(...sqlDeletes(part.replace(/["']/g, " ")));
  }
  return [...new Set(out)];
}

/** Lo que borra un paso que pide permiso (comando o consulta a una base de datos). */
export function deletes(toolName: string, input: Record<string, unknown>): string[] {
  if (toolName === "Bash" || toolName === "PowerShell") return commandDeletes(String(input.command ?? ""));
  if (/^mcp__supabase_cambios__(execute_sql|apply_migration)$/.test(toolName)) return sqlDeletes(String(input.query ?? ""));
  return [];
}

export function deleteNote(what: string[]): string | undefined {
  if (!what.length) return undefined;
  const shown = what.slice(0, 3).map((w) => (w.length > 90 ? `…${w.slice(-88)}` : w));
  return `ATENCIÓN, BORRA: ${shown.join(", ")}${what.length > 3 ? ` y ${what.length - 3} más` : ""}.`;
}
