import { describe, expect, it } from "vitest";
import { userText } from "./Markdown";

describe("userText", () => {
  it("separa de la lista la línea que se escribe justo después", () => {
    expect(userText("Haz esto:\n- uno\n- dos\nY avísame")).toBe("Haz esto:\n- uno\n- dos\n\nY avísame");
    expect(userText("1. uno\n2. dos\nfin")).toBe("1. uno\n2. dos\n\nfin");
  });
  it("no toca listas seguidas, sangrías ni texto sin listas", () => {
    expect(userText("- uno\n- dos\n  más de dos")).toBe("- uno\n- dos\n  más de dos");
    expect(userText("hola\nchao")).toBe("hola\nchao");
    expect(userText("- uno\n\nfin")).toBe("- uno\n\nfin");
  });
});
