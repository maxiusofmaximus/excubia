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

  it("saca las líneas TAREA con su estado (pendiente si no lo dice)", () => {
    const r = extractDecisions("Empiezo.\nTAREA: Migrar cuentas || en curso\n- **TAREA:** Revisar RLS\nTAREA: Copia de seguridad || Hecho");
    expect(r.text).toBe("Empiezo.");
    expect(r.tasks).toEqual([
      { titulo: "Migrar cuentas", estado: "en curso" },
      { titulo: "Revisar RLS", estado: "pendiente" },
      { titulo: "Copia de seguridad", estado: "hecho" },
    ]);
  });

  it("acepta el estado delante del título, que es como lo escriben a veces", () => {
    const r = extractDecisions("TAREA: hecho || Función de descuento\nTAREA: [en curso] || Carrito");
    expect(r.tasks).toEqual([
      { titulo: "Función de descuento", estado: "hecho" },
      { titulo: "Carrito", estado: "en curso" },
    ]);
  });
});
