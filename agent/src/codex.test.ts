import { describe, expect, it } from "vitest";
import { mcpApprovalCall, isFinalError, mcpState } from "./codex.ts";
import { decide } from "./policy.ts";

describe("permiso de Codex para una herramienta de integración", () => {
  const p = (meta: unknown) => ({ threadId: "t", turnId: "u", serverName: "gmail_excubia", mode: "form", message: "Allow?", requestedSchema: { type: "object", properties: {} }, _meta: meta });

  it("saca la herramienta y sus argumentos", () => {
    expect(mcpApprovalCall(p({ codex_approval_kind: "mcp_tool_call", tool_name: "create_draft", tool_params: { to: "a@b.co", body: "hola" } }))).toEqual({
      tool: "mcp__gmail_excubia__create_draft",
      input: { to: "a@b.co", body: "hola" },
    });
  });

  it("sin argumentos, objeto vacío; otras peticiones, nada", () => {
    expect(mcpApprovalCall(p({ codex_approval_kind: "mcp_tool_call", tool_name: "search_mail" }))?.input).toEqual({});
    expect(mcpApprovalCall(p({ codex_approval_kind: "browser_auth" }))).toBeUndefined();
    expect(mcpApprovalCall(p(undefined))).toBeUndefined();
  });

  it("pasa por la misma política: leer va solo, crear un borrador saca tarjeta", () => {
    const integrations = [{ id: "gmail_excubia", url: "x", headers: {}, lectura: false, libres: ["search_mail", "check_message", "download_attachment"] }];
    const read = mcpApprovalCall(p({ codex_approval_kind: "mcp_tool_call", tool_name: "search_mail", tool_params: { query: "in:spam" } }))!;
    const draft = mcpApprovalCall(p({ codex_approval_kind: "mcp_tool_call", tool_name: "create_draft", tool_params: { to: "a@b.co" } }))!;
    expect(decide(read.tool, read.input, "C:/x", { integrations })).toEqual({ kind: "allow" });
    expect(decide(draft.tool, draft.input, "C:/x", { mode: "libre", integrations }).kind).toBe("ask");
  });
});

describe("los avisos de error de Codex", () => {
  it("no cortan el turno cuando Codex va a reintentar («Reconnecting… 2/5»)", () => {
    expect(isFinalError({ willRetry: true })).toBe(false);
    expect(isFinalError({ willRetry: false })).toBe(true);
    expect(isFinalError({})).toBe(true);
  });
});

describe("estado de las integraciones con Codex", () => {
  it("traduce el arranque de cada servidor", () => {
    expect(mcpState({ name: "github", status: "ready" })).toEqual({ name: "github", status: "connected" });
    expect(mcpState({ name: "github", status: "failed", failureReason: null })).toEqual({ name: "github", status: "failed" });
    expect(mcpState({ name: "github", status: "failed", failureReason: "reauthenticationRequired" })).toEqual({ name: "github", status: "needs-auth" });
    expect(mcpState({ name: "github", status: "starting" })).toBeUndefined();
  });
});
