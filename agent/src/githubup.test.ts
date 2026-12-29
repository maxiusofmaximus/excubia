import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { callGithubUp, filesToUpload, githubCard } from "./githubup.ts";
import { decide } from "./policy.ts";

function web(extra: Record<string, string | Buffer> = {}): string {
  const d = mkdtempSync(path.join(os.tmpdir(), "excubia-subir-"));
  const all: Record<string, string | Buffer> = { "index.html": "<h1>ñ</h1>", "css/a.css": "a{}", ".nojekyll": "", ".github/workflows/p.yml": "on: push", "node_modules/x/i.js": "x", ".git/config": "x", "logo.png": Buffer.from([0x89, 0, 0xff]), ...extra };
  for (const [k, v] of Object.entries(all)) { mkdirSync(path.dirname(path.join(d, k)), { recursive: true }); writeFileSync(path.join(d, k), v); }
  return d;
}
const rels = (d: string, only?: string[]) => filesToUpload(d, only).map((f) => f.rel).sort();

/** GitHub de mentira: apunta lo que se le pide. */
function fake(empty = false) {
  const calls: Array<{ m: string; u: string; b: any }> = [];
  let vacio = empty;
  const f = (async (url: string, init: any) => {
    const m = init.method, u = String(url).replace("https://api.github.com/repos/yo/web", ""), b = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ m, u, b });
    const j = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
    if (u === "") return j({ default_branch: "main" });
    if (u.startsWith("/git/ref/")) return vacio ? j({ message: "Git Repository is empty." }, 409) : j({ object: { sha: "c0" } });
    if (u.startsWith("/contents/")) { vacio = false; return j({}, 201); }
    if (u === "/git/commits/c0") return j({ tree: { sha: "t0" } });
    if (u === "/git/blobs") return j({ sha: "b1" }, 201);
    if (u === "/git/trees") return j({ sha: "t1" }, 201);
    if (u === "/git/commits") return j({ sha: "c1234567890" }, 201);
    if (u === "/pages") return m === "POST" ? j({ message: "ya" }, 409) : m === "PUT" ? new Response(null, { status: 204 }) : j({ html_url: "https://yo.github.io/web/" });
    return j({});
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe("subir archivos del PC a GitHub", () => {
  it("lleva la carpeta sin .git, node_modules ni lo que dice .gitignore", () => {
    const d = web({ ".gitignore": "*.log\n/dist/\n!deja.log\n", "a.log": "x", "deja.log": "x", "dist/x.js": "x", "sub/dist/y.js": "y" });
    expect(rels(d)).toEqual([".github/workflows/p.yml", ".gitignore", ".nojekyll", "css/a.css", "deja.log", "index.html", "logo.png", "sub/dist/y.js"]);
    expect(rels(d, ["css\\a.css"])).toEqual(["css/a.css"]);
    expect(() => rels(d, ["a.log"])).toThrow(/a\.log/);
  });

  it("con una clave dentro no sube nada", () => {
    expect(() => rels(web({ ".env": "X=1" }))).toThrow(/claves en \.env/);
    expect(() => rels(web({ "js/c.js": `const k="ghp_${"a".repeat(36)}"` }))).toThrow(/js\/c\.js/);
    expect(rels(web({ ".gitignore": ".env\n", ".env": "X=1" }))).not.toContain(".env");
  });

  it("un solo commit, sin forzar, con el binario aparte", async () => {
    const { f, calls } = fake();
    const out = await callGithubUp("subir_archivos", { origen: web(), owner: "yo", repo: "web", message: "Web" }, "t", f);
    expect(out).toContain("Subidos 5 archivos");
    const tree = calls.find((c) => c.u === "/git/trees")!.b;
    expect(tree.base_tree).toBe("t0");
    expect(tree.tree.find((x: any) => x.path === "index.html").content).toBe("<h1>ñ</h1>");
    expect(tree.tree.find((x: any) => x.path === "logo.png").sha).toBe("b1");
    expect(calls.filter((c) => c.u === "/git/commits").length).toBe(1);
    expect(calls.at(-1)).toMatchObject({ m: "PATCH", b: { force: false } });
  });

  it("un repositorio vacío se inicia con el primer archivo", async () => {
    const { f, calls } = fake(true);
    await callGithubUp("subir_archivos", { origen: web(), owner: "yo", repo: "web", message: "Web" }, "t", f);
    expect(calls.filter((c) => c.u.startsWith("/contents/")).length).toBe(1);
  });

  it("Pages: si ya estaba, cambia el modo y da la dirección", async () => {
    const { f, calls } = fake();
    expect(await callGithubUp("activar_pages", { owner: "yo", repo: "web", tipo: "workflow" }, "t", f)).toContain("https://yo.github.io/web/");
    expect(calls.map((c) => c.m)).toEqual(["POST", "PUT", "GET"]);
    await expect(callGithubUp("activar_pages", { owner: "../x", repo: "web", tipo: "rama" }, "t", f)).rejects.toThrow();
  });

  it("la tarjeta enseña los archivos y nunca ofrece «Siempre»", () => {
    const tool = "mcp__github_excubia__subir_archivos";
    expect(String(githubCard(tool, { origen: web() }).archivos)).toMatch(/^5 \(1 KB\): .*index\.html/);
    for (const t of [tool, "mcp__github_excubia__activar_pages"]) {
      const d = decide(t, { origen: "C:\\web" }, "C:\\web", { integrations: [{ id: "github_excubia", lectura: false, libres: [] }] } as any) as any;
      expect(d.kind).toBe("ask");
      expect(d.rule).toBeUndefined();
      expect(d.reason).toMatch(/GitHub/);
    }
  });
});
