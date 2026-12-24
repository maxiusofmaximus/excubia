import { describe, expect, it } from "vitest";
import { accountLabel, keyProblem } from "./Engines";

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

it("dos cuentas con el mismo nombre se distinguen, y el número no cambia al elegir otra", () => {
  const a = { id: "a", service: "opencode", name: "OpenCode", label: "Personal", active: true };
  const b = { ...a, id: "b", active: false };
  expect([accountLabel(a, [a, b]), accountLabel(b, [b, a])]).toEqual(["OpenCode: Personal (1)", "OpenCode: Personal (2)"]);
  expect(accountLabel(a, [a, { ...b, label: "Trabajo" }])).toBe("OpenCode: Personal");
});
