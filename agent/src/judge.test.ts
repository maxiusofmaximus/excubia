import { describe, expect, it } from "vitest";
import { judgeEngine, judgePrompt, parseVerdict, verdictNote } from "./judge.ts";

describe("el juez", () => {
  it("es siempre de otra familia que el motor que trabajó", () => {
    expect(judgeEngine("claude")).toBe("chatgpt");
    expect(judgeEngine(undefined)).toBe("chatgpt");
    expect(judgeEngine("opencode")).toBe("chatgpt");
    expect(judgeEngine("chatgpt")).toBe("claude");
  });

  it("lee el veredicto y el porqué", () => {
    expect(parseVerdict("VEREDICTO: revisar\nFalta la prueba de cuenta 0 en calc.test.js.")).toEqual({ veredicto: "revisar", resumen: "Falta la prueba de cuenta 0 en calc.test.js." });
    expect(parseVerdict("**VEREDICTO:** Bien\nHace lo pedido.").veredicto).toBe("bien");
  });

  it("sin veredicto claro, mejor mirar que fiarse", () => {
    expect(parseVerdict("No pude ver los cambios.").veredicto).toBe("revisar");
  });

  it("le da lo pedido, lo respondido y las pruebas", () => {
    const p = judgePrompt({ request: "Calculadora en pesos", reply: "Hecho", check: { command: "pnpm test", ok: false, output: "1 failed" } });
    expect(p).toContain("«Calculadora en pesos»");
    expect(p).toContain("FALLAN");
    expect(p).toContain("SOLO LECTURA");
  });
});

describe("el juez, lo que no es juicio", () => {
  it("lo que dice antes del veredicto no entra en el resumen", () => {
    expect(parseVerdict("Voy a revisar los cambios.\n\nVEREDICTO: bien\nHace lo pedido.").resumen).toBe("Hace lo pedido.");
    expect(parseVerdict("VEREDICTO: revisar — falta la prueba de 0").resumen).toBe("falta la prueba de 0");
  });
});

describe("verdictNote", () => {
  it("lo que no está bien llega a Alfred en su turno siguiente; lo que está bien, nada", () => {
    const n = verdictNote("ChatGPT", { veredicto: "mal", resumen: "Playwright ya está en node_modules." })!;
    expect(n).toContain("«mal»");
    expect(n).toContain("Playwright ya está en node_modules.");
    expect(n).toMatch(/corrige lo que sea cierto/);
    expect(verdictNote("ChatGPT", { veredicto: "bien", resumen: "Todo correcto." })).toBeUndefined();
  });
});
