import { describe, expect, it } from "vitest";
import { extractDecisions } from "./decisions.ts";

describe("decisiones en el texto de Alfred", () => {
  it("saca cada línea DECISIÓN con sus opciones y deja el resto", () => {
    const r = extractDecisions("La fase 3 está hecha.\nDECISIÓN: ¿Aplico las migraciones en remoto? || Sí || Todavía no\n- **Decisión:** ¿Cómo pasan las cuentas?\nNada más.");
    expect(r.text).toBe("La fase 3 está hecha.\nNada más.");
    expect(r.decisions.map((d) => [d.pregunta, d.opciones])).toEqual([
      ["¿Aplico las migraciones en remoto?", ["Sí", "Todavía no"]],
      ["¿Cómo pasan las cuentas?", []],
    ]);
  });
  it("un texto sin decisiones queda igual", () => {
    expect(extractDecisions("Hola").decisions).toEqual([]);
  });
});
