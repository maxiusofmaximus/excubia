import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LIMITS, toggleTurn, watchFolder } from "./undo.ts";

let dir: string;
let old: string | undefined;
const at = (f: string) => path.join(dir, f);
const read = (f: string) => readFileSync(at(f), "utf8");
const put = (f: string, text: string) => {
  mkdirSync(path.dirname(at(f)), { recursive: true });
  writeFileSync(at(f), text);
};
/** Una petición: `work` es lo que hace Alfred, con herramientas o con comandos. */
const turn = async (work: () => void, limits = LIMITS) => {
  const w = watchFolder(dir, limits);
  await w.ready;
  work();
  return w.finish();
};

beforeEach(() => {
  old = process.env.EXCUBIA_DATA_DIR;
  process.env.EXCUBIA_DATA_DIR = mkdtempSync(path.join(os.tmpdir(), "deshacer-datos-"));
  dir = mkdtempSync(path.join(os.tmpdir(), "deshacer-"));
  put("nota.txt", "la mía");
  put("docs/plan.md", "plan");
  put("viejo.txt", "sigo aquí");
});
afterEach(() => {
  if (old === undefined) delete process.env.EXCUBIA_DATA_DIR;
  else process.env.EXCUBIA_DATA_DIR = old;
});

describe("deshacer una petición", () => {
  it("devuelve lo cambiado, lo borrado y lo creado, y se puede volver a poner", async () => {
    const e = (await turn(() => {
      put("nota.txt", "la de Alfred");
      unlinkSync(at("viejo.txt"));
      put("nueva/dentro/a.txt", "hola");
    }))!;
    expect(e.cambios).toEqual([
      { archivo: "nota.txt", tipo: "cambiado" },
      { archivo: "nueva/dentro/a.txt", tipo: "creado" },
      { archivo: "viejo.txt", tipo: "borrado" },
    ]);
    expect(await toggleTurn(dir, e.id)).toEqual({ id: e.id, deshecho: true, hechos: 3, saltados: [] });
    expect(read("nota.txt")).toBe("la mía");
    expect(read("viejo.txt")).toBe("sigo aquí");
    expect(existsSync(at("nueva"))).toBe(false);

    expect(await toggleTurn(dir, e.id)).toMatchObject({ deshecho: false, hechos: 3, saltados: [] });
    expect(read("nota.txt")).toBe("la de Alfred");
    expect(read("nueva/dentro/a.txt")).toBe("hola");
    expect(existsSync(at("viejo.txt"))).toBe(false);

    expect(await toggleTurn(dir, e.id)).toMatchObject({ deshecho: true, hechos: 3 });
    expect(read("nota.txt")).toBe("la mía");
  });

  it("si no cambia nada, o se guarda lo mismo, no hay nada que deshacer", async () => {
    expect(await turn(() => undefined)).toBeUndefined();
    expect(await turn(() => { put("nota.txt", "la mía"); utimesSync(at("nota.txt"), 1, 1); })).toBeUndefined();
  });

  it("no pisa lo que cambió después, y lo dice", async () => {
    const e = (await turn(() => { put("nota.txt", "la de Alfred"); put("docs/plan.md", "otro"); put("creado.txt", "x"); }))!;
    put("nota.txt", "la mía, corregida después");
    put("creado.txt", "ya lo edité yo");
    const r = await toggleTurn(dir, e.id);
    expect(r.hechos).toBe(1);
    expect(r.saltados.map((s) => s.archivo).sort()).toEqual(["creado.txt", "nota.txt"]);
    expect(read("nota.txt")).toBe("la mía, corregida después");
    expect(read("creado.txt")).toBe("ya lo edité yo");
    expect(read("docs/plan.md")).toBe("plan");
  });

  it("dos peticiones seguidas se deshacen de la última a la primera", async () => {
    const uno = (await turn(() => put("nota.txt", "uno")))!;
    const dos = (await turn(() => put("nota.txt", "dos!")))!;
    expect(await toggleTurn(dir, uno.id)).toMatchObject({ deshecho: false, hechos: 0 });
    await toggleTurn(dir, dos.id);
    expect(read("nota.txt")).toBe("uno");
  });

  it("no guarda claves, dependencias ni archivos enormes; si cambian, dice que no puede devolverlos", async () => {
    put(".env", "CLAVE=secreta");
    put("node_modules/x/index.js", "x");
    put("grande.bin", "0123456789");
    const e = (await turn(() => {
      put(".env", "CLAVE=otra!");
      put("node_modules/x/index.js", "y!");
      put("grande.bin", "9876543210!");
      put("nota.txt", "de Alfred");
    }, { ...LIMITS, fileBytes: 9 }))!;
    expect(e.cambios.map((c) => c.archivo)).toEqual(["nota.txt"]);
    expect(e.sinCopia).toEqual([".env", "grande.bin"]);
    const data = process.env.EXCUBIA_DATA_DIR!;
    for (const f of readdirSync(data, { recursive: true }) as string[])
      if (statSync(path.join(data, f)).isFile()) expect(readFileSync(path.join(data, f), "utf8")).not.toContain("secreta");
  });

  it("si la copia tarda, Alfred no espera, y nunca se devuelve una copia hecha a medias", async () => {
    for (let i = 0; i < 300; i++) put(`muchos/${i}.txt`, `antes ${i}`);
    const e = (await turn(() => { for (let i = 0; i < 300; i++) put(`muchos/${i}.txt`, `después ${i}`); }, { ...LIMITS, waitMs: 0 }))!;
    // Cada archivo cambiado sale: o se puede devolver, o se dice que no hay copia.
    expect(e.total + e.sinCopia.length).toBeGreaterThanOrEqual(Math.min(300, e.total + 50));
    await toggleTurn(dir, e.id);
    for (const c of e.cambios) expect(read(c.archivo)).toBe(`antes ${/(\d+)\.txt/.exec(c.archivo)![1]}`);
  });

  it("salta los compilados que git ignora, no una carpeta «build» de la persona", async () => {
    put("build/mio.txt", "mío");
    expect((await turn(() => put("build/mio.txt", "otro!")))!.total).toBe(1);
    execFileSync("git", ["init", "-q"], { cwd: dir });
    put(".gitignore", "build/\nprivado/\n");
    put("privado/apuntes.txt", "míos");
    const e = (await turn(() => { put("build/mio.txt", "compilado"); put("privado/apuntes.txt", "de Alfred"); }))!;
    expect(e.cambios.map((c) => c.archivo)).toEqual(["privado/apuntes.txt"]);
  });

  it("con demasiados archivos no copia nada y Alfred trabaja igual", async () => {
    expect(await turn(() => put("nota.txt", "x"), { ...LIMITS, files: 2 })).toBeUndefined();
  });

  it("no escribe fuera de la carpeta a través de un enlace", async () => {
    const e = (await turn(() => unlinkSync(at("docs/plan.md"))))!;
    const fuera = mkdtempSync(path.join(os.tmpdir(), "fuera-"));
    const { renameSync } = await import("node:fs");
    renameSync(at("docs"), at("docs-antes"));
    symlinkSync(fuera, at("docs"), "junction");
    expect(await toggleTurn(dir, e.id)).toMatchObject({ hechos: 0 });
    expect(readdirSync(fuera)).toEqual([]);
  });

  it("un identificador raro no abre nada", async () => {
    expect((await toggleTurn(dir, "../../indice")).error).toContain("Ya no hay copia");
  });

  it("las peticiones viejas se olvidan y sus copias también", async () => {
    const e = (await turn(() => put("nota.txt", "uno")))!;
    await turn(() => put("nota.txt", "dos!"), { ...LIMITS, turns: 0 });
    expect((await toggleTurn(dir, e.id)).error).toBeTruthy();
  });
});
