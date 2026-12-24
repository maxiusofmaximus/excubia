import { describe, expect, it } from "vitest";
import { projectNote, similarNote } from "./cloud.ts";
import { guard } from "./keys.ts";
import { decide } from "./policy.ts";
import { summarize } from "./protocol.ts";

const sb = { id: "supabase_cambios", url: "https://mcp.supabase.com/mcp", headers: { Authorization: "Bearer x" }, lectura: false, libres: ["list_projects"] };
const gh = { id: "github_cambios", url: "https://api.githubcopilot.com/mcp/", headers: {}, lectura: false, libres: [] };
const ref = "abcdefghijklmnopqrst";

describe("cambios en Supabase y GitHub", () => {
  it("cada cambio pide su tarjeta, sin «Siempre»; listar, no", () => {
    const d = (t: string) => decide(t, {}, "D:/p", { mode: "libre", integrations: [sb, gh] });
    expect(d("mcp__supabase_cambios__list_projects").kind).toBe("allow");
    for (const t of ["mcp__supabase_cambios__execute_sql", "mcp__supabase_cambios__create_project", "mcp__github_cambios__issue_write"]) {
      expect(d(t).kind).toBe("ask");
      expect(d(t)).not.toHaveProperty("rule");
    }
  });

  it("la tarjeta enseña el proyecto además del SQL, y avisa si no cabe", () => {
    const input = { project_id: ref, query: "drop table a" };
    expect(summarize(input, 20_000, true)).toBe(`Proyecto: ${ref}\nConsulta: drop table a`);
    expect(summarize({ query: "x".repeat(300) }, 100, true)).toMatch(/^ATENCIÓN/);
  });

  it("antes de crear, dice si ya hay uno parecido", async () => {
    const f = (names: string[]) => (async () => new Response(JSON.stringify(names.map((name) => ({ name }))))) as typeof fetch;
    const g = [{ ...gh, headers: { Authorization: "Bearer x" } }];
    const t = "mcp__github_cambios__create_repository";
    expect(await similarNote(t, { name: "portafolio" }, g, f(["Portafolio-Proyectos", "otra"]))).toBe("Ya tienes uno parecido: «Portafolio-Proyectos».");
    expect(await similarNote(t, { name: "tienda" }, g, f(["otra"]))).toBeUndefined();
    expect(await similarNote(t, { name: "tienda" }, g, (async () => new Response("", { status: 401 })) as typeof fetch)).toContain("No pude comprobar");
    expect(await similarNote("mcp__supabase_cambios__create_project", { name: "Tienda 2" }, [sb], f(["tienda"]))).toContain("«tienda»");
    expect(await similarNote("mcp__github_cambios__issue_write", { name: "x" }, g, f(["x"]))).toBeUndefined();
  });

  it("dice el nombre del proyecto, o que no se pudo comprobar", async () => {
    const f = (async () => new Response(JSON.stringify({ name: "Tienda" }))) as typeof fetch;
    const bad = (async () => new Response("", { status: 404 })) as typeof fetch;
    const t = "mcp__supabase_cambios__execute_sql";
    expect(await projectNote(t, { project_id: ref }, [sb], f)).toBe("Proyecto: «Tienda».");
    expect(await projectNote(t, { project_id: ref }, [sb], bad)).toContain("No pude comprobar");
    expect(await projectNote(t, { project_id: "../x" }, [sb], f)).toContain("No pude comprobar");
    // Conectada con la cuenta: el motor lleva un pase propio y la consulta usa el de verdad.
    let seen = "";
    const spy = (async (_: unknown, o: RequestInit) => { seen = (o.headers as Record<string, string>).authorization; return new Response(JSON.stringify({ name: "Tienda" })); }) as typeof fetch;
    const mine = guard({ ...sb, renueva: true });
    expect(mine.headers.Authorization).not.toBe("Bearer x");
    expect(await projectNote(t, { project_id: ref }, [mine], spy)).toBe("Proyecto: «Tienda».");
    expect(seen).toBe("Bearer x");
    expect(await projectNote("mcp__supabase__execute_sql", { project_id: ref }, [sb], f)).toBeUndefined();
  });
});
