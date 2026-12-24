// La tarjeta de un cambio en Supabase dice el nombre del proyecto: su identificador solo no le dice nada a la persona.
import { authorization } from "./keys.ts";
import type { Integration } from "./protocol.ts";

export async function projectNote(toolName: string, input: Record<string, unknown>, list: Integration[] = [], f: typeof fetch = fetch): Promise<string | undefined> {
  if (!toolName.startsWith("mcp__supabase_cambios__") || typeof input.project_id !== "string") return undefined;
  const unknown = "No pude comprobar el nombre del proyecto: mira bien su identificador.";
  const auth = await authorization("supabase_cambios", list);
  if (!auth || !/^[a-z0-9]{10,40}$/.test(input.project_id)) return unknown;
  try {
    const r = await f(`https://api.supabase.com/v1/projects/${input.project_id}`, { headers: { authorization: auth }, signal: AbortSignal.timeout(5000) });
    const name = r.ok ? ((await r.json()) as { name?: unknown }).name : undefined;
    return typeof name === "string" && name ? `Proyecto: «${name}».` : unknown;
  } catch {
    return unknown;
  }
}
