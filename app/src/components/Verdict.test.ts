import { describe, expect, it } from "vitest";
import { fixRequest, splitOld, verdictSeal } from "./Verdict";
import { initialSession, reduce, needsReview, retryText, reviewWarning } from "@/lib/session";

const v = (o: object) => ({ kind: "verdict" as const, juez: "ChatGPT", veredicto: "mal" as const, resumen: "Falta algo", ...o });

describe("la revisión del juez", () => {
  it("el sello dice en qué quedó el trabajo", () => {
    expect([v({ veredicto: "bien" }), v({ veredicto: "revisar" }), v({}), v({ arregla: true }), v({ error: true })].map((x) => verdictSeal(x).label))
      .toEqual(["Aprobado", "Con notas", "Te necesita", "Devuelto a Alfred", "Sin revisar"]);
  });
  it("aparta los comandos bloqueados de los veredictos antiguos", () => {
    expect(splitOld("Quedó bien.\n\n_(Al juez se le negó, por ser solo lectura: Bash: git log)_")).toEqual({ text: "Quedó bien.", blocked: "Bash: git log" });
  });
  it("pedir el arreglo lleva los hallazgos", () => {
    expect(fixRequest(v({ hallazgos: [{ nivel: "grave", area: "seguridad", archivo: "a.ts:1", que: "Clave a la vista", arreglo: "Quitarla" }] }))).toContain("- a.ts:1: Clave a la vista (Quitarla)");
  });
  it("avisa en la decisión de lo que dijo el juez", () => {
    const user = { kind: "user" as const, text: "x" };
    expect(reviewWarning({ judging: "ChatGPT", thread: [user] })).toContain("revisando");
    expect(reviewWarning({ thread: [user, v({})] })).toContain("grave");
    expect(reviewWarning({ thread: [user, v({}), user] })).toBeUndefined();
    expect([needsReview({ thread: [user, v({})] }), needsReview({ thread: [user, v({ arregla: true })] }), needsReview({ thread: [user, v({}), user] })]).toEqual([true, false, false]);
    expect(reviewWarning({ thread: [user, v({ veredicto: "bien" })] })).toBeUndefined();
  });
  it("esperar un permiso no se confunde con estar trabajando", () => {
    let s = reduce(initialSession, { type: "approval_request", id: "a", tool: "Carpeta", summary: "D:/x", reason: "r", canAlways: false });
    s = reduce(s, { type: "user", text: "haz x", origin: "pc" });
    expect(s.status).toBe("blocked");
  });
  it("la vuelta automática no cuenta como mensaje de la persona", () => {
    let s = reduce(initialSession, { type: "user", text: "haz x", origin: "pc" });
    s = reduce(s, { type: "user", text: "corrige", origin: "juez" });
    expect(s.thread[1]).toEqual({ kind: "user", text: "corrige", auto: true });
    expect(retryText(s.thread)).toBe("haz x");
  });
});
