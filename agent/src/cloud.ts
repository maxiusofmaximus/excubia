// La tarjeta de un cambio en Supabase dice el nombre del proyecto: su identificador solo no le dice nada a la persona.
import { authorization } from "./keys.ts";
import type { Integration } from "./protocol.ts";

const plain = (s: string) => s.toLowerCase().normalize("NFD").replace(/[^a-z0-9]/g, "");

/** Antes de crear un repositorio o un proyecto: si ya hay uno que se llama igual o parecido, la tarjeta lo dice. */
export async function similarNote(toolName: string, input: Record<string, unknown>, list: Integration[] = [], f: typeof fetch = fetch): Promise<string | undefined> {
  const github = toolName === "mcp__github_cambios__create_repository";
  if ((!github && toolName !== "mcp__supabase_cambios__create_project") || typeof input.name !== "string") return undefined;
  const unknown = "No pude comprobar si ya tienes uno parecido.";
  const id = github ? "github_cambios" : "supabase_cambios";
  const auth = await authorization(id, list);
  if (!auth) return unknown;
  const org = typeof input.organization === "string" ? input.organization : "";
  if (org && !/^[\w.-]+$/.test(org)) return unknown;
  const url = github ? `https://api.github.com/${org ? `orgs/${org}` : "user"}/repos?per_page=100&sort=updated` : "https://api.supabase.com/v1/projects";
  try {
    const r = await f(url, { headers: { authorization: auth, "user-agent": "desktop-client" }, signal: AbortSignal.timeout(5000) });
    const all = r.ok ? ((await r.json()) as Array<{ name?: unknown }>) : undefined;
    if (!Array.isArray(all)) return unknown;
    const name = plain(input.name);
    const like = all.map((x) => String(x.name ?? "")).filter((n) => {
      const p = plain(n);
      return p.length > 2 && name.length > 2 && (p.includes(name) || name.includes(p));
    });
    return like.length ? `Ya tienes ${like.length === 1 ? "uno parecido" : "parecidos"}: ${like.slice(0, 4).map((n) => `«${n}»`).join(", ")}.` : undefined;
  } catch {
    return unknown;
  }
}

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
