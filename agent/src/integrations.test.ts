import { describe, expect, it } from "vitest";
import { decide, integrationTool } from "./policy.ts";
import { integrationStates, mcpServersFor } from "./integrations.ts";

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
});
