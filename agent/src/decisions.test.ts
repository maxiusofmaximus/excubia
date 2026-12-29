import { summarize, withProject } from "./protocol.ts";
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

  it("saca la opción recomendada y el porqué", () => {
    const r = extractDecisions("DECISIÓN: ¿Aplico las migraciones? || Todavía no (recomendada) || Sí, aplícalas || PORQUE: falta la copia de seguridad");
    expect(r.decisions[0]).toMatchObject({ pregunta: "¿Aplico las migraciones?", opciones: ["Todavía no", "Sí, aplícalas"], recomendada: "Todavía no", porque: "falta la copia de seguridad" });
    const glued = extractDecisions("DECISIÓN: ¿Lo creo? || Sí, créalo (recomendada) || No lo crees PORQUE: cabe en el plan gratuito");
    expect(glued.decisions[0]).toMatchObject({ opciones: ["Sí, créalo", "No lo crees"], recomendada: "Sí, créalo", porque: "cabe en el plan gratuito" });
    const plain = extractDecisions("DECISIÓN: ¿Sigo? || Sí || No").decisions[0];
    expect(plain.recomendada).toBeUndefined();
    expect(plain.porque).toBeUndefined();
  });

  it("pasa a Alfred las decisiones vigentes de la carpeta en cada turno", () => {
    const t = withProject("Sigue", undefined, [{ pregunta: "¿Storage?", respuesta: "Bucket privado", fecha: "2026-12-13" }]);
    expect(t).toContain("«¿Storage?» → Bucket privado");
    expect(t).toContain("propón actualizarlo");
    expect(t.endsWith("Sigue")).toBe(true);
    expect(withProject("Hola")).toBe("Hola");
    expect(withProject("Hola", { goal: "Tienda", tasks: [], plan: true })).toContain("MODO PLAN");
    expect(withProject("Hola", { goal: "Tienda", tasks: [] })).not.toContain("MODO PLAN");
    expect(withProject("Hola", { goal: "Tienda", tasks: [] }, [{ pregunta: "p", respuesta: "r", fecha: "f" }])).toContain("con una línea TAREA");
  });
});

describe("resumen de herramientas", () => {
  it("dice qué busca y dónde, no solo la carpeta", () => {
    expect(summarize({ pattern: "anon", path: "docs", glob: "*.md" })).toBe("«anon» en docs (*.md)");
    expect(summarize({ command: "git status" })).toBe("git status");
    expect(summarize({ query: "select:mcp__excubia__problema_avisar" })).toBe("select:mcp__excubia__problema_avisar");
  });
});

describe("renombrar y quitar tareas", () => {
  it("lee el título anterior y el estado quitar", () => {
    const r = extractDecisions("TAREA: Dividir el total entre N || pendiente || antes: Dividir la cuenta\nTAREA: Blog || quitar");
    expect(r.tasks).toEqual([
      { titulo: "Dividir el total entre N", estado: "pendiente", antes: "Dividir la cuenta" },
      { titulo: "Blog", estado: "quitar" },
    ]);
  });
});

describe("perfil de la persona", () => {
  it("Alfred sabe país, moneda e idioma para no suponer", () => {
    const t = withProject("Hazme una calculadora", undefined, [], { pais: "Colombia", moneda: "COP", idioma: "español" });
    expect(t).toContain("País: Colombia · Moneda: COP · Idioma: español");
    expect(withProject("Hola", undefined, [], {})).toBe("Hola");
  });
});

describe("conversación sin carpeta", () => {
  it("Alfred sabe que es para hablar, no para trabajar en archivos", () => {
    expect(withProject("¿Qué opinas?", undefined, [], undefined, true)).toContain("Conversación sin carpeta");
    expect(withProject("¿Qué opinas?")).toBe("¿Qué opinas?");
  });
});

describe("conversación sin carpeta", () => {
  it("Alfred sabe en qué carpetas ya trabajó la persona, sin pedirle rutas", () => {
    const t = withProject("¿Cómo van mis proyectos?", undefined, [], undefined, true, [
      { folder: "D:\\Documentos\\Projects\\tienda", goal: "Tienda de camisetas", done: 1, total: 6, last: "Arregla el carrito" },
      { folder: "D:\\Documentos\\Projects\\notas" },
    ]);
    expect(t).toContain("D:\\Documentos\\Projects\\tienda · proyecto: «Tienda de camisetas» (1 de 6 tareas hechas) · última conversación: «Arregla el carrito»");
    expect(t).toContain("- D:\\Documentos\\Projects\\notas");
    expect(t.endsWith("¿Cómo van mis proyectos?")).toBe(true);
  });
  it("con carpeta no añade la lista", () => {
    expect(withProject("Hola", undefined, [], undefined, false, [{ folder: "D:\\x" }])).toBe("Hola");
  });
});

describe("título y conversación nueva", () => {
  it("la línea TÍTULO cambia el título y no se muestra", () => {
    const r = extractDecisions("Ya lo encontré.\n**TÍTULO:** «Correo de Juan Carlos»");
    expect(r.text).toBe("Ya lo encontré.");
    expect(r.title).toBe("Correo de Juan Carlos");
  });
  it("CONVERSACIÓN NUEVA lleva el título y lo que hay que saber", () => {
    const r = extractDecisions("Hecho.\nCONVERSACIÓN NUEVA: Pruebas de la tienda || Probar el carrito y el pago");
    expect(r.newConversations).toEqual([{ titulo: "Pruebas de la tienda", mensaje: "Probar el carrito y el pago" }]);
    expect(r.text).toBe("Hecho.");
  });
  it("VOZ no se ve: es lo que se dice en voz alta", () => {
    expect(extractDecisions("Hecho.\n\nVOZ: Ya está arreglado. ¿Lo publico?")).toMatchObject({ text: "Hecho.", aloud: "Ya está arreglado. ¿Lo publico?" });
    expect(extractDecisions("La voz: grave").aloud).toBeUndefined();
  });
  it("sin esas líneas, nada cambia", () => {
    expect(extractDecisions("hola").title).toBeUndefined();
    expect(extractDecisions("hola").newConversations).toEqual([]);
  });
});
