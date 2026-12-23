import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { driveCard, driveNote } from "./drivecard.ts";
import { authorization, freshHeaders, guard, isPass, keyArrived, onKeyNeeded } from "./keys.ts";
import { localIntegrations } from "./local.ts";
import { summarize } from "./protocol.ts";

const drive = (url: string, t = "viejo") => ({ id: "google_drive", url, headers: { Authorization: `Bearer ${t}` }, lectura: false, libres: [], renueva: true });
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); });
afterEach(() => { onKeyNeeded(undefined); vi.useRealTimers(); });

describe("pase vigente", () => {
  it("una tarjeta que espera más de una hora usa el pase nuevo, y el motor nunca ve el de Google", async () => {
    const seen: Array<{ auth?: string; body: string; accept?: string }> = [];
    const google = http.createServer((q, s) => {
      let body = "";
      q.on("data", (c) => (body += c)).on("end", () => {
        seen.push({ auth: q.headers.authorization, body, accept: q.headers.accept });
        s.writeHead(200, { "content-type": "application/json", "mcp-session-id": "s1" }).end('{"ok":true}');
      });
    });
    await new Promise<void>((r) => google.listen(0, "127.0.0.1", r));
    try {
      const given = (await localIntegrations([drive(`http://127.0.0.1:${(google.address() as AddressInfo).port}/mcp`)]))[0];
      expect(JSON.stringify(given)).not.toContain("viejo");
      expect(isPass(given.headers.Authorization)).toBe(true);
      const asked: string[] = [];
      onKeyNeeded((id) => { asked.push(id); keyArrived(id, { Authorization: "Bearer nuevo" }); });
      const call = (headers: Record<string, string>) => fetch(given.url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, body: '{"x":1}' });
      await call(given.headers);
      vi.setSystemTime(Date.now() + 70 * 60_000);
      const r = await call(given.headers);
      expect([r.status, r.headers.get("mcp-session-id"), await r.json()]).toEqual([200, "s1", { ok: true }]);
      expect(seen.map((s) => s.auth)).toEqual(["Bearer viejo", "Bearer nuevo"]);
      expect(seen[1]).toMatchObject({ body: '{"x":1}', accept: "application/json, text/event-stream" });
      expect(asked).toEqual(["google_drive"]);
      // Otro programa del PC sin el pase no llega a Google.
      expect((await call({ authorization: "Bearer otro" })).status).toBe(401);
      expect((await call({})).status).toBe(401);
      expect(seen).toHaveLength(2);
      // Desconectada a mitad de turno: se dice, no se usa el pase de antes.
      onKeyNeeded((id) => keyArrived(id, null));
      vi.setSystemTime(Date.now() + 70 * 60_000);
      expect((await call(given.headers)).status).toBe(401);
      expect(seen).toHaveLength(2);
    } finally {
      google.close();
    }
  });

  it("varias llamadas a la vez piden el pase una sola vez; sin respuesta, se prueba con el que había", async () => {
    guard(drive("https://x"));
    vi.setSystemTime(Date.now() + 70 * 60_000);
    let n = 0;
    onKeyNeeded(() => { n++; });
    expect(await Promise.all([freshHeaders("google_drive", 20), freshHeaders("google_drive", 20)])).toEqual([{ Authorization: "Bearer viejo" }, { Authorization: "Bearer viejo" }]);
    expect(n).toBe(1);
  });

  it("lo que no caduca (una clave de GitHub) va como siempre", async () => {
    const gh = { id: "github", url: "https://api.githubcopilot.com/mcp/", headers: { Authorization: "Bearer x" }, lectura: true, libres: [] };
    expect((await localIntegrations([gh]))[0]).toEqual(gh);
    expect(await authorization("github", [gh])).toBe("Bearer x");
  });
});

describe("tarjeta de Drive", () => {
  const names = (async (_u: string, o: any) => new Response(JSON.stringify({ name: "Notas\nCon: otra@x.com" }), { status: o.headers.authorization === "Bearer viejo" ? 200 : 401 })) as unknown as typeof fetch;
  it("dice el nombre del archivo, con quién y qué permiso; un nombre no simula otra línea", async () => {
    const list = [guard(drive("https://x"))];
    const input = { role: "reader", emailAddress: "a@b.c", fileId: "F1" };
    expect(summarize(await driveCard("mcp__google_drive__share_file", input, list, names), 500)).toBe("Archivo: «Notas Con: otra@x.com» (id F1)\nCon: a@b.c\nPermiso: puede ver");
    expect(input.fileId).toBe("F1");
    expect(driveNote("mcp__google_drive__share_file", input)).toBeUndefined();
    expect(driveNote("mcp__google_drive__share_file", { permissionId: "anyoneWithLink" })).toContain("cualquiera");
  });
  it("crear un archivo se lee sin nombres técnicos", async () => {
    expect(summarize(await driveCard("mcp__google_drive__create_file", { title: "Prueba", textContent: "Hola", contentMimeType: "text/plain" }), 500)).toBe("Título: Prueba\nTexto: Hola\nTipo: texto");
  });
  it("sin poder leer el nombre, lo dice", async () => {
    expect((await driveCard("mcp__google_drive__trash_file", { fileId: "F1" })).fileId).toBe("id F1 (no pude ver su nombre)");
  });
});
