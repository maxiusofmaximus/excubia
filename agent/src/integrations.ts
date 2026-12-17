// Las integraciones activas (servidores MCP oficiales) para el motor Claude, y cómo quedó cada una.
import type { Integration } from "./protocol.ts";

/** Los servidores MCP remotos, con sus cabeceras (la clave va aquí y en ningún otro sitio). */
export function mcpServersFor(list: Integration[] = []): Record<string, { type: "http"; url: string; headers: Record<string, string> }> {
  return Object.fromEntries(list.map((i) => [i.id, { type: "http" as const, url: i.url, headers: i.headers }]));
}

/** El estado de cada integración activa según el motor; sin integraciones, nada. */
export function integrationStates(servers: ReadonlyArray<{ name: string; status: string }> = [], list: Integration[] = []): Record<string, string> | undefined {
  const ids = new Set(list.map((i) => i.id));
  const out = Object.fromEntries(servers.filter((s) => ids.has(s.name)).map((s) => [s.name, s.status]));
  return Object.keys(out).length ? out : undefined;
}
