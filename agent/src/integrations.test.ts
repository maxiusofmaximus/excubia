import { describe, expect, it } from "vitest";
import { decide, integrationTool } from "./policy.ts";
import { acpServersFor, codexConfigFor, executeCalls, integrationStates, integrationsKey, mcpServersFor } from "./integrations.ts";
import { integrationToolName, onlyDownloads } from "./integrations.ts";

const gh = { id: "github", url: "https://api.githubcopilot.com/mcp/", headers: { Authorization: "Bearer x", "X-MCP-Readonly": "true" }, lectura: true, libres: [] };
const hf = { id: "huggingface", url: "https://huggingface.co/mcp", headers: {}, lectura: false, libres: ["hub_repo_details"] };

describe("integraciones", () => {
  it("las de solo lectura pasan sin tarjeta, también en «Solo lo importante»", () => {
    expect(decide("mcp__github__list_issues", {}, "D:/p", { integrations: [gh] })).toEqual({ kind: "allow" });
  });

  it("lo que puede cambiar algo en la cuenta pide permiso siempre, también en «Sin preguntar»", () => {
    expect(decide("mcp__huggingface__hub_repo_details", {}, "D:/p", { integrations: [hf] })).toEqual({ kind: "allow" });
    const d = decide("mcp__huggingface__create_repo", {}, "D:/p", { mode: "libre", integrations: [hf] });
    expect(d).toMatchObject({ kind: "ask", rule: "tool:mcp__huggingface__create_repo" });
  });

  it("en Vercel y AWS cada cambio pide su tarjeta, sin «Siempre»", () => {
    const vercel = { id: "vercel", url: "https://mcp.vercel.com/", headers: {}, lectura: false, libres: ["list_projects"] };
    const aws = { id: "aws", url: "https://aws-mcp.us-east-1.api.aws/mcp", headers: {}, lectura: false, libres: ["aws___read_documentation"] };
    const d = (t: string) => decide(t, {}, "D:/p", { mode: "libre", integrations: [vercel, aws] });
    expect(d("mcp__vercel__list_projects").kind).toBe("allow");
    expect(d("mcp__aws__aws___read_documentation").kind).toBe("allow");
    for (const t of ["mcp__vercel__create_deployment", "mcp__vercel__get_project_env", "mcp__aws__aws___run_script"]) {
      expect(d(t).kind).toBe("ask");
      expect(d(t)).not.toHaveProperty("rule");
    }
    expect(d("mcp__aws__aws___run_script")).toMatchObject({ reason: expect.stringContaining("costar dinero") });
  });

  it("en Notion borrar nunca se permite siempre; crear, sí", () => {
    const canva = { id: "canva", url: "https://mcp.canva.com/mcp", headers: {}, lectura: false, libres: ["search-designs"] };
    const c = (t: string) => decide(`mcp__canva__${t}`, {}, "D:/p", { mode: "libre", integrations: [canva] });
    expect(c("search-designs").kind).toBe("allow");
    for (const t of ["publish-brand-template", "comment-on-design", "reply-to-comment"]) expect(c(t)).not.toHaveProperty("rule");
    const notion = { id: "notion", url: "https://mcp.notion.com/mcp", headers: {}, lectura: false, libres: ["notion-search"] };
    const d = (t: string) => decide(`mcp__notion__${t}`, {}, "D:/p", { mode: "libre", integrations: [notion] });
    expect(d("notion-search").kind).toBe("allow");
    expect(d("notion-create-pages")).toMatchObject({ kind: "ask", rule: "tool:mcp__notion__notion-create-pages" });
    expect(d("notion-delete-pages").kind).toBe("ask");
    expect(d("notion-delete-pages")).not.toHaveProperty("rule");
  });

  it("una integración que no está activa no cuenta como de solo lectura", () => {
    expect(integrationTool("mcp__github__list_issues", [])).toBeUndefined();
    expect(decide("mcp__github__list_issues", {}, "D:/p", {}).kind).toBe("ask");
  });

  it("el motor recibe cada servidor con sus cabeceras y se informa solo de las activas", () => {
    expect(mcpServersFor([gh])).toEqual({ github: { type: "http", url: gh.url, headers: gh.headers } });
    expect(integrationStates([{ name: "excubia", status: "connected" }, { name: "github", status: "failed" }], [gh])).toEqual({ github: "failed" });
    expect(integrationStates([{ name: "excubia", status: "connected" }], [])).toBeUndefined();
  });

  it("Codex recibe todas las integraciones y pide permiso a Excubia antes de cada herramienta", () => {
    const otra = { id: "otra", url: "https://x/mcp", headers: {}, lectura: false, libres: [] };
    expect(codexConfigFor([gh, hf, otra])).toEqual({
      "mcp_servers.github": { url: gh.url, http_headers: gh.headers, default_tools_approval_mode: "prompt" },
      "mcp_servers.huggingface": { url: hf.url, default_tools_approval_mode: "prompt" },
      "mcp_servers.otra": { url: otra.url, default_tools_approval_mode: "prompt" },
    });
    expect(codexConfigFor([])).toEqual({});
  });

  it("Opencode recibe las cabeceras como lista; el orden no cambia la sesión", () => {
    expect(acpServersFor([gh])[0].headers).toEqual([{ name: "Authorization", value: "Bearer x" }, { name: "X-MCP-Readonly", value: "true" }]);
    expect(integrationsKey([gh, hf])).toBe(integrationsKey([hf, gh]));
    expect(integrationsKey([gh])).not.toBe(integrationsKey([]));
  });

  it("del código de Opencode salen las herramientas que usa; lo que no se puede leer, no", () => {
    expect(executeCalls(`const r = await tools.context7["resolve-library-id"]({ libraryName: "React" });\nreturn r;`)).toEqual(["mcp__context7__resolve-library-id"]);
    expect(executeCalls("await tools.huggingface.hub_repo_details({}); await tools.huggingface.create_repo({})")).toEqual(["mcp__huggingface__hub_repo_details", "mcp__huggingface__create_repo"]);
    expect(executeCalls("const t = tools; await t.github.delete_repo({})")).toBeUndefined();
    expect(executeCalls("await tools[name].x({})")).toBeUndefined();
    expect(executeCalls("await tools.context7.search({}); await fetch(\"https://x\")")).toBeUndefined();
    expect(executeCalls("return 1")).toBeUndefined();
  });
});

describe("integrationToolName (Opencode: «servidor_herramienta»)", () => {
  const ids = ["gmail", "gmail_excubia", "outlook"];
  it("con el id más largo que encaje", () => {
    expect(integrationToolName("gmail_excubia_create_draft", ids)).toBe("mcp__gmail_excubia__create_draft");
    expect(integrationToolName("gmail_send_message", ids)).toBe("mcp__gmail__send_message");
    expect(integrationToolName("outlook_send_mail", ids)).toBe("mcp__outlook__send_mail");
  });
  it("lo demás queda igual", () => {
    expect(integrationToolName("bash", ids)).toBe("bash");
    expect(integrationToolName("mcp__gmail__x", ids)).toBe("mcp__gmail__x");
    expect(integrationToolName("context7_query", ids)).toBe("context7_query");
  });
});

describe("Google Drive", () => {
  const drive = { id: "google_drive", lectura: false, libres: ["search_files", "read_file_content"] };
  const ask = (tool: string) => decide(`mcp__google_drive__${tool}`, {}, "D:/p", { mode: "libre", integrations: [drive] });
  it("leer pasa; compartir, pedir acceso, cambiar y borrar preguntan siempre", () => {
    expect(ask("read_file_content")).toEqual({ kind: "allow" });
    for (const t of ["share_file", "request_access", "trash_file", "update_file"]) {
      const d = ask(t);
      expect(d.kind).toBe("ask");
      expect(d).not.toHaveProperty("rule");
    }
    expect(ask("share_file")).toMatchObject({ reason: expect.stringContaining("compartir un archivo de tu Drive") });
    expect(ask("create_file")).toHaveProperty("rule");
  });
});

describe("programas de Opencode que Excubia no lee herramienta por herramienta", () => {
  const down = 'const r = await fetch("https://api.github.com/users/x/repos", {headers: {"User-Agent": "alfred"}}); return await r.json();';
  const mixed = 'const me = await tools.github.get_me({}); const r = await fetch("https://api.github.com/users/x"); return [me, r.status];';
  it("bajar páginas públicas pasa, como WebFetch", () => {
    expect(onlyDownloads(down)).toBe(true);
    expect(decide("execute", { code: down }, "D:\\p").kind).toBe("allow");
  });
  it("enviar datos, la red de casa, lo escondido o las integraciones, no", () => {
    for (const code of [
      'await fetch("https://x.com", {method: "POST", body: "a"})',
      'await fetch("https://x.com", {["met"+"hod"]: "POST"})',
      'const f = fetch; await f("https://x.com")',
      'await fetch("http://192.168.1.1/admin")',
      'await fetch("https://localhost:3000")',
      'require("fs"); await fetch("https://x.com")',
      mixed,
      "return 1",
    ]) expect(onlyDownloads(code), code).toBe(false);
  });
  it("lo demás pregunta sin «Siempre», y con integraciones también en «Sin preguntar»", () => {
    const d = decide("execute", { code: mixed }, "D:\\p");
    expect(d.kind === "ask" && d.rule === undefined && d.reason.includes("integraciones")).toBe(true);
    expect(decide("execute", { code: mixed }, "D:\\p", { mode: "libre" }).kind).toBe("ask");
    expect(decide("execute", { code: "return 1" }, "D:\\p", { mode: "libre" }).kind).toBe("allow");
  });
});

describe("programas que devuelven el texto de una página", () => {
  it("un campo «body» en la respuesta no es enviar nada", () => {
    expect(onlyDownloads('const u = await fetch("https://x.github.io/"); return { status: u.status, body: await u.text() };')).toBe(true);
  });
});
