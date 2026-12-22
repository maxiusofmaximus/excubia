import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { decide } from "./policy.js";

const folder = path.join(os.homedir(), "Documents", "prueba");
const kind = (command: string) => decide("PowerShell", { command }, folder, { tempDirs: [os.tmpdir()] }).kind;

describe("rutas con variables de entorno", () => {
  process.env.USERPROFILE ??= os.homedir();
  process.env.APPDATA ??= path.join(os.homedir(), "AppData", "Roaming");

  it.each([
    'Set-Content -Path "$env:USERPROFILE\\Desktop\\a.txt" -Value "hola"',
    "Set-Content ${env:USERPROFILE}\\Desktop\\a.txt hola",
    'New-Item "$env:APPDATA\\x\\a.txt"',
    'echo hola > "$USERPROFILE/Desktop/a.txt"',
    'Set-Content -Path (Join-Path $env:USERPROFILE "Desktop\\a.txt") -Value hola',
    '$p = "$env:USERPROFILE\\Desktop\\a.txt"; Set-Content $p hola',
    '$p="C:\\otra\\a.txt"; Remove-Item $p',
    'Set-Content ([Environment]::GetFolderPath("Desktop") + "\\a.txt") hola',
  ])("pide tarjeta: %s", (command) => expect(kind(command)).toBe("ask"));

  it.each([
    'Get-Content "$env:USERPROFILE\\Documents\\nota.txt"',
    '$p = "$env:USERPROFILE\\Desktop"',
    `Set-Content "${folder}\\a.txt" hola`,
    '$p = "a.txt"; Set-Content $p hola',
  ])("sin tarjeta: %s", (command) => expect(kind(command)).toBe("allow"));
});

describe("asignar el resultado de una orden", () => {
  it("la orden de la derecha cuenta", () => expect(kind('$x = Remove-Item "C:\\otra\\a.txt"')).toBe("ask"));
});
