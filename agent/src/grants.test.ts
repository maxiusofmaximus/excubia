import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GrantStore } from "./grants.ts";

const tmp = () => mkdtempSync(path.join(tmpdir(), "exc-grants-"));

describe("GrantStore: carpetas concedidas y reglas «permitir siempre»", () => {
  it("una carpeta concedida se recuerda entre arranques", () => {
    const data = tmp();
    const work = tmp();
    new GrantStore(data).grant(work);
    const again = new GrantStore(data);
    expect(again.isGranted(work)).toBe(true);
    expect(again.isGranted(path.join(work, "sub"))).toBe(true);
    expect(again.isGranted(tmp())).toBe(false);
  });

  it("no concede carpetas que no existen", () => {
    expect(() => new GrantStore(tmp()).grant(path.join(tmp(), "no-existe"))).toThrow();
  });

  it("revocar quita la carpeta y sus reglas", () => {
    const s = new GrantStore(tmp());
    const work = tmp();
    s.grant(work);
    s.allowAlways(work, "Bash:push");
    s.revoke(work);
    expect(s.isGranted(work)).toBe(false);
    expect(s.isAllowedAlways(work, "Bash:push")).toBe(false);
  });

  it("las reglas son por proyecto", () => {
    const s = new GrantStore(tmp());
    const a = tmp();
    const b = tmp();
    s.grant(a);
    s.grant(b);
    s.allowAlways(a, "Bash:push");
    expect(s.isAllowedAlways(a, "Bash:push")).toBe(true);
    expect(s.isAllowedAlways(b, "Bash:push")).toBe(false);
  });

  it("la carpeta concedida es la de dentro de la ruta real (sin trucos de mayúsculas ni ..)", () => {
    const s = new GrantStore(tmp());
    const work = tmp();
    mkdirSync(path.join(work, "x"));
    s.grant(path.join(work, "x", ".."));
    expect(s.list()).toHaveLength(1);
    expect(s.isGranted(work.toUpperCase())).toBe(process.platform === "win32");
  });
});

describe("GrantStore: reglas «Nunca»", () => {
  it("se guardan por carpeta, se recuerdan y se quitan", () => {
    const data = tmp();
    const work = tmp();
    const sub = path.join(work, "src");
    mkdirSync(sub);
    const s = new GrantStore(data);
    s.grant(work);
    s.addNever(work, "C:\\Users\\yo\\Downloads\\*.sql.gz");
    s.addNever(work, "C:\\Users\\yo\\Downloads\\*.sql.gz");
    expect(new GrantStore(data).never(sub)).toEqual(["C:\\Users\\yo\\Downloads\\*.sql.gz"]);
    expect(s.list()[0].never).toHaveLength(1);
    s.removeNever(work, "C:\\Users\\yo\\Downloads\\*.sql.gz");
    expect(new GrantStore(data).never(work)).toEqual([]);
  });
});
