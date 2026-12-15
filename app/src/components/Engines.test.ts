import { describe, expect, it } from "vitest";
import { keyProblem } from "./Engines";

describe("keyProblem", () => {
  it("avisa si lo pegado es otro texto", () => {
    expect(keyProblem("nvidia", "Quiero una app web para\ngestionar citas")).toMatch(/no parece una clave/);
  });
  it("pide el prefijo del proveedor", () => {
    expect(keyProblem("nvidia", "abcdefgh1234")).toMatch(/nvapi-/);
  });
  it("acepta una clave bien pegada, con espacios a los lados", () => {
    expect(keyProblem("nvidia", "  nvapi-abcdefgh1234 ")).toBe("");
    expect(keyProblem("otro", "tok_1234567890")).toBe("");
  });
});
