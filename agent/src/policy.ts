// Qué puede hacer Alfred sin preguntar. Como Duet: una frontera amplia donde trabaja libre y tarjetas
// solo para ampliarla (escribir fuera, leer secretos) o para lo que sale fuera o no tiene vuelta atrás.
// Es una comprobación de texto, no un aislamiento real: pilla los casos normales sin estorbar.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { onlyDownloads } from "./integrations.ts";

/** `importante`: pregunta solo lo importante (por defecto). `libre`: no pregunta salvo la lista que siempre para. */
export type Mode = "importante" | "libre";

/** `rule`: clave para «permitir siempre en este proyecto»; sin ella, la tarjeta no ofrece esa opción. */
export type Decision = { kind: "allow" } | { kind: "ask"; reason: string; rule?: string } | { kind: "deny"; reason: string };

export interface PolicyOptions {
  mode?: Mode;
  /** Reglas «Nunca» de la carpeta: rutas o patrones (`*`, `**`) que se rechazan sin preguntar. */
  never?: string[];
  /** Carpetas temporales donde se puede escribir libre (por defecto, las del sistema). */
  tempDirs?: string[];
  /** Integraciones activas en este turno (qué herramientas solo leen). */
  integrations?: Array<{ id: string; lectura: boolean; libres: string[] }>;
}

/** Herramienta de una integración activa («mcp__github__list_issues»): de cuál es y si solo lee. */
export function integrationTool(toolName: string, list: PolicyOptions["integrations"] = []): { id: string; tool: string; reads: boolean } | undefined {
  const m = /^mcp__(.+?)__(.+)$/.exec(toolName);
  const it = m && list.find((i) => i.id === m[1]);
  if (!m || !it) return undefined;
  return { id: it.id, tool: m[2], reads: it.lectura || it.libres.includes(m[2]) };
}

/**
 * Conectores de la cuenta de claude.ai (Gmail, Google Calendar, Drive…), que el motor Claude carga por su cuenta.
 * Lista blanca: solo lo que por su nombre consulta (buscar, leer, listar) pasa sin tarjeta; lo demás, siempre con ella.
 */
const CONNECTOR_READS = /^((search|get|list|read|suggest|query|fetch|download)(_|$)|hf_whoami$|hub_repo_details$)/;

export function connectorTool(toolName: string): { service: string; tool: string; reads: boolean } | undefined {
  const m = /^mcp__claude_ai_(.+?)__(.+)$/.exec(toolName);
  return m ? { service: m[1].replace(/_/g, " "), tool: m[2], reads: CONNECTOR_READS.test(m[2]) } : undefined;
}

/** La tarjeta de un conector en palabras de la persona. Enviar, borrar o compartir no se permite «siempre». */
function connectorAsk(c: { service: string; tool: string }, toolName: string, account = "con la cuenta que tienes conectada a Claude"): Decision {
  const t = c.tool;
  const mail = /gmail/i.test(c.service) ? "Gmail" : /outlook/i.test(c.service) ? "Outlook" : undefined;
  let what = `usar «${t}» de ${c.service}, que puede crear o cambiar algo en tu cuenta`;
  if (mail && /^(send_message|reply|forward)/.test(t)) what = `enviar un correo desde tu ${mail}`;
  else if (mail && t === "cancel_scheduled") what = `cancelar un correo programado de tu ${mail}`;
  else if (mail && /draft/.test(t)) what = t.startsWith("delete") ? `borrar un borrador de tu ${mail}` : `crear o cambiar un borrador en tu ${mail}`;
  else if (mail && /trash/.test(t)) what = t.startsWith("untrash") ? `sacar correos de la papelera de tu ${mail}` : `mover correos a la papelera de tu ${mail}`;
  else if (mail && /spam/.test(t)) what = `marcar o desmarcar correos como spam en tu ${mail}`;
  else if (mail && /label/.test(t)) what = `cambiar las etiquetas de tus correos en ${mail}`;
  else if (mail && /attach/.test(t) && !/^(list|download)/.test(t)) what = `adjuntar archivos a un borrador de tu ${mail}`;
  else if (mail && /^(move|mark)/.test(t)) what = `ordenar tus correos en ${mail} (mover o marcar como leído)`;
  else if (/calendar/i.test(c.service) && /event/.test(t)) what = "crear, cambiar o responder un evento de tu calendario";
  else if (c.service === "aws") what = t === "aws___run_script" ? "ejecutar un programa en tu cuenta de AWS, que puede consultar, crear, cambiar o borrar cosas y costar dinero" : `usar «${t.replace(/^aws___/, "")}» en tu cuenta de AWS`;
  else if (c.service === "supabase_cambios") {
    const sb: Record<string, string> = {
      create_project: "crear un proyecto nuevo en tu Supabase (según tu plan, puede costar dinero)", execute_sql: "ejecutar SQL que puede cambiar o borrar datos en tu proyecto de Supabase",
      apply_migration: "cambiar la estructura de la base de datos de tu proyecto de Supabase", deploy_edge_function: "publicar una función en tu proyecto de Supabase",
      pause_project: "pausar tu proyecto de Supabase (deja de funcionar)", restore_project: "volver a poner en marcha tu proyecto de Supabase",
      create_branch: "crear una rama de tu proyecto de Supabase (puede costar dinero)", delete_branch: "borrar una rama de tu proyecto de Supabase",
      merge_branch: "llevar los cambios de una rama a tu proyecto principal de Supabase", reset_branch: "reiniciar una rama de Supabase (se pierden sus cambios)",
    };
    what = sb[t] ?? `usar «${t}», que puede cambiar algo en tu Supabase`;
  }
  else if (c.service === "github_excubia") what = t === "activar_pages" ? "activar GitHub Pages: publica la web de un repositorio de tu GitHub" : "subir archivos de tu PC a un repositorio de GitHub";
  else if (c.service === "github_cambios") {
    const gh: Record<string, string> = {
      issue_write: "crear o cambiar un issue en GitHub", add_issue_comment: "comentar en un issue de GitHub", create_repository: "crear un repositorio en tu GitHub",
      create_or_update_file: "crear o cambiar un archivo en un repositorio de GitHub", push_files: "subir archivos a un repositorio de GitHub", delete_file: "borrar un archivo de un repositorio de GitHub",
      create_branch: "crear una rama en GitHub", create_pull_request: "crear un pull request en GitHub", merge_pull_request: "fusionar un pull request en GitHub",
      actions_run_trigger: "lanzar, repetir o cancelar una acción de GitHub",
    };
    what = gh[t] ?? `usar «${t}», que puede cambiar algo en tu GitHub`;
  }
  else if (c.service === "notion") what = /^notion-create-pages$/.test(t) ? "crear páginas en tu Notion" : /delete/.test(t) ? "borrar algo de tu Notion" : /comment|discussion/.test(t) ? "comentar en tu Notion" : `usar «${t.replace(/^notion-/, "")}», que puede cambiar algo en tu Notion`;
  else if (c.service === "canva") what = `usar «${t}» en tu Canva`;
  else if (c.service === "onedrive") {
    const one: Record<string, string> = {
      create_file: "crear un archivo en tu OneDrive", create_folder: "crear una carpeta en tu OneDrive", upload_file: "subir un archivo de tu PC a tu OneDrive",
      update_file: "cambiar el nombre o la carpeta de un archivo de tu OneDrive", share_file: "compartir un archivo de tu OneDrive",
      unshare_file: "dejar de compartir un archivo de tu OneDrive", trash_file: "mandar un archivo de tu OneDrive a la papelera",
    };
    what = one[t] ?? what;
  }
  else if (/drive/i.test(c.service)) {
    const drive: Record<string, string> = {
      share_file: "compartir un archivo de tu Drive", request_access: "pedir a otra persona acceso a un archivo de Drive (le llega un correo)",
      trash_file: "mandar un archivo de tu Drive a la papelera", create_file: "crear un archivo en tu Drive", copy_file: "copiar un archivo en tu Drive",
      update_file: "cambiar un archivo de tu Drive (nombre, carpeta o quién puede verlo)", upload_file_revision: "guardar una versión nueva de un archivo de tu Drive",
      add_comment_reply: "responder un comentario en un archivo de Drive", resolve_comment_thread: "cerrar un comentario en un archivo de Drive",
    };
    what = drive[t] ?? what;
  }
  if (c.service === "documentos") return { kind: "ask", reason: t === "word_crear" ? "Quiere crear un documento Word en tu PC a partir de otro." : t === "word_nuevo" ? "Quiere crear un documento Word nuevo en tu PC." : t === "excel_crear" ? "Quiere crear un libro de Excel en tu PC a partir de otro." : t === "excel_nuevo" ? "Quiere crear un libro de Excel nuevo en tu PC." : t === "pdf_crear" ? "Quiere crear un PDF en tu PC a partir de un documento." : `Quiere usar «${t}» con tus documentos.` };
  // En la nube, cada cambio puede costar dinero o tumbar algo: nunca «siempre».
  const cloud = c.service === "vercel" || c.service === "aws" || c.service === "github_excubia" || c.service.endsWith("_cambios");
  const always = !cloud && !/^(send|reply|forward|delete|trash|share|deploy|buy|create_project|pause|merge|request_access|publish|comment|update_file|upload_file$|unshare)/.test(t.replace(/^notion-(calendar-)?/, ""));
  return { kind: "ask", reason: `Quiere ${what} (${account}).`, ...(always ? { rule: `tool:${toolName}` } : {}) };
}

/**
 * Datos privados de otras aplicaciones: las conversaciones y credenciales de otros agentes (Claude Code, Codex, Gemini, Opencode),
 * los perfiles del navegador y los datos viejos de Excubia. Leerlos pide tarjeta siempre, en cualquier modo.
 */
const PRIVATE_DIRS = [".claude/projects", ".claude/history.jsonl", ".claude/todos", ".claude/file-history", ".codex/sessions", ".codex/archived_sessions", ".codex/history.jsonl", ".codex/auth.json", ".gemini/tmp", ".gemini/oauth_creds.json", ".local/share/opencode", "AppData/Local/Google/Chrome/User Data", "AppData/Local/Microsoft/Edge/User Data", "AppData/Local/BraveSoftware", "AppData/Roaming/Mozilla/Firefox", "AppData/Roaming/dev.excubia.desktop"];

export function privatePlace(p: string, home = os.homedir()): string | undefined {
  const abs = path.resolve(p);
  return PRIVATE_DIRS.map((d) => path.join(home, d)).find((d) => isInside(d, abs));
}

/** Una búsqueda dentro de los archivos (Grep) desde una carpeta que contiene datos privados también los leería. */
function privateBelow(p: string, home = os.homedir()): string | undefined {
  const abs = path.resolve(p);
  return PRIVATE_DIRS.map((d) => path.join(home, d)).find((d) => isInside(abs, d));
}

const READ_TOOLS = new Set(["Read", "Glob", "Grep", "LS"]);
const WRITE_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
// ToolSearch solo carga la descripción de otra herramienta (problema_avisar llega así); usar esa ya pasa por las reglas.
const FREE_TOOLS = new Set(["TodoWrite", "ToolSearch", "Skill", "Task", "Agent", "WebFetch", "WebSearch", "mcp__excubia__problema_avisar"]);

type Rule = [id: string, pattern: RegExp, reason: string];

/** Paran siempre, también en «Sin preguntar»: salen fuera de este PC o no tienen vuelta atrás. */
const ALWAYS_ASK: Rule[] = [
  ["push", /\bgit\s+push\b|\s--push\b/i, "sube cambios a un repositorio remoto"],
  ["github", /\bgh\s+(repo\s+(create|delete|edit|rename|archive|fork)|pr\s+(create|merge|close)|release\s+(create|delete|upload|edit)|issue\s+(create|close|delete)|gist\s+create|secret\s+set|workflow\s+run)\b|\bgh\s+api\b.*\s-X\s*(POST|PUT|PATCH|DELETE)\b/i, "crea o cambia algo en GitHub"],
  ["publicar", /\b(npm|pnpm|yarn|cargo|dotnet|twine|flutter)\s+(publish|pub\s+publish)\b/i, "publica un paquete"],
  ["desplegar", /\bvercel\b(?!\.(app|com|dev|json)\b)(?![^|;&]*\b(ls|list|logs|inspect|whoami|env\s+ls)\b)|\b(netlify|firebase|fly|flyctl|wrangler)\s+(deploy|publish)\b|\bterraform\s+(apply|destroy)\b|\bkubectl\s+(apply|delete|create)\b|\bamplify(gen\d*)?\s+(deploy|publish|push)\b/i, "despliega en un servidor"],
  ["remoto", /\bsupabase\b[^|;&]*(\bdb\s+push\b|\bfunctions\s+deploy\b|\bsecrets\s+set\b|--linked\b|--db-url\b|\blink\b)|\baws\s+\S+\s+(create|delete|put|update|deploy|run|start|terminate)\S*/i, "escribe en un servicio remoto"],
  ["descarga", /\b(curl|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b[^|]*\|\s*(sh|bash|iex|pwsh|powershell|python)\b/i, "ejecuta código descargado de internet"],
  // Solo como orden (al principio o tras ; && | ( ), no dentro de código: «.format(» o «shutdown()» en un script no lo son.
  ["irreversible", /(^|[;&|(]\s*|\n\s*)(format(\.com)?\s+[a-z]:|diskpart|bcdedit|shutdown(\.exe)?\s+[/-])|\brm\s+-[a-z]*r[a-z]*\s+(\/|~|\$HOME|C:[\\/]?)(\s|$)/i, "hace algo en el sistema que no tiene vuelta atrás"],
];

/** Bajar de internet un programa o un comprimido (para ejecutarlo después): siempre con tarjeta, también en
 *  la carpeta temporal. Un modelo flojo puede llenar el PC de programas de cualquier sitio. La dirección
 *  puede ir en una variable de otra orden del mismo comando, por eso se miran las dos cosas por separado. */
const DOWNLOAD = /\b(curl|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod|Start-BitsTransfer|bitsadmin|DownloadFile)\b|\bcertutil\b[^;&|\n]*-urlcache/i;
/** Una dirección de este PC (localhost, 127.0.0.1, ::1): pedirle algo no es descargar de internet. */
const LOCAL_URL = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])([:/]|$)/i;

/**
 * ¿Alguna orden del comando descarga un programa o un comprimido? Tiene que ser la misma orden (no basta con que en
 * otra se abra msedge.exe) y no a una dirección de este PC (consultar el puerto de depuración de Edge no es descargar).
 */
export function downloadsProgram(command: string): boolean {
  return splitCommands(command).some((part) => {
    if (!DOWNLOAD.test(part) || !PROGRAM_FILE.test(part)) return false;
    const urls = part.match(/https?:\/\/[^\s'"`)]+/gi) ?? [];
    return urls.length === 0 || urls.some((u) => !LOCAL_URL.test(u));
  });
}

const PROGRAM_FILE = /\.(exe|msi|msix|appx|zip|7z|rar|tgz|tar\.(gz|xz|bz2)|ps1|bat|cmd|vbs|dll|jar|scr)\b/i;

/** Solo en «Solo lo importante»: cambian el PC o deshacen trabajo. */
const ASK_WHEN_CAREFUL: Rule[] = [
  ["sistema", /\bnet\s+(user|localgroup)\b|\breg\s+(add|delete|import)\b|\bsetx\b|\bSet-ExecutionPolicy\b|\bsc(\.exe)?\s+(config|delete|create)\b|\b(regedit|gpedit\.msc|secpol\.msc|services\.msc|mmc)(\.exe)?\b|\bnetsh\b/i, "cambia la configuración del sistema"],
  ["deshacer", /\bgit\s+(reset\s+--hard|clean\s+-[a-z]*f|checkout\s+--\s+\.|branch\s+-D|stash\s+(drop|clear))\b/i, "descarta trabajo de git sin vuelta atrás"],
];

/** Comandos que solo miran: una ruta fuera de la carpeta en ellos no necesita permiso. */
const READ_ONLY = new Set(
  "ls dir cat type head tail less more grep rg egrep fgrep find fd wc stat file du df tree which where whereis echo printf pwd test realpath readlink basename dirname sort uniq cut awk diff cmp sha256sum md5sum certutil node python python3 git docker supabase get-childitem get-content select-string test-path get-item get-itemproperty resolve-path measure-object start-process start invoke-item tasklist netstat findstr sleep ps get-process where-object select-object sort-object group-object format-table format-list out-string get-location get-date get-command select gci gc gi gp gcm sls measure ft fl gps".split(
    " ",
  ),
);
/** Órdenes que escriben, borran o mueven (o una redirección). */
const WRITER = /(^|[\s{(])(set-content|add-content|out-file|clear-content|remove-item|move-item|copy-item|new-item|rename-item|rm|rmdir|del|mv|cp|mkdir|touch|tee|ni|sc)(?=\s|$)|>/i;
/** Subcomandos de git que escriben; el resto de git cuenta como lectura. */
const GIT_WRITES = /^(clone|init|worktree|add|commit|mv|rm|apply|am|merge|rebase|cherry-pick|revert|tag|checkout|switch|restore|reset|clean|stash|pull|fetch|config)$/i;

/** Archivos que guardan claves o credenciales. Leerlos pide tarjeta incluso dentro de la carpeta. */
const SECRET =
  /(^|\/)\.(ssh|aws|gnupg|azure|kube)(\/|$)|(^|\/)\.config\/(gh|gcloud)(\/|$)|(^|\/)\.docker\/config\.json$|(^|\/)\.(npmrc|pypirc|netrc|git-credentials)$|(^|\/)\.env(\.(?!example$|sample$|template$|defaults$)[^/]*)?$|(^|\/)id_(rsa|ed25519|ecdsa|dsa)$|\.(pem|p12|pfx|jks|keystore|kdbx)$|(^|\/)keystore\.properties$|(^|\/)secretos(\/|$)|(^|\/)credentials?(\.json)?$|(^|\/)\.claude\/\.credentials\.json$|(^|\/)dev\.excubia\.app(\/(?!(copias|adjuntos|sin-carpeta)(\/|$))|$)/i;

/** Programas de audio y video que leen lo que va tras «-i» y solo escriben su salida. */
const MEDIA = new Set(["ffmpeg", "ffprobe"]);
/** Dónde están los programas instalados de verdad: uno con el mismo nombre en otro sitio no es de fiar. */
const INSTALLED = /^(?!.*[\\/]\.\.(?:[\\/]|$))(?:[a-z]:\\Program Files( \(x86\))?\\.+\.exe$|.*\\AppData\\Local\\Microsoft\\WinGet\\(Packages|Links)\\.+\.exe$|.*\\scoop\\(apps|shims)\\.+\.exe$|[a-z]:\\ProgramData\\chocolatey\\.+\.exe$)/i;
const programName = (file: string) => path.win32.basename(file).toLowerCase().replace(/\.exe$/, "");

const slash = (p: string) => p.replace(/\\/g, "/").toLowerCase();
/** ¿Es un archivo de claves o credenciales? */
export const holdsSecrets = (file: string) => SECRET.test(slash(file));

const HARMLESS_REDIRECT = /\d?>>?\s*(\/dev\/null|\$null|nul)(?=\s|$|[;|&)])|\d?>&\d/gi;
const NULL_DEVICE = /^(\/dev\/null|\$null|nul)$/i;

/** En modo plan los comandos solo pueden mirar: sin los intérpretes ni lo que arranca programas. */
const PLAN_COMMANDS = new Set([
  // Filtros de PowerShell que solo dan forma a lo leído.
  ..."select-object where-object foreach-object sort-object format-table format-list format-hex out-string write-output get-location join-path split-path get-date out-null gsv start-sleep".split(" "),
  // Qué hay en marcha, qué arranca solo y quién lo firma.
  ..."get-service get-scheduledtask get-scheduledtaskinfo get-ciminstance get-nettcpconnection get-authenticodesignature get-filehash get-itempropertyvalue".split(" "),
  ...[...READ_ONLY].filter((v) => !["node", "python", "python3", "docker", "supabase", "start-process", "start", "invoke-item"].includes(v)),
]);
const PLAN_TOOLS = new Set(["Read", "Glob", "Grep", "LS", "TodoWrite", "ToolSearch", "Skill", "Task", "Agent", "WebFetch", "WebSearch", "mcp__excubia__problema_avisar"]);

/**
 * Modo plan (al empezar un proyecto): Alfred lee, investiga y pregunta, pero no cambia nada hasta que la
 * persona aprueba el plan. Lo aplica Excubia, así que vale igual con cualquier motor. Los subagentes
 * pasan por la misma comprobación.
 */
export function planAllows(toolName: string, input: Record<string, unknown>): boolean {
  if (PLAN_TOOLS.has(toolName)) return true;
  if (toolName !== "Bash" && toolName !== "PowerShell") return false;
  // Quitadas las redirecciones inocuas, cualquier «>» escribe un archivo.
  // Como en decide(): fuera el «cd» inicial y el envoltorio de shell (Codex manda «powershell.exe -Command "…"»).
  const command = unwrapShell(String(input.command ?? "").replace(/^cd\s+("[^"]+"|\S+)\s*&&\s*/, "")).replace(HARMLESS_REDIRECT, "");
  if (/>/.test(unquoted(command))) return false;
  for (const part of splitCommands(command).flatMap(psPieces)) {
    const ws = words(part.trim());
    if (ws.length === 0) continue;
    const verb = path.basename(ws[0]).toLowerCase().replace(/\.exe$/, "");
    if (verb === "cd" || verb === "set-location" || verb === "pushd") continue;
    // «ForEach-Object Delete» llama a un método de lo que recibe: no es solo mirar.
    if (verb === "foreach-object" && ws.slice(1).some((w) => !w.startsWith("-"))) return false;
    if (windowsQuery(verb, ws) || packageQuery(ws) || dotnetRead(part) || githubRead(ws)) continue;
    if (!PLAN_COMMANDS.has(verb) || (verb === "git" && GIT_WRITES.test(ws[1] ?? ""))) return false;
  }
  return true;
}

/** Consultas de Windows cuyo programa también sabe escribir: solo vale la acción de mirar. */
function windowsQuery(verb: string, ws: string[]): boolean {
  const action = (ws[1] ?? "").toLowerCase();
  if (verb === "reg") return action === "query";
  if (verb === "schtasks") return action === "/query";
  return verb === "sc" && /\.exe$/i.test(ws[0]) && /^(query|queryex|qc|qdescription)$/.test(action);
}

/** Un comando con bucles, condiciones, funciones o expresiones que juntan resultados: un miniprograma, que nadie puede juzgar en una tarjeta. */
export function isScript(command: string): boolean {
  const code = unquoted(command);
  // PowerShell que arma un texto con lo que devuelven otros comandos: "git: " + ((Get-Command git) | …)
  if (/""\s*\+\s*[($]/.test(code) || /\{[^}]*&\s*[\w"]/.test(code)) return true;
  return /(^|[\s;&|({])(foreach|for|while|do|if|switch|function|try)\s*[({]|(^|[\s;&|])(for\s+\w+\s+in|while|until|if)\s[\s\S]*;\s*(do|then)\s/i.test(code);
}

/** Consultas a GitHub con su CLI que solo leen (gh pr view, gh api sin datos ni otro método). Nunca el token. */
export function githubRead(ws: string[]): boolean {
  if (path.basename(ws[0] ?? "").toLowerCase().replace(/\.exe$/, "") !== "gh") return false;
  const [group = "", action = ""] = ws.slice(1).map((w) => w.toLowerCase());
  if (group === "api") {
    // -f, -F e --input mandan datos (y vuelven POST la petición); -X cambia el método.
    return ws[2] !== undefined && !/graphql/i.test(ws.join(" ")) && !ws.slice(2).some((w) => /^(-[a-zA-Z]*[XfF]|--method|--field|--raw-field|--input)/.test(w));
  }
  if (["pr", "issue", "repo", "run", "release", "workflow"].includes(group)) return /^(view|list|diff|checks|status)$/.test(action) && !ws.some((w) => /^(-w|--web)$/.test(w));
  return false;
}

/**
 * Lecturas con .NET desde PowerShell, como `$b = [System.IO.File]::ReadAllBytes('x')` o
 * `[System.Text.Encoding]::UTF8.GetString($b)`: solo miran. Nada de subexpresiones ni llamadas dentro de los argumentos.
 */
export function dotnetRead(part: string): boolean {
  const call = part.trim().replace(/^\$\w+\s*=\s*/, "");
  if (/^\$\w+$/.test(call)) return true; // mostrar una variable
  if (/\$\(|@\(|`|;|&|\|/.test(call)) return false;
  const m = /^\[(?:System\.)?([\w.]+)\]::([\w.]+)\s*\(([^()]*)\)$/i.exec(call);
  if (!m) return false;
  const t = m[1].toLowerCase();
  const member = m[2].toLowerCase();
  if (t === "io.file") return /^(readallbytes|readalltext|readalllines|exists|getattributes|getlastwritetime|getcreationtime)$/.test(member);
  if (t === "io.directory") return /^(exists|getfiles|getdirectories|enumeratefiles|enumeratedirectories|getlastwritetime)$/.test(member);
  if (t === "io.path") return /^(combine|getfilename|getextension|getdirectoryname|getfullpath|getfilenamewithoutextension)$/.test(member);
  if (t === "bitconverter") return member === "tostring";
  if (t === "text.encoding") return /^(utf8|ascii|unicode|default|utf32|latin1)\.(getstring|getbytes|getcharcount)$/.test(member);
  if (t === "convert") return /^(tobase64string|tohexstring)$/.test(member);
  return false;
}

/**
 * Consultar qué hay instalado (npm ls, pip show, winget list…) solo mira: así Alfred comprueba si algo ya está antes de
 * instalarlo sin sacar una tarjeta.
 */
export function packageQuery(ws: string[]): boolean {
  let verb = path.basename(ws[0] ?? "").toLowerCase().replace(/\.(exe|cmd)$/, "");
  let args = ws.slice(1).map((a) => a.toLowerCase());
  if (["python", "python3", "py"].includes(verb) && args[0] === "-m" && args[1]) {
    verb = args[1];
    args = args.slice(2);
  }
  const sub = args[0] ?? "";
  if (args.length === 1 && sub === "--version" && ["git", "gh", "node", "deno", "python", "python3", "py", "java", "go", "rustc", "cargo", "docker", "dotnet", "ruby", "php"].includes(verb) && !/[\\/]/.test(ws[0])) return true;
  if (["npm", "pnpm", "yarn", "bun"].includes(verb)) return /^(ls|list|ll|la|view|info|show|outdated|why|-v|--version)$/.test(sub);
  if (["pip", "pip3"].includes(verb)) return /^(show|list|freeze|--version|-v)$/.test(sub);
  if (["winget", "choco", "scoop"].includes(verb)) return /^(list|search|show|info|--version)$/.test(sub);
  if (verb === "dotnet") return sub === "tool" && args[1] === "list";
  if (verb === "gem") return sub === "list";
  if (verb === "cargo") return sub === "install" && args[1] === "--list";
  return ["get-installedmodule", "get-package"].includes(verb) || (verb === "get-module" && args.includes("-listavailable"));
}

/**
 * Lista blanca que crece con la persona: la regla «siempre» de un comando que no está en la lista de lectura.
 * Solo para una orden sencilla (con filtros de lectura detrás, como «| head»): «herdr agent list» → «cmd:herdr agent».
 * Sin regla si escribe en un archivo o encadena varias órdenes: entonces se pregunta cada vez.
 */
export function commandRule(raw: string): string | undefined {
  const command = unwrapShell(raw.replace(/^cd\s+("[^"]+"|\S+)\s*&&\s*/, "")).replace(HARMLESS_REDIRECT, "");
  if (/>/.test(unquoted(command))) return undefined;
  const parts = splitCommands(command).flatMap(psPieces).map((p) => words(p.trim())).filter((ws) => ws.length > 0);
  const verbOf = (ws: string[]) => path.basename(ws[0]).toLowerCase().replace(/\.exe$/, "");
  const main = parts.filter((ws) => !PLAN_COMMANDS.has(verbOf(ws)) && !["cd", "set-location", "pushd"].includes(verbOf(ws)));
  if (main.length !== 1) return undefined;
  const ws = main[0];
  const sub = ws[1] && /^[a-z][\w-]*$/i.test(ws[1]) ? ` ${ws[1].toLowerCase()}` : "";
  return `cmd:${verbOf(ws)}${sub}`;
}

/** Lo que PowerShell entiende como valor y no ejecuta nada: textos, números, variables y listas de ellos. */
const PS_VALUE = /^(("[^"]*"|'[^']*'|\$[\w:]+|\d+)\s*,?\s*)+$|^@\(\s*(("[^"]*"|'[^']*'|\$[\w:]+|\d+)\s*,?\s*)*\)$/;

/** Una condición que solo compara valores: «$LASTEXITCODE -eq 0», «$n -gt 3 -and $ok». */
const PS_ATOM = String.raw`("[^"]*"|'[^']*'|\$[\w:.]+|\d+|\$(true|false|null))`;
const PS_COMPARE = new RegExp(String.raw`^${PS_ATOM}(\s+-(c|i)?(eq|ne|gt|ge|lt|le|like|notlike|match|notmatch|contains|notcontains|in|notin|and|or|xor)\s+${PS_ATOM})+$`, "i");

/**
 * Un script corto de PowerShell en sus órdenes sueltas: «$x = …», «foreach ($a in $b) { … }» e «if (…) { … }»
 * no ejecutan nada por sí mismos; lo que va dentro se revisa como cualquier otra orden. Lo que no se
 * reconoce se deja tal cual, y el filtro de verbos lo rechaza.
 */
function psPieces(part: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: string | null = null;
  for (const c of part) {
    if (quote) {
      cur += c;
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
      cur += c;
    } else if (c === "{" || c === "}") {
      out.push(cur);
      cur = "";
    } else cur += c;
  }
  out.push(cur);
  const pieces: string[] = [];
  for (let p of out.map((x) => x.trim()).filter(Boolean)) {
    if (/^foreach\s*\(\s*\$\w+\s+in\s+\$[\w:]+\s*\)$/i.test(p) || /^else$/i.test(p)) continue;
    const cond = /^(?:if|elseif)\s*\((.*)\)$/i.exec(p);
    if (cond) p = cond[1].trim().replace(/^-not\s+|^!\s*/i, "").replace(/^\((.*)\)$/, "$1").trim();
    const assign = /^\$[\w:]+\s*[+]?=\s*(.*)$/.exec(p);
    if (assign) p = assign[1].trim();
    // «$_.Name», «$b.Source»: solo lee una propiedad (sin paréntesis no llama a nada).
    if (!p || /^\$\w+(\.\w+)*$/.test(p) || PS_VALUE.test(p) || PS_COMPARE.test(p)) continue;
    pieces.push(p);
  }
  return pieces;
}

function nativePath(p: string): string {
  const m = /^\/([a-zA-Z])(\/.*)?$/.exec(p);
  return m ? `${m[1].toUpperCase()}:${m[2] ?? "\\"}` : p;
}

function isInside(base: string, target: string): boolean {
  const rel = path.relative(path.resolve(base), path.resolve(base, target));
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

export function defaultTempDirs(): string[] {
  return [os.tmpdir(), process.env.TEMP, process.env.TMP, "/tmp"].filter((d): d is string => !!d);
}

const TEMP_VAR = /^(\$TEMP|\$TMP|\$TMPDIR|\$\{TEMP\}|%TEMP%|%TMP%|\$env:TEMP|\$env:TMP)(?=[\\/]|$)/i;

/** Variables de Windows que llevan a una carpeta: sin expandirlas, «$env:USERPROFILE\\Desktop\\x» no parecía una ruta. */
const DIR_VAR = /(\$env:|\$\{env:|\$\{?(?=(?:USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES|ALLUSERSPROFILE|PUBLIC|ONEDRIVE|WINDIR|SYSTEMROOT|HOMEPATH)\b)|%)(USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES|ALLUSERSPROFILE|PUBLIC|ONEDRIVE|WINDIR|SYSTEMROOT|HOMEPATH)(\}|%)?/gi;

function dirVar(name: string): string {
  const found = Object.entries(process.env).find(([k]) => k.toUpperCase() === name.toUpperCase())?.[1];
  // Sin la variable (otro sistema), la carpeta personal: en la duda, fuera de la carpeta y con tarjeta.
  return found ?? os.homedir();
}

/** Sustituye las variables de carpeta y las que el propio comando asignó antes (`$p = "C:\\…"; Set-Content $p`). */
function expandVars(word: string, vars: Map<string, string>): string {
  const own = word.replace(/\$\{?([A-Za-z_]\w*)\}?(?![\w:])/g, (m, n: string) => vars.get(n.toLowerCase()) ?? m);
  return own.replace(DIR_VAR, (_m, _p, n: string) => dirVar(n)).replace(/^\(+(?=[A-Za-z]:|\$HOME)/i, "");
}

/** Parte un trozo de comando en palabras, respetando comillas (las rutas con espacios quedan enteras). */
/**
 * Las órdenes de un comando: se separa por &&, ||, ;, saltos de línea, | y subórdenes `$(` y `\``, pero no dentro de
 * comillas ni de un here-string de PowerShell (@'…'@): eso es texto (un patrón «a|b», el código de un script).
 * El contenido de un here-string queda como una sola palabra opaca.
 */
export function splitCommands(command: string): string[] {
  const parts: string[] = [];
  let cur = "";
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    const two = command.slice(i, i + 2);
    if (quote) {
      cur += c;
      if (c === quote) quote = null;
      continue;
    }
    if (two === "@'" || two === '@"') {
      const close = `\n${two[1]}@`;
      const end = command.indexOf(close, i + 2);
      if (end >= 0) {
        cur += " «texto» ";
        i = end + close.length - 1;
        continue;
      }
    }
    if (c === "'" || c === '"') {
      quote = c;
      cur += c;
      continue;
    }
    if (two === "&&" || two === "||" || two === "$(") {
      parts.push(cur);
      cur = "";
      i++;
      continue;
    }
    if (c === ";" || c === "\n" || c === "|" || c === "`") {
      parts.push(cur);
      cur = "";
      continue;
    }
    cur += c;
  }
  parts.push(cur);
  return parts.map((p) => p.trim()).filter(Boolean);
}

/** El comando sin lo que va entre comillas ni los here-strings (para buscar redirecciones de verdad). */
function unquoted(command: string): string {
  return splitCommands(command).join(" ; ").replace(/"[^"]*"|'[^']*'/g, '""');
}

function words(part: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (const m of part.matchAll(re)) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

/** Si una palabra es una ruta, la ruta absoluta (o `temp:` para la carpeta temporal); si no, nada. */
function pathOf(word: string, cwd: string): string | undefined {
  let w = word.replace(/^(\d?>>?|<|--?[a-z-]+=)/i, "");
  if (!w || w === "/dev/null" || w.startsWith("$(") || w.startsWith("http")) return undefined;
  // «//FI» es un modificador de Windows escrito en Git Bash (tasklist //FI …), no una ruta.
  if (/^\/\/[A-Za-z?]/.test(w)) return undefined;
  w = w.replace(/^\(+(?=\$|%)/, "");
  if (TEMP_VAR.test(w)) return /(^|[\\/])\.\.([\\/]|$)/.test(w) ? path.resolve(w.replace(TEMP_VAR, () => os.tmpdir())) : "temp:";
  w = expandVars(w, new Map());
  if (w.startsWith("~")) w = path.join(os.homedir(), w.slice(1));
  else if (/^\$HOME\b|^%USERPROFILE%/i.test(w)) w = path.join(os.homedir(), w.replace(/^\$HOME|^%USERPROFILE%/i, ""));
  if (/^[A-Za-z]:[\\/]|^\/[a-zA-Z](\/|$)|^\.\.([\\/]|$)/.test(w) || w.startsWith(os.homedir()) || w === "/tmp" || w.startsWith("/tmp/"))
    return path.resolve(cwd, nativePath(w));
  // Relativa: se resuelve desde donde esté el comando (para «Nunca» y secretos), y nunca sale de la carpeta.
  if (/[\\/.]/.test(w) && !w.startsWith("-") && !w.includes("$") && !w.includes("%")) return path.resolve(cwd, w);
  return undefined;
}

function globToRegex(glob: string): RegExp {
  const g = slash(path.resolve(nativePath(glob)));
  const esc = g.replace(/[.+^${}()|[\]]/g, "\\$&").replace(/\*\*/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\u0000/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${esc}(/.*)?$`);
}

function neverHit(paths: string[], never: string[] | undefined): string | undefined {
  if (!never?.length) return undefined;
  for (const rule of never) {
    const re = globToRegex(rule);
    if (paths.some((p) => p !== "temp:" && re.test(slash(p)))) return rule;
  }
  return undefined;
}

function targetPath(input: Record<string, unknown>): string | undefined {
  const p = input.file_path ?? input.notebook_path ?? input.path;
  return typeof p === "string" && p.length > 0 ? p : undefined;
}

/**
 * Lo que de verdad ejecuta un comando que envuelve a otro shell: `pwsh -Command "..."`, `powershell -c '...'`,
 * `bash -lc "..."`, `cmd /c "..."`. Codex y a veces Claude meten todo un guion dentro de un solo -Command;
 * sin desenvolverlo, la política solo vería el nombre del shell.
 */
export function unwrapShell(command: string): string {
  let cmd = command.trim();
  for (let i = 0; i < 3; i++) {
    // Codex arma el -Command con trozos entre comillas pegados al estilo bash: 'Get-ChildItem $HOME'"\\.codex …".
    const ps = /^(?:&\s*)?"?[^"\s]*?\b(?:pwsh|powershell)(?:\.exe)?"?(?:\s+-(?:NoProfile|NoLogo|NonInteractive|ExecutionPolicy\s+\S+|InputFormat\s+\S+|OutputFormat\s+\S+))*\s+-(?:Command|c)\s+(?=["'])/i.exec(cmd);
    const glued = ps ? shellWord(cmd.slice(ps[0].length)) : undefined;
    if (glued && glued.parts > 1 && !glued.rest.trim()) {
      cmd = glued.value.trim();
      continue;
    }
    const m =
      /^(?:&\s*)?"?[^"\s]*?\b(?:pwsh|powershell)(?:\.exe)?"?(?:\s+-(?:NoProfile|NoLogo|NonInteractive|ExecutionPolicy\s+\S+|InputFormat\s+\S+|OutputFormat\s+\S+))*\s+-(?:Command|c)\s+(["'])([\s\S]*)\1\s*$/i.exec(cmd) ??
      // -Command sin comillas: el resto de la línea es el script.
      /^(?:&\s*)?"?[^"\s]*?\b(?:pwsh|powershell)(?:\.exe)?"?(?:\s+-(?:NoProfile|NoLogo|NonInteractive|ExecutionPolicy\s+\S+|InputFormat\s+\S+|OutputFormat\s+\S+))*\s+-(?:Command|c)\s+()([^"'\s][\s\S]*)$/i.exec(cmd) ??
      /^"?[^"\s]*?\b(?:bash|sh|zsh)(?:\.exe)?"?\s+-l?c\s+(["'])([\s\S]*)\1\s*$/i.exec(cmd) ??
      /^"?[^"\s]*?\bcmd(?:\.exe)?"?(?:\s+\/d)?\s+\/[cs]\s+(["'])([\s\S]*)\1\s*$/i.exec(cmd);
    if (!m) break;
    cmd = m[2].replace(/\\"/g, '"').trim();
  }
  return cmd;
}

/** Una palabra de bash hecha de trozos entre comillas pegados ('a'"b"): su valor, cuántos trozos y lo que sobra. */
function shellWord(s: string): { value: string; parts: number; rest: string } | undefined {
  let value = "";
  let parts = 0;
  let i = 0;
  while (i < s.length && (s[i] === "'" || s[i] === '"')) {
    const q = s[i];
    let j = i + 1;
    for (; j < s.length && s[j] !== q; j++) {
      if (q === '"' && s[j] === "\\" && /["\\$`]/.test(s[j + 1] ?? "")) value += s[++j];
      else value += s[j];
    }
    if (j >= s.length) return undefined;
    parts++;
    i = j + 1;
  }
  return { value, parts, rest: s.slice(i) };
}

interface CommandPaths {
  /** Todas las rutas que nombra el comando. */
  all: string[];
  /** Las que escribe o ejecuta (no solo lee) y quedan fuera de la carpeta y de la temporal. */
  writesOutside: string[];
}

/** Rutas de un comando, siguiendo los `cd`, separando las que solo se leen de las que se escriben. */
export function commandPaths(command: string, folder: string, tempDirs: string[] = defaultTempDirs()): CommandPaths {
  let cwd = path.resolve(folder);
  const all: string[] = [];
  const writesOutside: string[] = [];
  const inTemp = (p: string) => p === "temp:" || tempDirs.some((t) => isInside(t, p));
  const vars = new Map<string, string>();
  // Las subórdenes `$(...)` y `` `...` `` se tratan como comandos aparte.
  for (const part of splitCommands(command)) {
    // `$x = Remove-Item …` ejecuta la orden: se mira lo de la derecha.
    // «Measure-Command { … }» solo cronometra: cuenta lo de dentro.
    const body = part.trim().replace(/^\$[\w:]+\s*=\s*(?=[A-Za-z&])/, "").replace(/^Measure-Command\s*\{\s*/i, "");
    // Las variables del propio comando solo importan donde se escribe: abrir un programa ya instalado no cambia.
    const raw = words(body);
    const media = MEDIA.has(programName(raw[0] === "&" ? expandVars(raw[1] ?? "", vars) : (raw[0] ?? "")));
    const own = WRITER.test(body) || media ? vars : new Map<string, string>();
    const ws = raw.map((w) => (TEMP_VAR.test(w) ? w : expandVars(w, own)));
    if (ws.length === 0) continue;
    const set = /^\$?([A-Za-z_]\w*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+))$/.exec(part.trim());
    if (set) vars.set(set[1].toLowerCase(), expandVars(set[2] ?? set[3] ?? set[4], vars));
    const verb = path.basename(ws[0]).toLowerCase().replace(/\.exe$/, "");
    if (verb === "cd" || verb === "set-location" || verb === "pushd") {
      const p = ws[1] ? pathOf(ws[1], cwd) ?? path.resolve(cwd, ws[1]) : undefined;
      if (p && p !== "temp:") cwd = p;
      if (p) all.push(p);
      continue;
    }
    // Mandar la salida a la nada (2>/dev/null, 2>&1, >$null) no escribe ningún archivo.
    const realRedirect = /(^|\s)\d?>>?\s*\S/.test(part.replace(HARMLESS_REDIRECT, ""));
    // `$p = "C:\…"` (PowerShell) solo guarda una ruta en una variable: no escribe nada.
    const assignment = /^\$[\w:]+$/.test(ws[0]) && ws[1] === "=";
    const readOnly = (assignment || READ_ONLY.has(verb)) && !(verb === "git" && GIT_WRITES.test(ws[1] ?? "")) && !realRedirect;
    // Tras un `cd` fuera, un comando que no solo lee escribe ahí aunque no nombre ninguna ruta (git clone, npm init…).
    if (!readOnly && !isInside(folder, cwd) && !inTemp(cwd)) writesOutside.push(cwd);
    for (let i = 1; i < ws.length; i++) {
      if (/^\d?>>?&?\d?$/.test(ws[i]) && NULL_DEVICE.test(ws[i + 1] ?? "")) {
        i++;
        continue;
      }
      if (NULL_DEVICE.test(ws[i].replace(/^\d?>>?/, ""))) continue;
      // Lo que sigue a -match, -like, -replace… es un patrón, no una ruta ('\\.git\\' no es C:\.git).
      if (/^-(not)?(match|like)$|^-(i|c)?(replace|split|eq|ne)$/i.test(ws[i - 1] ?? "")) continue;
      // Una barra suelta que se pega a un texto (`$_.path + '/'`) no es la raíz del disco.
      if (/^[\\/][)};]*$/.test(ws[i]) && ws[i - 1] === "+") continue;
      const p = pathOf(ws[i], cwd);
      if (!p) continue;
      all.push(p);
      const isRedirect = /^\d?>>?/.test(ws[i]) || /^\d?>>?$/.test(ws[i - 1] ?? "");
      if ((readOnly && !isRedirect) || inTemp(p) || isInside(folder, p)) continue;
      // `& "C:\\Program Files\\…\\msedge.exe"`: el programa instalado que se ejecuta no es un sitio donde se escribe.
      if (ws[i - 1] === "&" && /^[a-z]:\\Program Files( \(x86\))?\\(?!.*\.\.[\\/]).+\.exe$/i.test(p)) continue;
      if (media) {
        // ffmpeg lee lo que va tras «-i»; ffprobe solo escribe con «-o». El resto de rutas son salidas.
        if (i === 1 && ws[0] === "&" && INSTALLED.test(p)) continue;
        if (ws[i - 1] === "-i") continue;
        if (programName(ws[0] === "&" ? ws[1] : ws[0]) === "ffprobe" && !isRedirect && ws[i - 1] !== "-o") continue;
      }
      writesOutside.push(p);
    }
  }
  return { all, writesOutside };
}

/** ¿Escribe un archivo dentro de alguna de estas carpetas (y no es uno de claves)? Sin ruta no se sabe: no. */
export function writesInside(toolName: string, input: Record<string, unknown>, dirs: string[]): boolean {
  const p = targetPath(input);
  if (!WRITE_TOOLS.has(toolName) || p === undefined || !path.isAbsolute(p)) return false;
  return !SECRET.test(slash(path.resolve(p))) && dirs.some((d) => isInside(d, p));
}
export const isWriteTool = (toolName: string) => WRITE_TOOLS.has(toolName);

/**
 * Órdenes que no ejecutan código ajeno y solo dejan archivos en las carpetas de Alfred: mirar, crear una carpeta
 * y convertir audio o video. En una conversación sin carpeta pasan sin tarjeta. En la duda, no.
 */
export function onlyOwnFiles(command: string, folder: string, dirs: string[]): boolean {
  if (/\$\(|`|:\/\/|\btee\b/i.test(command) || />/.test(unquoted(command.replace(HARMLESS_REDIRECT, "")))) return false;
  if (commandPaths(command, folder, dirs).writesOutside.length > 0) return false;
  const vars = new Map<string, string>();
  for (const part of splitCommands(command)) {
    const set = /^\$([A-Za-z_]\w*)\s*=\s*(?:"([^"]*)"|'([^']*)')$/.exec(part.trim());
    if (set) {
      vars.set(set[1].toLowerCase(), expandVars(set[2] ?? set[3], vars));
      continue;
    }
    if (planAllows("PowerShell", { command: part })) continue;
    const ws = words(part.trim()).map((w) => expandVars(w, vars));
    const called = ws[0] === "&";
    const file = called ? (ws[1] ?? "") : (ws[0] ?? "");
    const verb = programName(file);
    const args = ws.slice(called ? 2 : 1);
    if (verb === "mkdir" || verb === "md") continue;
    if (verb === "new-item" && args.some((a, i) => /^-(itemtype|type)$/i.test(a) && /^directory$/i.test(args[i + 1] ?? ""))) continue;
    if (!MEDIA.has(verb) || (/[\\/]/.test(file) && !INSTALLED.test(file))) return false;
    // Una variable sin resolver, una dirección de red o una ruta metida dentro de un filtro: no se sabe qué toca.
    if (args.some((a) => /\$/.test(a.replace(TEMP_VAR, "")) || /^[a-z][a-z0-9]+:/i.test(a) || /^[\\/]{2}/.test(a) || /.[a-z]\\*:\\*[\\/]/i.test(a))) return false;
  }
  return true;
}

/** ¿Trabaja en la carpeta de Alfred (la nombra) sin escribir en otro sitio? Puede ejecutar programas: con permiso. */
export function worksIn(command: string, folder: string, work: string, dirs: string[]): boolean {
  const paths = commandPaths(command, folder, dirs);
  return paths.writesOutside.length === 0 && paths.all.some((p) => p !== "temp:" && isInside(work, p));
}

export function decide(toolName: string, input: Record<string, unknown>, folder: string, opts: PolicyOptions = {}): Decision {
  const mode = opts.mode ?? "importante";
  const tempDirs = opts.tempDirs ?? defaultTempDirs();
  if (FREE_TOOLS.has(toolName)) return { kind: "allow" };
  // Una integración: leer pasa libre; lo que puede crear o cambiar algo en la cuenta de la persona, siempre con tarjeta.
  const it = integrationTool(toolName, opts.integrations);
  if (it) return it.reads ? { kind: "allow" } : connectorAsk({ service: it.id, tool: it.tool }, toolName, "con la cuenta que conectaste en Integraciones");
  const conn = connectorTool(toolName);
  if (conn) return conn.reads ? { kind: "allow" } : connectorAsk(conn, toolName);
  // Las herramientas propias de Excubia pasan; las de cualquier otro servidor que Excubia no conoce, siempre con tarjeta.
  const mcp = /^mcp__(.+?)__(.+)$/.exec(toolName);
  if (mcp?.[1] === "excubia") return { kind: "allow" };
  if (mcp) return { kind: "ask", reason: `Quiere usar «${mcp[2]}» del servidor «${mcp[1]}», que Excubia no conoce.`, rule: `tool:${toolName}` };

  // Un programa de Opencode que Excubia no pudo leer herramienta por herramienta. Sin «Siempre»: valdría para cualquier
  // programa futuro. Si usa las integraciones pregunta también en «Sin preguntar»: podría enviar un correo.
  if (toolName === "execute") {
    const code = String(input.code ?? "");
    if (onlyDownloads(code)) return { kind: "allow" };
    const accounts = /\btools\b/.test(code);
    if (mode === "libre" && !accounts && code.trim()) return { kind: "allow" };
    return { kind: "ask", reason: accounts ? "Alfred quiere ejecutar un pequeño programa que usa tus integraciones, y Excubia no puede asegurar que solo lea." : "Alfred quiere ejecutar un pequeño programa, y Excubia no puede asegurar que solo lea." };
  }

  if (READ_TOOLS.has(toolName) || WRITE_TOOLS.has(toolName)) {
    const p = targetPath(input) ?? (typeof input.pattern === "string" && path.isAbsolute(input.pattern) ? input.pattern : undefined);
    if (p === undefined) return { kind: "allow" };
    const abs = path.resolve(folder, p);
    const never = neverHit([abs], opts.never);
    if (never) return { kind: "deny", reason: `Regla de esta carpeta: nunca tocar ${never}.` };
    // Glob puede llevar la ruta dentro del patrón («C:/Users/x/.claude/**/*.jsonl»).
    const priv = [abs, ...(typeof input.pattern === "string" && path.isAbsolute(input.pattern) ? [input.pattern] : [])].map((q) => privatePlace(q)).find(Boolean) ?? (toolName === "Grep" ? privateBelow(abs) : undefined);
    if (priv) return { kind: "ask", reason: `Quiere leer datos privados de otra aplicación (${priv}): ${p}` };
    if (SECRET.test(slash(abs)))
      return { kind: "ask", reason: `Quiere ${READ_TOOLS.has(toolName) ? "leer" : "cambiar"} un archivo con claves o credenciales: ${p}` };
    if (READ_TOOLS.has(toolName) || mode === "libre" || isInside(folder, abs) || tempDirs.some((t) => isInside(t, abs))) return { kind: "allow" };
    return { kind: "ask", reason: `Quiere escribir fuera de la carpeta concedida: ${p}` };
  }

  if (toolName === "Bash" || toolName === "PowerShell") {
    const raw = String(input.command ?? "");
    // Sin comando que leer (Antigravity llamaba así a las herramientas de Gmail): Excubia no sabe qué hará, así
    // que pregunta, en cualquier modo. Antes pasaba como inofensivo y un borrador se guardó sin tarjeta.
    if (!raw.trim()) return { kind: "ask", reason: "Alfred quiere ejecutar algo que Excubia no puede ver (el motor no dijo qué comando)." };
    const inner = unwrapShell(raw.replace(/^cd\s+("[^"]+"|\S+)\s*&&\s*/, ""));
    // Se analiza lo de dentro, conservando el «cd» inicial (la carpeta donde corre).
    const cd = /^cd\s+("[^"]+"|\S+)\s*&&\s*/.exec(raw)?.[0] ?? "";
    const command = inner === raw ? raw : `${cd}${inner}`;
    const paths = commandPaths(command, folder, tempDirs);
    const never = neverHit(paths.all, opts.never);
    if (never) return { kind: "deny", reason: `Regla de esta carpeta: nunca tocar ${never}.` };
    const secret = paths.all.find((p) => p !== "temp:" && SECRET.test(slash(p)));
    if (secret) return { kind: "ask", reason: `El comando usa un archivo con claves o credenciales: ${secret}` };
    const priv = paths.all.map((q) => (q === "temp:" ? undefined : privatePlace(q))).find(Boolean);
    if (priv) return { kind: "ask", reason: `El comando lee datos privados de otra aplicación: ${priv}` };
    for (const [id, pattern, reason] of ALWAYS_ASK) {
      if (pattern.test(command)) return { kind: "ask", reason: `El comando ${reason}.`, rule: `Bash:${id}` };
    }
    if (downloadsProgram(command))
      return { kind: "ask", reason: "Alfred quiere descargar de internet un programa o un archivo comprimido (para usarlo en este PC).", rule: "Bash:programa" };
    // Instalar algo en el PC (fuera del proyecto): siempre con tarjeta, también en «Sin preguntar», y sin «Siempre».
    const installs = detectInstalls(command, folder);
    if (installs.length) return { kind: "ask", reason: installReason(installs, folder) };
    if (mode === "libre") return { kind: "allow" };
    for (const [id, pattern, reason] of ASK_WHEN_CAREFUL) {
      if (pattern.test(command)) return { kind: "ask", reason: `El comando ${reason}.`, rule: `Bash:${id}` };
    }
    // Un «si… si no…» que solo mira nombra rutas de fuera, pero no escribe en ellas.
    if (paths.writesOutside.length > 0 && !planAllows(toolName, input))
      return { kind: "ask", reason: `El comando escribe fuera de la carpeta concedida: ${paths.writesOutside[0]}` };
    return { kind: "allow" };
  }

  if (mode === "libre") return { kind: "allow" };
  return { kind: "ask", reason: `Herramienta sin regla: ${toolName}`, rule: `tool:${toolName}` };
}

/** Una instalación que hace un comando: con qué gestor, qué paquetes y si es para todo el PC o fuera del proyecto. */
export type Install = { gestor: string; paquetes: string[]; donde: "sistema" | "usuario" | "fuera" };

const GLOBAL_FLAG = /^(-g|--global|--location=global)$/i;
const SYSTEM_INSTALLERS: Record<string, string[]> = {
  winget: ["install"], choco: ["install"], scoop: ["install"], pipx: ["install"], cargo: ["install"], go: ["install"], gem: ["install"],
};
const PS_INSTALL = new Set(["install-module", "install-package", "install-script", "install-psresource", "install-packageprovider", "add-appxpackage"]);

const names = (a: string[]) => a.filter((x) => x && !x.startsWith("-") && !x.startsWith("$") && !x.startsWith("/"));

/**
 * Lo que un comando instala fuera del proyecto: npm/pnpm/yarn/bun global o desde otra carpeta (la temporal), npx y
 * dlx de un paquete que el proyecto no tiene, pip (salvo el de un entorno del proyecto), pipx, uv tool, winget, choco,
 * scoop, cargo/go/gem/dotnet tool, módulos de PowerShell y msiexec. Instalar las dependencias del propio proyecto, no.
 */
export function detectInstalls(command: string, folder: string): Install[] {
  const out: Install[] = [];
  let inProject = true;
  for (const part of splitCommands(command)) {
    const ws = words(part.trim());
    if (!ws.length) continue;
    let verb = path.basename(ws[0]).toLowerCase().replace(/\.(exe|cmd|ps1|bat)$/, "");
    let args = ws.slice(1);
    if (["cd", "set-location", "pushd", "sl", "chdir"].includes(verb)) {
      const p = args[0] ? pathOf(args[0], folder) : undefined;
      inProject = !!p && p !== "temp:" && isInside(folder, p);
      continue;
    }
    if (["python", "python3", "py"].includes(verb) && args[0] === "-m" && args[1]) {
      verb = args[1].toLowerCase();
      args = args.slice(2);
    }
    const sub = (args[0] ?? "").toLowerCase();
    if (verb === "uv" && sub === "pip") {
      verb = "pip";
      args = args.slice(1);
    } else if (verb === "uv" && sub === "tool" && args[1] === "install") {
      out.push({ gestor: "uv tool", paquetes: names(args.slice(2)), donde: "sistema" });
      continue;
    }
    const sub2 = (args[0] ?? "").toLowerCase();
    if (["npm", "pnpm", "yarn", "bun"].includes(verb)) {
      const yarnGlobal = verb === "yarn" && sub2 === "global" && (args[1] ?? "").toLowerCase() === "add";
      const global = yarnGlobal || args.some((a) => GLOBAL_FLAG.test(a));
      if (yarnGlobal || ["install", "i", "add", "ci"].includes(sub2)) {
        if (global || !inProject) out.push({ gestor: verb, paquetes: names(args.slice(yarnGlobal ? 2 : 1)), donde: global ? "sistema" : "fuera" });
        continue;
      }
      if (sub2 === "dlx" || (verb === "npm" && sub2 === "exec")) {
        const pkg = names(args.slice(1))[0];
        if (pkg && !inProjectVersion(pkg, folder)) out.push({ gestor: `${verb} ${sub2}`, paquetes: [pkg], donde: "fuera" });
      }
      continue;
    }
    if (["npx", "pnpx", "bunx"].includes(verb)) {
      const flagged = args.find((a) => /^--package=/.test(a))?.slice(10);
      const pkg = flagged ?? names(args)[0];
      if (pkg && !inProjectVersion(pkg, folder) && !existsSync(path.join(folder, "node_modules", ".bin", pkg.replace(/@[^/]*$/, "")))) out.push({ gestor: verb, paquetes: [pkg], donde: "fuera" });
      continue;
    }
    if (["pip", "pip3"].includes(verb) && sub2 === "install") {
      // El pip de un entorno del proyecto (.venv\Scripts\pip) instala en ese entorno: es trabajo del proyecto.
      const exe = pathOf(ws[0], folder);
      if (exe && exe !== "temp:" && isInside(folder, exe)) continue;
      out.push({ gestor: "pip", paquetes: names(args.slice(1)).filter((x) => !/\.(txt|toml|cfg)$/i.test(x) && x !== "."), donde: args.some((a) => a === "--user") ? "usuario" : "sistema" });
      continue;
    }
    if (verb === "dotnet" && sub2 === "tool" && args[1] === "install") {
      out.push({ gestor: "dotnet tool", paquetes: names(args.slice(2)), donde: "sistema" });
      continue;
    }
    if (SYSTEM_INSTALLERS[verb]?.includes(sub2)) {
      out.push({ gestor: verb, paquetes: names(args.slice(1)), donde: "sistema" });
      continue;
    }
    if (PS_INSTALL.has(verb)) {
      const named = args.findIndex((a) => /^-name$/i.test(a));
      const scope = args.findIndex((a) => /^-scope$/i.test(a));
      out.push({ gestor: "PowerShell", paquetes: named >= 0 && args[named + 1] ? [args[named + 1]] : names(args).slice(0, 1), donde: scope >= 0 && /^currentuser$/i.test(args[scope + 1] ?? "") ? "usuario" : "sistema" });
      continue;
    }
    if (verb === "msiexec" && args.some((a) => /^[/-]i$/i.test(a))) out.push({ gestor: "msiexec", paquetes: names(args).filter((x) => /\.msi$/i.test(x)).map((x) => path.basename(x)), donde: "sistema" });
  }
  return out;
}

/** La versión de un paquete de npm que el proyecto ya tiene (node_modules o el almacén de pnpm), o nada. */
export function inProjectVersion(pkg: string, folder: string): string | undefined {
  const name = pkg.replace(/(?<=.)@[^/]*$/, "");
  try {
    const own = path.join(folder, "node_modules", ...name.split("/"), "package.json");
    if (existsSync(own)) return String(JSON.parse(readFileSync(own, "utf8")).version ?? "") || "?";
    const store = path.join(folder, "node_modules", ".pnpm");
    if (existsSync(store)) {
      const prefix = `${name.replace("/", "+")}@`;
      const hit = readdirSync(store).find((d) => d.startsWith(prefix));
      if (hit) return hit.slice(prefix.length).split("_")[0] || "?";
    }
  } catch {
    return undefined;
  }
  return undefined;
}

const NPMISH = /^(npm|pnpm|yarn|bun|npx|pnpx|bunx)/;

/** La tarjeta de una instalación: qué se instala, dónde, y si el proyecto ya lo tiene. */
export function installReason(list: Install[], folder: string): string {
  const what = list
    .map((i) => `${i.paquetes.length ? i.paquetes.join(", ") : "lo que indique el comando"} (con ${i.gestor}, ${i.donde === "sistema" ? "para todo el PC" : i.donde === "usuario" ? "solo para tu usuario" : "fuera del proyecto"})`)
    .join("; ");
  const present = list
    .filter((i) => NPMISH.test(i.gestor))
    .flatMap((i) => i.paquetes)
    .map((p) => [p, inProjectVersion(p, folder)] as const)
    .filter(([, v]) => v)
    .map(([p, v]) => `${p.replace(/(?<=.)@[^/]*$/, "")} ya está en este proyecto (versión ${v}): Alfred puede usar esa en vez de instalarla.`);
  return [`Alfred quiere instalar en tu PC: ${what}.`, ...present].join("\n");
}
