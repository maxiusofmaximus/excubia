import { describe, expect, it } from "vitest";
import { engineNote, statusText } from "./Integrations";

describe("estado de una integración", () => {
  it("desactivada o sin saber aún, no dice nada", () => {
    expect(statusText({ activa: false, faltaClave: true, estado: "failed" })).toBeUndefined();
    expect(statusText({ activa: true, faltaClave: false, estado: "pending" })).toBeUndefined();
  });
  it("lo que hace falta hacer, en palabras de la persona", () => {
    expect(statusText({ activa: true, faltaClave: true })).toEqual({ text: expect.stringContaining("Falta tu clave"), bad: true });
    expect(statusText({ activa: true, faltaClave: false, estado: "needs-auth" })?.text).toContain("no aceptó la clave");
    expect(statusText({ activa: true, faltaClave: false, estado: "connected" })).toEqual({ text: "Conectada en el último mensaje.", bad: false });
  });
});

describe("según el motor", () => {
  it("Claude y Opencode las ven todas; ChatGPT solo las que consultan; otro motor, ninguna", () => {
    expect(engineNote("claude")).toBeUndefined();
    expect(engineNote("opencode")).toBeUndefined();
    expect(engineNote("chatgpt")).toBeUndefined();
    expect(engineNote("antigravity")).toBeUndefined();
    expect(engineNote("otro")).toContain("todavía no ve");
  });
});
