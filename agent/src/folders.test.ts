import { describe, expect, it } from "vitest";
import { regionFrom, shellFolder } from "./folders.ts";

describe("regionFrom", () => {
  it("da el país en español y el formato regional", () => {
    expect(regionFrom("CO", "es-CO")).toEqual({ pais: "Colombia", formato: "es-CO" });
    expect(regionFrom("ES", "es-ES")).toEqual({ pais: "España", formato: "es-ES" });
  });
  it("se queda con lo que haya y no inventa", () => {
    expect(regionFrom(undefined, "es-419")).toEqual({ pais: undefined, formato: "es-419" });
    expect(regionFrom("??", "raro valor")).toBeUndefined();
  });
});

describe("shellFolder", () => {
  it("resuelve las variables", () => {
    expect(shellFolder("    Desktop    REG_EXPAND_SZ    %USERPROFILE%\\Desktop\r\n", { USERPROFILE: "C:\\Users\\ana" })).toBe("C:\\Users\\ana\\Desktop");
  });
});
