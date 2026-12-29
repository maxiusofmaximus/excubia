import { describe, expect, it } from "vitest";
import { Aloud } from "./aloud";

const c = "c1";
describe("resumen hablado", () => {
  it("se dice al terminar, no antes", () => {
    const a = new Aloud();
    expect(a.on({ type: "aloud", conversationId: c, text: "Ya está." })).toBeUndefined();
    expect(a.on({ type: "done", conversationId: c, result: "largo" })).toBe("Ya está.");
    expect(a.on({ type: "done", conversationId: c })).toBeUndefined();
  });
  it("sin resumen de Alfred, el principio de la respuesta; con un fallo, nada", () => {
    const a = new Aloud();
    expect(a.on({ type: "done", conversationId: c, result: "Listo." })).toBe("Listo.");
    a.on({ type: "engine_error", conversationId: c });
    expect(a.on({ type: "done", conversationId: c, result: "x" })).toBeUndefined();
  });
  it("no mezcla conversaciones ni arrastra el de un mensaje anterior", () => {
    const a = new Aloud();
    a.on({ type: "aloud", conversationId: "otra", text: "De otra." });
    a.on({ type: "aloud", conversationId: c, text: "Viejo." });
    a.on({ type: "user", conversationId: c, text: "sigue" });
    expect(a.on({ type: "done", conversationId: c })).toBeUndefined();
  });
});
