import { describe, expect, it, vi } from "vitest";
import catalog from "../../../core/crates/server/src/integraciones.json";
import { engineNote, initials, loadIntegrations, LOGOS, split, statusText } from "./Integrations";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

it("cada integración del catálogo tiene su logo", () => {
  expect(catalog.map((i) => i.id).filter((id) => !LOGOS[id])).toEqual([]);
});

describe("pedir la lista", () => {
  it("una respuesta que llega tarde no pisa a la más nueva", async () => {
    let late = (_: unknown) => {};
    invoke.mockReturnValueOnce(new Promise((r) => (late = r))).mockResolvedValueOnce([{ id: "nueva" }]);
    const first = loadIntegrations();
    await expect(loadIntegrations()).resolves.toEqual([{ id: "nueva" }]);
    late([{ id: "vieja" }]);
    await expect(first).resolves.toEqual([{ id: "nueva" }]);
  });
});

describe("estado de una integración", () => {
  it("desactivada o sin saber aún, no dice nada", () => {
    expect(statusText({ activa: false, faltaClave: true, estado: "failed" })).toBeUndefined();
    expect(statusText({ activa: true, faltaClave: false, estado: "pending" })).toBeUndefined();
  });
  it("lo que hace falta hacer, en palabras de la persona", () => {
    expect(statusText({ activa: true, faltaClave: true })).toEqual({ text: expect.stringContaining("Falta tu clave"), bad: true });
    expect(statusText({ activa: true, faltaClave: false, estado: "needs-auth" })?.text).toContain("no aceptó la clave");
    expect(statusText({ activa: true, faltaClave: false, estado: "connected" })).toEqual({ text: "Conectada en el último mensaje.", bad: false });
  });
});

describe("según el motor", () => {
  it("Claude y Opencode las ven todas; ChatGPT solo las que consultan; otro motor, ninguna", () => {
    expect(engineNote("claude")).toBeUndefined();
    expect(engineNote("opencode")).toBeUndefined();
    expect(engineNote("chatgpt")).toBeUndefined();
    expect(engineNote("antigravity")).toBeUndefined();
    expect(engineNote("otro")).toContain("todavía no ve");
  });
});

describe("la lista", () => {
  const one = (nombre: string, categoria: string, activa: boolean, extra = {}) => ({ nombre, que: "Tus cosas", categoria, activa, faltaClave: false, ...extra });
  const list = [one("Notion", "Documentos", true), one("Gmail", "Correo y agenda", true, { estado: "needs-auth" }), one("Vercel", "Código y nube", false)];
  const names = (r: { nombre: string }[]) => r.map((i) => i.nombre);
  it("las activas arriba, y de ellas primero la que hay que arreglar", () => {
    const r = split(list, "");
    expect(names(r.connected)).toEqual(["Gmail", "Notion"]);
    expect(names(r.explore)).toEqual(["Vercel"]);
  });
  it("busca sin tildes ni mayúsculas y por categoría", () => {
    expect(names(split(list, "CODIGO ver").explore)).toEqual(["Vercel"]);
    expect(split(list, "ver", "Documentos")).toEqual({ connected: [], explore: [] });
  });
  it("iniciales", () => {
    expect(["Google Drive", "AWS y Amplify", "GitHub"].map(initials)).toEqual(["GD", "AW", "Gi"]);
  });
});
