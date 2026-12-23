import { describe, expect, it } from "vitest";
import { changes, localInput, mailProblem, startDraft, type MailForm } from "./mail";

const form: MailForm = { cuenta: "gmail", cuentas: [{ id: "gmail", nombre: "Gmail" }, { id: "outlook", nombre: "Outlook" }], campos: ["to", "cc", "bcc", "subject", "body", "cuando"], valores: { to: "a@x.com", subject: "Hola", body: "Texto", cuando: "2026-12-24 06:00" }, borrador: false };

describe("tarjeta de correo", () => {
  it("permitir sin tocar nada no manda cambios", () => {
    expect(changes(form, startDraft(form))).toBeUndefined();
    expect(startDraft(form).cuando).toBe("2026-12-24T06:00");
  });
  it("manda solo lo cambiado, también vaciar un campo", () => {
    expect(changes(form, { ...startDraft(form), cuenta: "outlook", cuando: "" })).toEqual({ cuenta: "outlook", cuando: "" });
  });
  it("no deja enviar sin destinatario, con una dirección rota o a una hora pasada", () => {
    const now = new Date("2026-12-23T10:00").getTime(), d = startDraft(form);
    expect(mailProblem(form, d, now)).toBeUndefined();
    expect(mailProblem(form, { ...d, to: "Ana <ana@x.com>, b@y.co" }, now)).toBeUndefined();
    expect(mailProblem(form, { ...d, to: " " }, now)).toMatch(/Falta/);
    expect(mailProblem(form, { ...d, cc: "ana@" }, now)).toMatch(/ana@/);
    expect(mailProblem(form, { ...d, cuando: "2026-12-23T09:00" }, now)).toMatch(/pasó/);
    expect(localInput("mañana")).toBe("");
  });
});
