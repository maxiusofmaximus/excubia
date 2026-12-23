import { describe, expect, it } from "vitest";
import { judgeEngines, judgePrompt, restUntil, parseVerdict, verdictNote } from "./judge.ts";

describe("el juez", () => {
  it("es siempre otro motor que el que trabajó, con relevo si el primero no puede", () => {
    expect(judgeEngines("claude")).toEqual(["chatgpt", "antigravity", "opencode"]);
    expect(judgeEngines(undefined)).toEqual(["chatgpt", "antigravity", "opencode"]);
    expect(judgeEngines("opencode")).toEqual(["chatgpt", "claude", "antigravity"]);
    expect(judgeEngines("chatgpt")).toEqual(["claude", "antigravity", "opencode"]);
    expect(judgeEngines("antigravity")).toEqual(["chatgpt", "claude", "opencode"]);
  });

  it("no vuelve a pedir juicio a un motor sin cuota hasta su hora", () => {
    const now = new Date(2026, 11, 21, 21, 50);
    expect(new Date(restUntil("10:07 PM", now)).getHours()).toBe(22);
    expect(new Date(restUntil("10:07 PM", now)).getDate()).toBe(21);
    expect(new Date(restUntil("9:00 PM", now)).getDate()).toBe(22);
    expect(new Date(restUntil("12:30 AM", now)).getHours()).toBe(0);
    expect(restUntil(undefined, now)).toBe(now.getTime() + 30 * 60_000);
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

describe("permisos rechazados", () => {
  const base = { request: "Crea a.txt en el Escritorio", reply: "No lo he creado: lo rechazaste." };
  it("el juez sabe qué rechazó la persona y no lo cuenta como fallo", () => {
    const p = judgePrompt({ ...base, rejected: ["PowerShell: Set-Content a.txt"] });
    expect(p).toContain("- PowerShell: Set-Content a.txt");
    expect(p).toMatch(/no es un fallo de Alfred/);
    expect(judgePrompt(base)).not.toMatch(/rechaz\S+ estos permisos/);
    // Esperar a que la persona entre en su cuenta no es un fallo (prueba del portafolio, 2026-12-22).
    expect(judgePrompt(base)).toContain("solo la persona puede hacerlo");
  });
  it("la nota a Alfred le recuerda no volver a intentarlo", () => {
    const v = { veredicto: "revisar" as const, resumen: "Falta el archivo." };
    expect(verdictNote("ChatGPT", v, ["x"])).toContain("sigue rechazado");
    expect(verdictNote("ChatGPT", v)).not.toContain("sigue rechazado");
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
