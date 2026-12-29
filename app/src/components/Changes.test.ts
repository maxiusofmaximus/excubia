import { describe, expect, it } from "vitest";
import { initialSession, reduce, type AgentEvent } from "@/lib/session";
import { changesSummary, undoQuestion } from "./Changes";

const event = {
  type: "changes" as const, id: "t1", carpeta: "C:/web", total: 3, sinCopia: [],
  cambios: [{ archivo: "a.txt", tipo: "creado" as const }, { archivo: "b.txt", tipo: "cambiado" as const }, { archivo: "c.txt", tipo: "cambiado" as const }],
};

describe("cambios de una petición", () => {
  it("se cuentan en claro", () => {
    expect(changesSummary(event)).toBe("3 archivos: 1 creado, 2 cambiados");
    expect(changesSummary({ ...event, total: 900 })).toBe("900 archivos");
    expect(undoQuestion({ ...event, total: 15 })).toContain("y 3 más");
  });

  it("llegan tras terminar sin volver a poner la conversación en marcha, y deshacer actualiza su línea", () => {
    const events: AgentEvent[] = [
      { type: "user", text: "hazlo" },
      { type: "done" },
      event,
      { type: "undone", id: "t1", deshecho: true, hechos: 2, saltados: [{ archivo: "a.txt", porque: "cambió después" }] },
    ];
    const s = events.reduce(reduce, initialSession);
    expect(s.status).toBe("done");
    expect(s.thread.filter((e) => e.kind === "changes")).toEqual([
      expect.objectContaining({ id: "t1", deshecho: true, saltados: [{ archivo: "a.txt", porque: "cambió después" }] }),
    ]);
  });
});
