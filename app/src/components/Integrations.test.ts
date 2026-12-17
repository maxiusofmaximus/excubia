import { describe, expect, it } from "vitest";
import { statusText } from "./Integrations";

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
