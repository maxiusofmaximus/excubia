import { describe, expect, it } from "vitest";
import { placeText, whenText } from "./Installed";

describe("lo que Alfred instaló", () => {
  it("dice dónde quedó en palabras", () => {
    expect(placeText({ donde: "sistema", gestor: "winget" })).toBe("para todo el PC");
    expect(placeText({ donde: "usuario", gestor: "PowerShell" })).toBe("solo para tu usuario");
    expect(placeText({ donde: "fuera", gestor: "npm" })).toMatch(/se va al borrar esa carpeta/);
  });
  it("una fecha mala se muestra tal cual", () => {
    expect(whenText("no-fecha")).toBe("no-fecha");
    expect(whenText("2026-12-21T18:05:00Z")).toMatch(/2026/);
  });
});
