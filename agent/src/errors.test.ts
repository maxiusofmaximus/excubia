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
