import { describe, expect, it } from "vitest";
import { networkWarning } from "./NetworkWarning";

describe("aviso de red pública", () => {
  it("avisa solo si hay celular emparejado y alguna red pública", () => {
    expect(networkWarning(1, ["FAAO.2.4-5G"])).toContain("«FAAO.2.4-5G» como pública");
    expect(networkWarning(0, ["FAAO.2.4-5G"])).toBeUndefined();
    expect(networkWarning(1, [])).toBeUndefined();
  });
});
