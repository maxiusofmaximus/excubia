import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { detectTestCommand, nodeManager, runCheck } from "./check.ts";

const dir = (files: Record<string, string>) => {
  const d = mkdtempSync(path.join(tmpdir(), "exc-check-"));
  for (const [f, c] of Object.entries(files)) writeFileSync(path.join(d, f), c);
  return d;
};

describe("detectTestCommand: la comprobación final usa las pruebas del propio proyecto", () => {
  it("node con script test", () => {
    expect(detectTestCommand(dir({ "package.json": '{"scripts":{"test":"node --test"}}' }))).toMatch(/^(npm|pnpm|bun|yarn) test$/);
  });
  it("usa el gestor del lockfile o uno instalado", () => {
    expect(nodeManager(dir({ "pnpm-lock.yaml": "" }))).toBe("pnpm");
    expect(nodeManager(dir({}), (c) => c === "pnpm")).toBe("pnpm");
  });
  it("package.json con BOM (PowerShell) o roto no impide encontrar las pruebas", () => {
    expect(detectTestCommand(dir({ "package.json": '\uFEFF{"type":"module"}', "finance.test.js": "" }))).toBe("node --test");
    expect(detectTestCommand(dir({ "package.json": '\uFEFF{"scripts":{"test":"node --test"}}' }))).toMatch(/^(npm|pnpm|bun|yarn) test$/);
    expect(detectTestCommand(dir({ "package.json": "{roto", "a.test.mjs": "" }))).toBe("node --test");
  });
  it("rust", () => {
    expect(detectTestCommand(dir({ "Cargo.toml": "[package]" }))).toBe("cargo test");
  });
  it("sin pruebas no inventa nada", () => {
    expect(detectTestCommand(dir({ "README.md": "x" }))).toBeUndefined();
    expect(detectTestCommand(dir({ "package.json": '{"scripts":{"test":"echo \\"Error: no test specified\\" && exit 1"}}' }))).toBeUndefined();
  });
});

describe("runCheck", () => {
  it("verde y rojo según el código de salida", async () => {
    const ok = dir({ "package.json": '{"scripts":{"test":"node -e \\"process.exit(0)\\""}}' });
    const ko = dir({ "package.json": '{"scripts":{"test":"node -e \\"process.exit(3)\\""}}' });
    expect((await runCheck(ok))?.ok).toBe(true);
    expect((await runCheck(ko))?.ok).toBe(false);
  });
  it("si el programa de las pruebas no está instalado lo dice, sin ejecutarlo (Sandbox sin Node)", async () => {
    const d = dir({ "app.test.js": "" });
    expect(await runCheck(d, 1000, () => false)).toEqual({ command: "node --test", ok: false, output: "", missing: "node" });
  });
});

describe("pruebas de Node sin package.json", () => {
  it("usa node --test si hay archivos *.test.js", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "check-"));
    expect(detectTestCommand(dir)).toBeUndefined();
    writeFileSync(path.join(dir, "dias.test.js"), "");
    expect(detectTestCommand(dir)).toBe("node --test");
  });
});
