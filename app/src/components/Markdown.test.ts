import { describe, expect, it } from "vitest";
import { isWhatsApp, userText } from "./Markdown";

it("solo el enlace oficial con mensaje se ve como botón de WhatsApp", () => {
  expect(isWhatsApp("https://wa.me/573001234567?text=Hola")).toBe(true);
  expect(isWhatsApp("https://wa.me/?text=Hola")).toBe(true);
  for (const u of [undefined, "https://wa.me.malo.com/57?text=x", "http://wa.me/57?text=x", "https://malo.com/?u=https://wa.me/57?text=x"]) expect(isWhatsApp(u)).toBe(false);
});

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
