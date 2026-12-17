import { describe, expect, it } from "vitest";
import { quotaWaitText, waitingSteps } from "./Waiting";

describe("espera de cuota", () => {
  it("dice a qué hora sigue y cuánto falta, sin hablar de error", () => {
    const now = new Date(2026, 11, 16, 14, 0, 0).getTime();
    const t = quotaWaitText({ porque: "El motor llegó a su límite de uso", hasta: now + (2 * 3600 + 5 * 60) * 1000, intento: 1 }, now);
    expect(t.title).toBe("El motor llegó a su límite de uso: Alfred espera y seguirá solo");
    expect(t.when).toMatch(/16:05/);
    expect(t.when).toContain("faltan 2 h 5 min");
    expect(quotaWaitText({ porque: "x", hasta: now + 90_000, intento: 2 }, now).when).toContain("faltan 2 min");
  });
  it("un modelo lento no se presenta como atascado", () => {
    const note = waitingSteps(true, 600)[2].note ?? "";
    expect(note).toContain("sigue esperando");
    expect(note).not.toMatch(/Parar|atasc/);
  });
});
