import { describe, expect, it } from "vitest";
import { decide, integrationTool } from "./policy.ts";
import { acpServersFor, codexConfigFor, executeCalls, integrationStates, integrationsKey, mcpServersFor } from "./integrations.ts";
import { integrationToolName } from "./integrations.ts";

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

  it("una integración que no está activa no cuenta como de solo lectura", () => {
    expect(integrationTool("mcp__github__list_issues", [])).toBeUndefined();
    expect(decide("mcp__github__list_issues", {}, "D:/p", {}).kind).toBe("ask");
  });

  it("el motor recibe cada servidor con sus cabeceras y se informa solo de las activas", () => {
    expect(mcpServersFor([gh])).toEqual({ github: { type: "http", url: gh.url, headers: gh.headers } });
    expect(integrationStates([{ name: "excubia", status: "connected" }, { name: "github", status: "failed" }], [gh])).toEqual({ github: "failed" });
    expect(integrationStates([{ name: "excubia", status: "connected" }], [])).toBeUndefined();
  });

  it("Codex solo recibe lo que lee: Hugging Face con sus herramientas libres, y nada si no tiene", () => {
    const c7 = { id: "context7", url: "https://mcp.context7.com/mcp", headers: {}, lectura: true, libres: [] };
    const otra = { id: "otra", url: "https://x/mcp", headers: {}, lectura: false, libres: [] };
    expect(codexConfigFor([gh, hf, c7, otra])).toEqual({
      "mcp_servers.github": { url: gh.url, http_headers: gh.headers },
      "mcp_servers.huggingface": { url: hf.url, enabled_tools: ["hub_repo_details"] },
      "mcp_servers.context7": { url: c7.url },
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
