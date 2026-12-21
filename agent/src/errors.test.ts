import { describe, expect, it } from "vitest";
import { classifyEngineError, isEngineNotice, quotaBack, retryDelay } from "./errors.ts";

describe("classifyEngineError: el fallo del motor tiene nombre", () => {
  it("errores del asistente del SDK", () => {
    expect(classifyEngineError({ assistantError: "billing_error" }).kind).toBe("sin_cuota");
    expect(classifyEngineError({ assistantError: "authentication_failed" }).kind).toBe("sin_sesion");
    expect(classifyEngineError({ assistantError: "rate_limit" }).kind).toBe("ocupado");
    expect(classifyEngineError({ assistantError: "overloaded" }).kind).toBe("ocupado");
  });

  it("textos de error del bucle o de una excepción", () => {
    expect(classifyEngineError({ text: "Your credit balance is too low" }).kind).toBe("sin_cuota");
    expect(classifyEngineError({ text: "Invalid API key · Please run /login" }).kind).toBe("sin_sesion");
    expect(classifyEngineError({ text: "Reached maximum number of turns (40)" }).kind).toBe("tope");
    expect(classifyEngineError({ text: "algo raro" }).kind).toBe("motor");
  });

  it("siempre dice qué hacer, en español", () => {
    for (const kind of ["billing_error", "authentication_failed", "rate_limit"] as const) {
      const e = classifyEngineError({ assistantError: kind });
      expect(e.titulo).not.toMatch(/terminó sin responder/i);
      expect(e.queHacer.length).toBeGreaterThan(10);
    }
  });
});

describe("clave rechazada por el proveedor", () => {
  it("se dice que la clave no vale, no que falta sesión", () => {
    const e = classifyEngineError({ text: "Authentication required: provider authentication required" });
    expect(e.kind).toBe("sin_sesion");
    expect(e.titulo).toBe("El proveedor rechazó la clave");
    expect(classifyEngineError({ text: "not logged in" }).titulo).toBe("El motor no tiene sesión iniciada");
  });
});

describe("modelo que el motor no acepta", () => {
  it("pide elegir otro modelo", () => {
    const e = classifyEngineError({ text: "The 'nvidia/nvidia/nemotron-3.5' model is not supported when using Codex with a ChatGPT account." });
    expect(e.titulo).toBe("Ese modelo no sirve con este motor");
  });
});

describe("límite de uso con hora", () => {
  it("dice cuándo vuelve", () => {
    const e = classifyEngineError({ text: "You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at 11:47 PM." });
    expect(e.kind).toBe("sin_cuota");
    expect(e.queHacer).toContain("a las 11:47 PM");
  });
});

describe("retryDelay: lo que se arregla esperando no da el trabajo por parado", () => {
  const now = new Date(2026, 11, 16, 14, 0, 0);
  it("saturado: espera cada vez más, hasta 30 minutos entre intentos", () => {
    expect([0, 1, 4, 5, 40].map((a) => retryDelay({ kind: "ocupado" }, a, now)!.ms / 60_000)).toEqual([1, 2, 15, 30, 30]);
  });
  it("sin cuota: hasta la hora que diga el proveedor (+1 min), o cada 30 minutos", () => {
    expect(retryDelay({ kind: "sin_cuota", detalle: "You've hit your usage limit. Try again in 2 hours 5 minutes." }, 0, now)!.ms).toBe((125 + 1) * 60_000);
    expect(retryDelay({ kind: "sin_cuota", detalle: "Your credit balance is too low" }, 3, now)!.ms).toBe(30 * 60_000);
  });
  it("errores de verdad no se reintentan solos", () => {
    for (const kind of ["sin_sesion", "motor", "tope"] as const) expect(retryDelay({ kind }, 0, now)).toBeNull();
  });
  it("lee la hora de vuelta en los formatos de los proveedores", () => {
    const at = (h: number, m = 0, plusDay = 0) => new Date(2026, 11, 16 + plusDay, h, m).getTime();
    expect(quotaBack("Try again at 3:45 PM.", now)).toBe(at(15, 45));
    expect(quotaBack("You've hit your limit · resets 9am (America/Bogota)", now)).toBe(at(9, 0, 1));
    expect(quotaBack("Claude AI usage limit reached|1734567890", now)).toBe(1734567890_000);
    expect(quotaBack("try again in 45 minutes", now)).toBe(now.getTime() + 45 * 60_000);
    expect(quotaBack("insufficient balance", now)).toBeUndefined();
  });
  it("«hit your limit» es falta de cuota", () => {
    expect(classifyEngineError({ text: "You've hit your limit · resets 3pm" }).kind).toBe("sin_cuota");
  });
});

describe("isEngineNotice", () => {
  it("reconoce los avisos de sesión del motor, no lo que escribe Alfred", () => {
    expect(isEngineNotice("Not logged in · Please run /login")).toBe(true);
    expect(isEngineNotice("Invalid API key · Fix external API key")).toBe(true);
    expect(isEngineNotice("Para usar Claude, not logged in no es un error tuyo.\nOtra línea")).toBe(false);
    expect(isEngineNotice("Hola, puedo ayudarte con tu correo.")).toBe(false);
  });
});
