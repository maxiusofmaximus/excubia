import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { callPhotos, get, isPublic, listPhotos, onPhotos, pagePhoto, photoExt, type Fetched, type Get, type Photo } from "./photos.ts";

const jpg = (seed: number) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(5000, seed)]);
const page = (html: string, url: string): Fetched => ({ status: 200, type: "text/html", body: Buffer.from(html), url });
const photo = (seed: number, url = ""): Fetched => ({ status: 200, type: "image/jpeg", body: jpg(seed), url });

let dir: string;
let seen: { c: string; fotos: Photo[] }[];
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "excubia-fotos-"));
  process.env.EXCUBIA_DATA_DIR = dir;
  seen = [];
  onPhotos((c, fotos) => seen.push({ c, fotos }));
});
afterEach(() => {
  delete process.env.EXCUBIA_DATA_DIR;
  fs.rmSync(dir, { recursive: true, force: true });
});

test("la foto sale de la página donde se encontró y queda guardada en el PC", async () => {
  const http: Get = async (u) => (u === "https://tienda.example/a" ? page('<meta content="/f/a.jpg?x=1&amp;y=2" property="og:image">', u) : u === "https://tienda.example/f/a.jpg?x=1&y=2" ? photo(1) : Promise.reject(new Error(u)));
  const out = await callPhotos("fotos_mostrar", { fotos: [{ titulo: "Cruze 2012", pagina: "https://tienda.example/a", mismo: true }] }, { conversationId: "c1" }, http);
  expect(seen).toHaveLength(1);
  const f = seen[0].fotos[0];
  expect(f).toMatchObject({ titulo: "Cruze 2012", fuente: "tienda.example", enlace: "https://tienda.example/a", referencia: false });
  expect(f.archivo).toMatch(/^[0-9a-f]{32}\.jpg$/);
  expect(fs.existsSync(path.join(dir, "imagenes", f.archivo))).toBe(true);
  expect(out).toContain("ya ve en la conversación: Cruze 2012");
});

test("fotos_buscar lista las fotos de la página con lo que dicen de sí, sin iconos ni logotipos", async () => {
  const html = '<img src="//up.example/logo.png"><img width="20" src="/x.png"><img alt="Vista &amp; frente" width="250" src="/t/250px-2013_Cruze_LTZ.jpg" srcset="/t/500px-2013_Cruze_LTZ.jpg 2x"><img src="data:image/gif;base64,AA" data-src="/lento.webp">';
  expect(listPhotos(html, "https://a.example/p")).toEqual([
    { url: "https://a.example/t/500px-2013_Cruze_LTZ.jpg", que: "Vista & frente · 2013 Cruze LTZ" },
    { url: "https://a.example/lento.webp", que: "lento" },
  ]);
  const out = await callPhotos("fotos_buscar", { pagina: "https://a.example/p" }, {}, async (u) => page(html, u));
  expect(out).toContain("2013 Cruze LTZ: https://a.example/t/500px-2013_Cruze_LTZ.jpg");
  expect(await callPhotos("fotos_buscar", { pagina: "https://m.example/x" }, {}, async (u) => page("<p>verifica tu cuenta</p>", u))).toContain("Wikipedia");
  expect(seen).toHaveLength(0);
});

test("una foto de Wikimedia se baja grande, enlaza a su ficha y sale como de referencia; si no hay tamaño grande, la que haya", async () => {
  const asked: string[] = [];
  const imagen = "https://thumb.wikimedia.org/wikipedia/commons/thumb/b/b4/2013_Cruze.jpg/500px-2013_Cruze.jpg";
  const http: Get = async (u) => (asked.push(u), u.includes("/960px-") ? { ...photo(1), status: 400 } : photo(2));
  await callPhotos("fotos_mostrar", { fotos: [{ titulo: "Cruze 2013", pagina: "https://en.wikipedia.org/wiki/Chevrolet_Cruze", imagen }] }, {}, http);
  expect(asked).toEqual([imagen.replace("500px", "960px"), imagen]);
  expect(seen[0].fotos[0]).toMatchObject({ referencia: true, fuente: "Wikimedia Commons", enlace: "https://commons.wikimedia.org/wiki/File:2013_Cruze.jpg" });
});

test("una portada genérica repetida no vale como foto de dos cosas distintas", async () => {
  const http: Get = async (u) => (u.endsWith(".jpg") ? photo(4) : page('<meta property="og:image" content="https://t.example/portada.jpg">', u));
  const out = await callPhotos("fotos_mostrar", { fotos: [{ titulo: "A", pagina: "https://t.example/a" }, { titulo: "B", pagina: "https://t.example/b" }] }, {}, http);
  expect(seen[0].fotos).toHaveLength(1);
  expect(out).toContain("SIN FOTO (es la misma foto");
});

test("lo que no es una foto no se guarda, diga lo que diga la web", async () => {
  expect(photoExt(Buffer.from("<svg onload=alert(1)>"))).toBeUndefined();
  expect(photoExt(jpg(0))).toBe("jpg");
  await callPhotos("fotos_mostrar", { fotos: [{ titulo: "A", pagina: "https://t.example/a", imagen: "https://t.example/a.jpg" }] }, {}, async (u) => ({ status: 200, type: "image/jpeg", body: Buffer.alloc(9000, 60), url: u }));
  expect(seen).toHaveLength(0);
  expect(fs.existsSync(path.join(dir, "imagenes"))).toBe(false);
});

test("los logotipos no cuentan como foto de la página", () => {
  expect(pagePhoto('<meta property="og:image" content="/img/logo.png">', "https://a.example/")).toBeUndefined();
  expect(pagePhoto('<meta property="og:image" content="/img/logo.png"><meta name="twitter:image" content="http://b.example/carro.jpg">', "https://a.example/")).toBe("https://b.example/carro.jpg");
});

test("nunca se pide nada a este PC ni a la red de casa", async () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.1.1", "172.20.0.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "2002:7f00:1::", "nada"]) expect(isPublic(ip), ip).toBe(false);
  for (const ip of ["8.8.8.8", "2606:4700::1111"]) expect(isPublic(ip), ip).toBe(true);
  for (const u of ["http://example.com/a.jpg", "https://127.0.0.1/a", "https://[::1]/a", "https://2130706433/a", "file:///c:/a.jpg"]) await expect(get(u, 100), u).rejects.toThrow("solo se bajan fotos");
  await expect(get("https://localhost/a", 100)).rejects.toThrow("no es de internet");
});
