import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { decide, detectInstalls, installReason } from "./policy.ts";

const proj = mkdtempSync(path.join(os.tmpdir(), "proy-"));
mkdirSync(path.join(proj, "node_modules", ".pnpm", "playwright@1.58.2"), { recursive: true });
mkdirSync(path.join(proj, "node_modules", "vitest"), { recursive: true });
writeFileSync(path.join(proj, "node_modules", "vitest", "package.json"), JSON.stringify({ version: "3.2.0" }));

describe("instalar algo en el PC", () => {
  it("npm install en la carpeta temporal (el caso de IE) saca tarjeta, también en «Sin preguntar», y avisa si el proyecto ya lo tiene", () => {
    const cmd = '$d = Join-Path $env:TEMP "brevo-pw"; New-Item -ItemType Directory -Force $d | Out-Null; Set-Location $d; npm install playwright@1.58.2';
    expect(detectInstalls(cmd, proj)).toEqual([{ gestor: "npm", paquetes: ["playwright@1.58.2"], donde: "fuera" }]);
    const d = decide("PowerShell", { command: cmd }, proj, { mode: "libre" });
    expect(d.kind).toBe("ask");
    expect(d.kind === "ask" && d.rule).toBeUndefined();
    expect(d.kind === "ask" && d.reason).toBe("Alfred quiere instalar en tu PC: playwright@1.58.2 (con npm, fuera del proyecto).\nplaywright ya está en este proyecto (versión 1.58.2): Alfred puede usar esa en vez de instalarla.");
  });

  it("global, pip, winget, módulos de PowerShell y demás", () => {
    expect(detectInstalls("npm i -g typescript", proj)).toEqual([{ gestor: "npm", paquetes: ["typescript"], donde: "sistema" }]);
    expect(detectInstalls("python -m pip install --user requests", proj)).toEqual([{ gestor: "pip", paquetes: ["requests"], donde: "usuario" }]);
    expect(detectInstalls("winget install --id Docker.DockerDesktop -e", proj)[0]).toMatchObject({ gestor: "winget", donde: "sistema" });
    expect(detectInstalls("Install-Module -Name Pester -Scope CurrentUser", proj)).toEqual([{ gestor: "PowerShell", paquetes: ["Pester"], donde: "usuario" }]);
    expect(detectInstalls("Install-PackageProvider -Name NuGet -Scope CurrentUser -Force; Install-Module PSWriteColor -Scope CurrentUser", proj).map((i) => i.paquetes[0])).toEqual(["NuGet", "PSWriteColor"]);
    expect(installReason([{ gestor: "PowerShell", paquetes: ["Pester"], donde: "usuario" }], proj)).toBe("Alfred quiere instalar en tu PC: Pester (con PowerShell, solo para tu usuario).");
    expect(detectInstalls("uv tool install ruff", proj)).toEqual([{ gestor: "uv tool", paquetes: ["ruff"], donde: "sistema" }]);
    expect(detectInstalls("npx -y cowsay hola", proj)).toEqual([{ gestor: "npx", paquetes: ["cowsay"], donde: "fuera" }]);
    expect(installReason([{ gestor: "winget", paquetes: ["Git.Git"], donde: "sistema" }], proj)).toBe("Alfred quiere instalar en tu PC: Git.Git (con winget, para todo el PC).");
  });

  it("las dependencias del propio proyecto y sus herramientas, no", () => {
    expect(detectInstalls("pnpm install", proj)).toEqual([]);
    expect(detectInstalls("npm install zod", proj)).toEqual([]);
    expect(detectInstalls("npx vitest run", proj)).toEqual([]);
    expect(detectInstalls(`${path.join(proj, ".venv", "Scripts", "pip")} install -r requirements.txt`, proj)).toEqual([]);
    expect(detectInstalls(`cd "${proj}" && pnpm add -D vitest`, proj)).toEqual([]);
  });
});

describe("registro de lo instalado", () => {
  it("apunta qué, dónde y cómo quitarlo", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "datos-"));
    process.env.EXCUBIA_DATA_DIR = dir;
    const { readInstalls, recordInstalls } = await import("./installlog.ts");
    recordInstalls([{ gestor: "npm", paquetes: ["typescript@5"], donde: "sistema" }, { gestor: "pip", paquetes: ["requests"], donde: "sistema" }], { conversacion: "c1", carpeta: proj, comando: "npm i -g typescript@5; pip install requests" }, new Date("2026-12-21T12:00:00Z"));
    const got = readInstalls();
    expect(got.map((i) => i.quitar)).toEqual(["npm uninstall -g typescript", "python -m pip uninstall requests"]);
    expect(got[0]).toMatchObject({ conversacion: "c1", fecha: "2026-12-21T12:00:00.000Z", donde: "sistema" });
    // El reintento de lo mismo no se apunta otra vez.
    recordInstalls([{ gestor: "pip", paquetes: ["requests"], donde: "sistema" }], { conversacion: "c1", carpeta: proj, comando: "pip install requests" });
    expect(readInstalls()).toHaveLength(2);
    delete process.env.EXCUBIA_DATA_DIR;
  });
});

describe("comprobar si ya está instalado solo mira", async () => {
  const { planAllows } = await import("./policy.ts");
  it.each(["npm ls -g cowsay --depth=0", "pip show requests", "python -m pip list", "winget list --id Git.Git", "Get-Module -ListAvailable Pester", "dotnet tool list -g"])("%s", (command) => {
    expect(planAllows("PowerShell", { command })).toBe(true);
  });
  it("instalar no", () => {
    expect(planAllows("PowerShell", { command: "npm i -g cowsay" })).toBe(false);
    expect(planAllows("PowerShell", { command: "winget install Git.Git" })).toBe(false);
  });
});
