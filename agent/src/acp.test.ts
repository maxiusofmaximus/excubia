import { describe, expect, it } from "vitest";
import { toToolRequest } from "./acp.ts";
import { decide } from "./policy.ts";

const folder = "D:\\trabajo\\proyecto";

describe("ACP: lo que pide Opencode pasa por la misma política", () => {
  it("shell se traduce a Bash con su carpeta de trabajo", () => {
    const r = toToolRequest({ name: "shell", kind: "execute", rawInput: { command: "git --version", cwd: folder } });
    expect(r).toEqual({ tool: "Bash", input: { command: `cd "${folder}" && git --version` } });
    expect(decide(r.tool, r.input, folder)).toEqual({ kind: "allow" });
  });

  it("escribir fuera de la carpeta pide tarjeta; dentro, no", () => {
    const fuera = toToolRequest({ name: "write", kind: "edit", rawInput: { path: "C:\\otro\\a.txt", content: "x" } });
    expect(decide(fuera.tool, fuera.input, folder).kind).toBe("ask");
    const dentro = toToolRequest({ name: "write", kind: "edit", rawInput: { path: `${folder}\\nota.txt` } });
    expect(decide(dentro.tool, dentro.input, folder)).toEqual({ kind: "allow" });
  });

  it("un git push desde Opencode también para", () => {
    const r = toToolRequest({ name: "shell", rawInput: { command: "git push origin main", cwd: folder } });
    expect(decide(r.tool, r.input, folder).kind).toBe("ask");
  });

  it("leer un .env pide tarjeta y una regla «Nunca» bloquea", () => {
    const env = toToolRequest({ name: "read", kind: "read", locations: [{ path: `${folder}\\.env` }] });
    expect(decide(env.tool, env.input, folder).kind).toBe("ask");
    const r = toToolRequest({ name: "read", rawInput: { filePath: "C:\\Users\\yo\\Downloads\\x.sql.gz" } });
    expect(decide(r.tool, r.input, folder, { never: ["C:\\Users\\yo\\Downloads\\*.sql.gz"] }).kind).toBe("deny");
  });

  it("Antigravity: run_command (PowerShell) y write_file con argumentos en mayúsculas", () => {
    const cmd = toToolRequest({ name: "run_command", kind: "execute", args: { CommandLine: "git --version; Get-ChildItem", Cwd: folder } });
    expect(cmd).toEqual({ tool: "Bash", input: { command: `cd "${folder}" && git --version; Get-ChildItem` } });
    expect(decide(cmd.tool, cmd.input, folder)).toEqual({ kind: "allow" });
    const w = toToolRequest({ name: "write_file", kind: "edit", args: { Path: "C:\\otro\\nota.txt", Content: "hola" } });
    expect(w).toEqual({ tool: "Write", input: { file_path: "C:\\otro\\nota.txt" } });
    expect(decide(w.tool, w.input, folder).kind).toBe("ask");
    const r = toToolRequest({ name: "view_file", args: { AbsolutePath: `${folder}\\.env` } });
    expect(decide(r.tool, r.input, folder).kind).toBe("ask");
  });
});

describe("Parar con un proveedor colgado", () => {
  it("si el motor no contesta al cancelar, el turno se da por parado a los pocos segundos", async () => {
    const { untilStopped } = await import("./acp.ts");
    const ctl = new AbortController();
    const never = new Promise<{ stopReason: string }>(() => undefined);
    const p = untilStopped(never, ctl.signal, 20);
    ctl.abort();
    expect(await p).toEqual({ stopReason: "cancelled" });
    // Sin parar, espera la respuesta del motor.
    expect(await untilStopped(Promise.resolve({ stopReason: "end_turn" }), new AbortController().signal, 20)).toEqual({ stopReason: "end_turn" });
  });
});
