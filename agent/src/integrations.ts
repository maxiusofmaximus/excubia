// Las integraciones activas (servidores MCP oficiales) para cada motor, y cómo quedó cada una.
import type { Integration } from "./protocol.ts";

/** Una herramienta puede esperar a que la persona confirme (lo pide Google): un día, no el minuto de costumbre. */
const WAIT_S = 86_400;

/** Los servidores MCP remotos, con sus cabeceras (la clave va aquí y en ningún otro sitio). */
export function mcpServersFor(list: Integration[] = []): Record<string, { type: "http"; url: string; headers: Record<string, string>; timeout?: number }> {
  return Object.fromEntries(list.map((i) => [i.id, { type: "http" as const, url: i.url, headers: i.headers, ...(i.renueva ? { timeout: WAIT_S * 1000 } : {}) }]));
}

/** El estado de cada integración activa según el motor; sin integraciones, nada. */
export function integrationStates(servers: ReadonlyArray<{ name: string; status: string }> = [], list: Integration[] = []): Record<string, string> | undefined {
  const ids = new Set(list.map((i) => i.id));
  const out = Object.fromEntries(servers.filter((s) => ids.has(s.name)).map((s) => [s.name, s.status]));
  return Object.keys(out).length ? out : undefined;
}

/** Lo que identifica el conjunto de integraciones: si cambia, el motor tiene que abrir la sesión con los nuevos servidores. */
export function integrationsKey(list: Integration[] = []): string {
  return JSON.stringify(list.map((i) => [i.id, i.url, i.headers, i.lectura, i.libres]).sort());
}

/** Para los motores ACP (Opencode): la forma de McpServerHttp, con las cabeceras como lista. */
export function acpServersFor(list: Integration[] = []): Array<{ type: "http"; name: string; url: string; headers: Array<{ name: string; value: string }> }> {
  return list.map((i) => ({ type: "http" as const, name: i.id, url: i.url, headers: Object.entries(i.headers).map(([name, value]) => ({ name, value })) }));
}

/**
 * Para Codex: todas las integraciones, como en los demás motores. Con «prompt», Codex pide permiso a Excubia antes de
 * cada herramienta (mcpServer/elicitation/request) y la llamada pasa por la misma política y la misma tarjeta.
 */
export function codexConfigFor(list: Integration[] = []): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const i of list) out[`mcp_servers.${i.id}`] = { url: i.url, ...(Object.keys(i.headers).length ? { http_headers: i.headers } : {}), default_tools_approval_mode: "prompt", ...(i.renueva ? { tool_timeout_sec: WAIT_S } : {}) };
  return out;
}

/**
 * Opencode llama a las herramientas MCP desde código («execute»: `tools.context7["resolve-library-id"](…)`).
 * Devuelve cada herramienta que usa ese código como «mcp__servidor__herramienta», o nada si usa `tools` de una
 * forma que no se puede leer (entonces se pregunta a la persona).
 */
export function executeCalls(code: string): string[] | undefined {
  const ref = /\btools\s*\.\s*([A-Za-z_$][\w$]*)\s*(?:\.\s*([A-Za-z_$][\w$]*)|\[\s*(["'`])([^"'`\\]+)\3\s*\])/g;
  const calls: string[] = [];
  let found = 0;
  for (const m of code.matchAll(ref)) {
    found++;
    calls.push(`mcp__${m[1]}__${m[2] ?? m[4]}`);
  }
  const uses = code.match(/\btools\b/g)?.length ?? 0;
  // Solo llamadas a herramientas: nada que pueda salir del sandbox del motor por otro camino.
  if (/\b(require|import|process|fetch|eval|Function|globalThis|constructor|Deno|Bun)\b/.test(code)) return undefined;
  return found && found === uses ? [...new Set(calls)] : undefined;
}

/**
 * Un programa de Opencode que solo descarga páginas públicas (`fetch` sin método, así que tampoco lleva cuerpo; sin integraciones ni nada
 * del PC): es lo mismo que WebFetch, que no pide permiso. Lo de la red de casa o lo que no se entiende, no.
 */
export function onlyDownloads(code: string): boolean {
  if (/\b(tools|require|import|process|eval|Function|globalThis|constructor|Deno|Bun|WebSocket|XMLHttpRequest|EventSource|sendBeacon|method|authorization|cookie)\b/i.test(code)) return false;
  if (/\\[ux]|\[\s*(["'`])[^\]]*\1\s*\+/.test(code)) return false; // nombres escondidos («["met"+"hod"]», «\u006d…»)
  if (/\b(localhost|0\.0\.0\.0|127\.|10\.\d|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)|\[::|\bhttp:\/\/|\bfile:/i.test(code)) return false;
  const uses = code.match(/\bfetch\b/g)?.length ?? 0;
  return uses > 0 && uses === (code.match(/\bfetch\s*\(/g)?.length ?? 0) && /https:\/\//.test(code);
}

/**
 * Opencode nombra las herramientas MCP «servidor_herramienta» («gmail_excubia_create_draft»). Con el id de una
 * integración activa delante, se decide como «mcp__servidor__herramienta» (con su tarjeta); si no, como venía.
 * Sin esto, en «Sin preguntar» una herramienta así pasaba como desconocida, también enviar un correo.
 */
export function integrationToolName(tool: string, ids: string[]): string {
  if (tool.startsWith("mcp__")) return tool;
  const id = [...ids].sort((a, b) => b.length - a.length).find((i) => tool.startsWith(`${i}_`));
  return id ? `mcp__${id}__${tool.slice(id.length + 1)}` : tool;
}
