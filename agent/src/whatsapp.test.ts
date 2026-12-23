import { describe, expect, it } from "vitest";
import { localIntegrations, SERVICES } from "./local.ts";
import { decide } from "./policy.ts";
import { callWhatsapp, whatsappLink } from "./whatsapp.ts";

describe("WhatsApp por enlace", () => {
  it("el texto llega entero, con acentos, saltos, emojis y paréntesis", () => {
    const t = "¡Hola, Ana! (mañana)\n50% & 'listo' #1 🎉";
    const u = whatsappLink(t, "+57 300 123-4567");
    expect(u).toMatch(/^https:\/\/wa\.me\/573001234567\?text=[^()\s]+$/);
    expect(new URL(u).searchParams.get("text")).toBe(t);
    expect(whatsappLink("Hola", "0057 (300) 1234567")).toContain("/573001234567?");
  });

  it("sin número elige la persona; un número sin país no se adivina", () => {
    expect(whatsappLink("Hola")).toBe("https://wa.me/?text=Hola");
    for (const n of ["3001234567", "+57", "+57300abc4567", "Ana"]) expect(() => whatsappLink("Hola", n)).toThrow(/código de país/);
  });

  it("vacío o demasiado largo se dice", () => {
    expect(() => whatsappLink("  ")).toThrow(/Falta el texto/);
    expect(() => whatsappLink("ñ".repeat(400))).toThrow(/demasiado largo/);
  });

  it("dice que no se ha enviado, y todos los motores la tienen sin tarjeta", async () => {
    expect(await callWhatsapp("whatsapp_preparar", { texto: "Hola", para: "+573001234567" })).toMatch(/NO se ha enviado[\s\S]*\[Abrir WhatsApp para \+573001234567\]\(https:\/\/wa\.me\/573001234567\?text=Hola\)/);
    expect(SERVICES.whatsapp.needsToken).toBe(false);
    for (const motor of ["claude", "opencode", "antigravity", "chatgpt"]) {
      const integrations = await localIntegrations([], "c1", motor);
      expect(decide("mcp__whatsapp__whatsapp_preparar", { texto: "Hola" }, "C:/x", { integrations })).toEqual({ kind: "allow" });
    }
  });
});
