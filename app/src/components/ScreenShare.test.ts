import { describe, expect, it } from "vitest";
import { shareText } from "./ScreenShare";

describe("ver la pantalla en el móvil", () => {
  it("dice si está apagado, encendido o quién mira", () => {
    expect(shareText({ on: false, watcher: null })).toMatch(/^Apagado.*no tocar nada.*No se graba/);
    expect(shareText({ on: true, watcher: null })).toMatch(/^Encendido.*aviso/);
    expect(shareText({ on: true, watcher: "Pixel" })).toBe("Pixel está viendo tu pantalla ahora.");
  });
});
