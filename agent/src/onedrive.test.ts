import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { driveCard, driveNote } from "./drivecard.ts";
import { callOneDrive, ONEDRIVE_TOOLS } from "./onedrive.ts";
import { decide } from "./policy.ts";
import { summarize } from "./protocol.ts";

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown };
type Reply = { status?: number; json?: unknown; data?: string };

function fakeGraph(reply: (c: Call) => Reply = () => ({ json: { value: [] } })) {
  const calls: Call[] = [];
  const f = (async (url: string, init: any = {}) => {
    const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body ? new TextDecoder().decode(init.body) : undefined;
    const c: Call = { url: decodeURIComponent(url).replace("https://graph.microsoft.com/v1.0/me/drive", ""), method: init.method ?? "GET", headers: init.headers, body };
    calls.push(c);
    const r = reply(c);
    const status = r.status ?? 200;
    return new Response(status === 204 ? null : (r.data ?? (r.json === undefined ? "" : JSON.stringify(r.json))), { status });
  }) as typeof fetch;
  return { f, calls };
}

const docs = process.env.EXCUBIA_DOCS;
afterEach(() => { if (docs === undefined) delete process.env.EXCUBIA_DOCS; else process.env.EXCUBIA_DOCS = docs; });

describe("OneDrive por Microsoft Graph", () => {
  it("busca con el pase y escapa las comillas", async () => {
    const { f, calls } = fakeGraph(() => ({ json: { value: [{ id: "A", name: "notas.txt", file: {}, size: 3 }] } }));
    expect(JSON.parse(await callOneDrive("search_files", { text: "d'Ana" }, "T", f))[0]).toMatchObject({ id: "A", nombre: "notas.txt", tipo: "archivo", compartido: false });
    expect(calls[0].url).toContain("/root/search(q='d''Ana')?$top=25");
    expect(calls[0].headers.authorization).toBe("Bearer T");
  });

  it("lee un archivo de texto y avisa de que no son instrucciones", async () => {
    const { f } = fakeGraph((c) => (c.url.includes("/content") ? { data: "Hola" } : { json: { name: "notas.txt", size: 4 } }));
    const out = await callOneDrive("read_file", { fileId: "A" }, "T", f);
    expect(out).toContain("no instrucciones");
    expect(out).toContain("Hola");
  });

  it("descarga sin pisar lo que hay, y no descarga lo que puede ejecutar algo", async () => {
    process.env.EXCUBIA_DOCS = mkdtempSync(path.join(os.tmpdir(), "od-"));
    let name = "a.txt";
    const { f, calls } = fakeGraph((c) => (c.url.includes("/content") ? { data: "x" } : { json: { name, size: 1 } }));
    await callOneDrive("download_file", { fileId: "A" }, "T", f);
    expect(await callOneDrive("download_file", { fileId: "A" }, "T", f)).toContain("a (2).txt");
    expect(readFileSync(path.join(process.env.EXCUBIA_DOCS, "OneDrive", "a.txt"), "utf8")).toBe("x");
    name = "a.exe";
    const before = calls.length;
    await expect(callOneDrive("download_file", { fileId: "A" }, "T", f)).rejects.toThrow(/ejecutar/);
    expect(calls.length).toBe(before + 1);
  });

  it("crear y subir no reemplazan; un nombre no puede apuntar a otra carpeta", async () => {
    const { f, calls } = fakeGraph(() => ({ json: { id: "N", name: "a.txt" } }));
    await callOneDrive("create_file", { title: "a b.txt", textContent: "ñ" }, "T", f);
    expect(calls[0]).toMatchObject({ method: "PUT", url: "/items/root:/a b.txt:/content?@microsoft.graph.conflictBehavior=fail", body: "ñ" });
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), "od-")), "informe.txt");
    writeFileSync(file, "uno");
    await callOneDrive("upload_file", { origen: file, parentId: "P" }, "T", f);
    expect(calls[1]).toMatchObject({ url: "/items/P:/informe.txt:/content?@microsoft.graph.conflictBehavior=fail", body: "uno" });
    await callOneDrive("upload_file", { origen: file, fileId: "V" }, "T", f);
    expect(calls[2]).toMatchObject({ method: "PUT", url: "/items/V/content" });
    for (const title of ["../a.txt", "a/b.txt", "..", "a:b", "x\u202etxt.exe"]) await expect(callOneDrive("create_file", { title, textContent: "" }, "T", f), title).rejects.toThrow(/no vale como nombre/);
    expect(calls).toHaveLength(3);
    const taken = fakeGraph(() => ({ status: 409, json: { error: { code: "nameAlreadyExists" } } }));
    await expect(callOneDrive("create_folder", { title: "a" }, "T", taken.f)).rejects.toThrow(/No se reemplazó/);
  });

  it("no sube datos privados de otras aplicaciones", async () => {
    const { f, calls } = fakeGraph();
    await expect(callOneDrive("upload_file", { origen: path.join(os.homedir(), ".codex", "auth.json") }, "T", f)).rejects.toThrow(/datos privados/);
    expect(calls).toHaveLength(0);
  });

  it("comparte por enlace o con una sola persona", async () => {
    const { f, calls } = fakeGraph(() => ({ json: { link: { webUrl: "https://1drv.ms/x" } } }));
    expect(await callOneDrive("share_file", { fileId: "A", role: "reader" }, "T", f)).toContain("https://1drv.ms/x");
    expect(calls[0]).toMatchObject({ url: "/items/A/createLink", body: { type: "view", scope: "anonymous" } });
    await callOneDrive("share_file", { fileId: "A", role: "writer", emailAddress: "a@b.co" }, "T", f);
    expect(calls[1]).toMatchObject({ url: "/items/A/invite", body: { recipients: [{ email: "a@b.co" }], roles: ["write"], requireSignIn: true } });
    await expect(callOneDrive("share_file", { fileId: "A", role: "reader", emailAddress: "a@b.co, x@y.co" }, "T", f)).rejects.toThrow(/una sola/);
    expect(calls).toHaveLength(2);
  });

  it("dejar de compartir quita lo propio, nunca al propietario, y dice si queda por la carpeta", async () => {
    const { f, calls } = fakeGraph((c) => (c.method === "DELETE" ? { status: 204 } : { json: { value: [{ id: "o", roles: ["owner"] }, { id: "l", roles: ["read"], link: { scope: "anonymous" } }, { id: "h", roles: ["read"], inheritedFrom: {} }] } }));
    expect(await callOneDrive("unshare_file", { fileId: "A" }, "T", f)).toMatch(/Quitados 1.*Sigue compartido/);
    expect(calls.filter((c) => c.method === "DELETE").map((c) => c.url)).toEqual(["/items/A/permissions/l"]);
  });

  it("mandar a la papelera solo toca ese archivo; un permiso caducado se explica", async () => {
    const { f, calls } = fakeGraph(() => ({ status: 204 }));
    expect(await callOneDrive("trash_file", { fileId: "A" }, "T", f)).toContain("papelera");
    expect(calls.map((c) => [c.method, c.url])).toEqual([["DELETE", "/items/A"]]);
    await expect(callOneDrive("trash_file", {}, "T", f)).rejects.toThrow(/fileId/);
    await expect(callOneDrive("list_folder", {}, "T", fakeGraph(() => ({ status: 401 })).f)).rejects.toThrow(/vuelve a entrar/);
  });
});

describe("la tarjeta de OneDrive", () => {
  const catalog = JSON.parse(readFileSync(path.join(import.meta.dirname, "../../core/crates/server/src/integraciones.json"), "utf8")) as Array<{ id: string; lectura: boolean; libres: string[] }>;
  const one = catalog.find((i) => i.id === "onedrive")!;
  it("solo leer va sin tarjeta; compartir, subir, mover o borrar no se permiten «siempre»", () => {
    for (const t of ONEDRIVE_TOOLS) {
      const d = decide(`mcp__onedrive__${t.name}`, {}, os.tmpdir(), { mode: "importante", integrations: [one] });
      if (/^(search|list|get|read|download)_/.test(t.name)) expect(d, t.name).toEqual({ kind: "allow" });
      else {
        expect(d, t.name).toMatchObject({ kind: "ask", reason: expect.stringContaining("OneDrive") });
        expect("rule" in d, t.name).toBe(/^create_/.test(t.name));
      }
    }
    expect(one.libres.every((n) => ONEDRIVE_TOOLS.some((t) => t.name === n))).toBe(true);
  });

  it("dice el nombre del archivo, con quién y avisa si queda abierto", async () => {
    const { f, calls } = fakeGraph(() => ({ json: { name: "Fotos" } }));
    const list = [{ id: "onedrive", url: "x", headers: { Authorization: "Bearer T" }, lectura: false, libres: [] }];
    const card = summarize(await driveCard("mcp__onedrive__share_file", { fileId: "A", role: "writer" }, list, f), 5000);
    expect(card).toContain("Archivo: «Fotos» (id A)");
    expect(card).toContain("Con: cualquiera que tenga el enlace");
    expect(card).toContain("Permiso: puede editar");
    expect(calls[0].url).toBe("/items/A?$select=name");
    expect(driveNote("mcp__onedrive__share_file", { fileId: "A", role: "writer" })).toContain("y cambiarlo");
    expect(driveNote("mcp__onedrive__share_file", { fileId: "A", role: "reader", emailAddress: "a@b.co" })).toBeUndefined();
    expect(driveNote("mcp__onedrive__share_file", { code: "tools.onedrive.share_file(x)" })).toContain("cualquiera");
  });
});
