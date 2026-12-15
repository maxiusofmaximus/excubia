import { describe, expect, it } from "vitest";
import { classifyEngineError } from "./errors.ts";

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
