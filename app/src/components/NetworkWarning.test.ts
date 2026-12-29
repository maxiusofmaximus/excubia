import { describe, expect, it } from "vitest";
import { networkWarning, shouldAsk } from "./NetworkWarning";

describe("cuándo se pregunta a Windows por las redes", () => {
  it("nunca sin celular emparejado ni con la ventana oculta, y sin repetir a cada rato", () => {
    expect(shouldAsk(0, false, false, Infinity)).toBe(false);
    expect(shouldAsk(1, true, false, Infinity)).toBe(false);
    expect(shouldAsk(1, false, false, 60_000)).toBe(false);
    expect(shouldAsk(1, false, false, 300_000)).toBe(true);
    expect(shouldAsk(1, false, true, 60_000)).toBe(true);
  });
});

describe("aviso de red pública", () => {
  it("avisa solo si hay celular emparejado y alguna red pública", () => {
    expect(networkWarning(1, ["FAAO.2.4-5G"])).toContain("«FAAO.2.4-5G» como pública");
    expect(networkWarning(0, ["FAAO.2.4-5G"])).toBeUndefined();
    expect(networkWarning(1, [])).toBeUndefined();
  });
});
