// Motores que hablan ACP (Agent Client Protocol, v1): hoy Opencode (`opencode acp`); después Antigravity
// (`agy acp`). Un proceso por motor, vivo entre mensajes, con una sesión por carpeta. Cada herramienta que
// el motor quiere usar llega como `session/request_permission` y pasa por la misma política que Claude.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { contextPct, type Outbound } from "./protocol.ts";
import { executeCalls } from "./integrations.ts";

export interface AcpSpec {
  /** Nombre para la persona: «Opencode». */
  name: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
  /** Algo que preparar antes de arrancar (p. ej. los ajustes estrictos de Antigravity). */
  prepare?: () => void;
}

/** Lo que el motor quiere hacer, traducido a las herramientas que entiende la política. */
export interface ToolRequest {
  tool: string;
  input: Record<string, unknown>;
}

export type Gate = (req: ToolRequest) => Promise<"allow" | "deny">;

/** Opencode pregunta por todo; así nada se salta la política de Excubia. Sin tocar su configuración global. */
/** El motor que instaló Excubia (su ruta viene en la variable), si existe; si no, el del PATH. */
export function managed(variable: string): string | undefined {
  const p = process.env[variable];
  return p && existsSync(p) ? p : undefined;
}

/** Opencode: el que instaló Excubia, o el del PATH (en Windows es un lanzador .cmd de npm: va por cmd). */
export function opencodeSpec(): AcpSpec {
  const own = managed("EXCUBIA_OPENCODE");
  // Todo pregunta (y así pasa por la política de Excubia). También en cada agente: sus reglas van detrás de las
  // globales y la última que coincide gana; «build» deja, por defecto, actuar fuera de la carpeta.
  // Su herramienta de preguntas, no: salía como una tarjeta con código. Alfred pregunta con líneas DECISIÓN.
  const ask = [{ action: "*", resource: "*", effect: "ask" }, { action: "question", resource: "*", effect: "deny" }];
  const env = { OPENCODE_CONFIG_CONTENT: JSON.stringify({ permissions: ask, agents: { build: { permissions: ask }, general: { permissions: ask }, explore: { permissions: ask } } }) };
  if (own) return { name: "Opencode", command: own, args: ["acp"], env };
  return {
    name: "Opencode",
    command: process.platform === "win32" ? (process.env.ComSpec ?? "cmd.exe") : "opencode",
    args: process.platform === "win32" ? ["/d", "/c", "opencode", "acp"] : ["acp"],
    env,
  };
}

/**
 * Antigravity (`agy acp`) con su propia carpeta de ajustes (`excubia`) en «strict»: pregunta antes de cada
 * acción, también leer y escribir, sin tocar la configuración global ni el inicio de sesión de la persona.
 */
export function antigravitySpec(): AcpSpec {
  const installed = path.join(process.env.LOCALAPPDATA ?? path.join(homedir(), "AppData", "Local"), "agy", "bin", "agy.exe");
  const command = process.env.EXCUBIA_AGY ?? (existsSync(installed) ? installed : "agy");
  return { name: "Antigravity", command, args: ["acp", "--cli_dir_name", "excubia"], prepare: ensureAntigravityStrict };
}

function ensureAntigravityStrict(): void {
  const dir = path.join(homedir(), ".gemini", "antigravity-cli", "excubia");
  const file = path.join(dir, "settings.json");
  let current: Record<string, unknown> = {};
  try {
    current = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    /* no existe todavía */
  }
  if (current.toolPermission === "strict") return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, `${JSON.stringify({ ...current, toolPermission: "strict" }, null, 2)}\n`);
}

/** Traduce una petición ACP (nombre y rawInput de Opencode) a una herramienta de la política. */
export function toToolRequest(toolCall: { name?: string; kind?: string; rawInput?: Record<string, unknown>; args?: Record<string, unknown>; locations?: Array<{ path: string }> }): ToolRequest {
  // Opencode manda rawInput en minúsculas (command, cwd, path); Antigravity, args con mayúsculas (CommandLine, Cwd, Path).
  const raw = { ...(toolCall.args ?? {}), ...(toolCall.rawInput ?? {}) };
  const name = (toolCall.name ?? "").toLowerCase();
  const pathKey = Object.keys(raw).find((k) => /^(path|filepath|file_path|absolutepath|targetfile|directorypath|searchpath|searchdirectory)$/i.test(k));
  const firstPath = ((pathKey ? raw[pathKey] : undefined) ?? toolCall.locations?.[0]?.path) as string | undefined;
  // Una herramienta de un servidor MCP pedida con su servidor y su nombre (Antigravity la manda como «execute» sin
  // comando): se decide como esa herramienta, con su tarjeta («Quiere crear un borrador en tu Gmail…»).
  const serverKey = Object.keys(raw).find((k) => /^(server|servername|server_name|mcpserver|mcp_server)$/i.test(k));
  const toolKey = Object.keys(raw).find((k) => /^(tool|toolname|tool_name|mcptool|mcp_tool)$/i.test(k));
  if (serverKey && toolKey && typeof raw[serverKey] === "string" && typeof raw[toolKey] === "string") {
    // Antigravity (call_mcp_tool) manda cada valor como JSON en texto: «"gmail_excubia"» y los argumentos como objeto codificado.
    const unjson = (v: unknown): unknown => {
      if (typeof v !== "string") return v;
      try {
        return /^\s*["{[]/.test(v) ? JSON.parse(v) : v;
      } catch {
        return v;
      }
    };
    const args = unjson(Object.entries(raw).find(([k]) => /^(arguments|args|input|params|parameters)$/i.test(k))?.[1]);
    return { tool: `mcp__${String(unjson(raw[serverKey]))}__${String(unjson(raw[toolKey]))}`, input: args && typeof args === "object" ? (args as Record<string, unknown>) : {} };
  }
  const mcpName = /^mcp__.+__.+$/.test(toolCall.name ?? "") ? toolCall.name : undefined;
  if (mcpName) return { tool: mcpName, input: raw };
  if (name === "shell" || name === "bash" || name === "run_command" || toolCall.kind === "execute") {
    const cmd = String(raw.command ?? raw.CommandLine ?? raw.commandLine ?? "");
    const cwd = raw.cwd ?? raw.Cwd ? String(raw.cwd ?? raw.Cwd) : undefined;
    return { tool: "Bash", input: { command: cwd ? `cd "${cwd}" && ${cmd}` : cmd } };
  }
  if (["write", "edit", "patch", "multiedit", "write_file", "replace_file_content", "multi_replace_file_content"].includes(name) || toolCall.kind === "edit") return { tool: "Write", input: { file_path: firstPath ?? "" } };
  if (["read", "list", "ls", "view_file", "list_dir", "view_file_outline"].includes(name) || toolCall.kind === "read") return { tool: "Read", input: { file_path: firstPath ?? "" } };
  if (["glob", "grep", "search", "grep_search", "find_by_name", "codebase_search"].includes(name) || toolCall.kind === "search") return { tool: "Grep", input: { path: firstPath ?? "" } };
  if (["webfetch", "websearch", "fetch"].includes(name) || toolCall.kind === "fetch") return { tool: "WebFetch", input: raw };
  if (name === "todowrite" || name === "todoread") return { tool: "TodoWrite", input: raw };
  return { tool: `${toolCall.name ?? "herramienta"}`, input: raw };
}

/** Un servidor MCP por http, como lo pide ACP (McpServerHttp). */
export interface AcpMcpServer {
  type: "http";
  name: string;
  url: string;
  headers: Array<{ name: string; value: string }>;
}

/** Lo que hizo Opencode con «execute», para el historial: «context7 · resolve-library-id» o que buscó herramientas. */
export function integrationSummary(code: string): string {
  const calls = executeCalls(code);
  return calls?.length ? calls.map((c) => c.replace(/^mcp__(.+?)__/, "$1 · ")).join(", ") : "busca herramientas de las integraciones";
}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };

/** Si no se pudo recuperar la sesión del motor (se reinició), lo último hablado va delante del mensaje. */
export function withRecap(text: string, recap?: string): string {
  return recap ? `(Excubia se reinició y el motor no conservó esta conversación; esto es lo último que hablamos.)\n\n${recap}\n\n---\n\n${text}` : text;
}

/**
 * Espera la respuesta del motor, pero si la persona pulsa Parar y el motor no contesta al «session/cancel» en
 * unos segundos (un proveedor colgado), el turno se da por parado igual: antes se quedaba «Trabajando…» para siempre.
 */
export function untilStopped<T>(work: Promise<T>, signal: AbortSignal, graceMs = 5000): Promise<T | { stopReason: "cancelled" }> {
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onAbort = () => {
      timer = setTimeout(() => resolve({ stopReason: "cancelled" }), graceMs);
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (v) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}

export class AcpEngine {
  private child?: ChildProcessWithoutNullStreams;
  private nextId = 0;
  private pending = new Map<number, Pending>();
  /** Sesión del motor por conversación de Excubia. */
  private sessions = new Map<string, string>();
  /** Quién escucha cada sesión: varias conversaciones pueden trabajar a la vez. */
  private listeners = new Map<string, { update: (u: Record<string, unknown>) => void; permission: (p: Record<string, unknown>) => Promise<unknown> }>();
  private ready?: Promise<void>;
  /** Si el motor elige modelo con session/set_model (Antigravity) en vez de la opción «model» (Opencode). */
  private usesSetModel = false;
  /** Si el motor sabe reabrir una sesión guardada (session/load) tras reiniciarse. */
  private canLoad = false;
  /** Si el motor acepta servidores MCP por http (las integraciones). */
  private mcpHttp = false;
  /** Con qué integraciones se abrió la sesión de cada conversación: si cambian, se reabre con las nuevas. */
  private sessionMcp = new Map<string, string>();

  private spec: AcpSpec;

  constructor(spec: AcpSpec) {
    this.spec = spec;
  }

  private start(): Promise<void> {
    if (this.ready) return this.ready;
    this.spec.prepare?.();
    const child = spawn(this.spec.command, this.spec.args, { env: { ...process.env, ...this.spec.env }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    this.child = child;
    let buf = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d: string) => {
      buf += d;
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        void this.handle(line);
      }
    });
    child.stderr.resume();
    const died = (why: string) => {
      // Cierre tardío del proceso que se sustituyó (cuenta nueva): el de ahora no se toca.
      if (this.child && this.child !== child) return;
      for (const p of this.pending.values()) p.reject(new Error(why));
      this.pending.clear();
      this.sessions.clear();
      this.sessionMcp.clear();
      this.ready = undefined;
      this.child = undefined;
    };
    child.on("exit", (code) => died(`${this.spec.name} se cerró (código ${code}).`));
    child.on("error", (err) => died(`No se pudo arrancar ${this.spec.name}: ${err.message}`));
    this.ready = this.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: "excubia", title: "Excubia", version: "3.1.0" },
    }).then((r) => {
      this.canLoad = r?.agentCapabilities?.loadSession === true;
      this.mcpHttp = r?.agentCapabilities?.mcpCapabilities?.http === true;
    });
    return this.ready;
  }

  private request(method: string, params: unknown): Promise<any> {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      if (!this.child) return reject(new Error(`${this.spec.name} no está en marcha.`));
      this.pending.set(id, { resolve, reject });
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  private reply(id: unknown, result: unknown): void {
    this.child?.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
  }

  private async handle(line: string): Promise<void> {
    let m: any;
    try {
      m = JSON.parse(line);
    } catch {
      return;
    }
    if (m.id !== undefined && !m.method) {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.error) p.reject(new Error(m.error.message ?? "Error del motor"));
      else p.resolve(m.result);
      return;
    }
    const who = this.listeners.get(String(m.params?.sessionId ?? ""));
    if (m.method === "session/update") who?.update(m.params?.update ?? {});
    else if (m.method === "session/request_permission") this.reply(m.id, await (who?.permission(m.params) ?? { outcome: { outcome: "cancelled" } }));
    else if (m.id !== undefined) this.reply(m.id, null);
  }

  /** Olvida la sesión de esa clave: el siguiente mensaje empieza una nueva (el juez, cada vez limpio). */
  forget(key: string): void {
    this.sessions.delete(key);
    this.sessionMcp.delete(key);
  }

  /** Corre un mensaje en la sesión de esa carpeta y traduce lo que pasa a eventos de Excubia. */
  async prompt(opts: { key: string; text: string; folder: string; model?: string; preamble?: string; resume?: string; recap?: string; mcp?: { key: string; servers: AcpMcpServer[] }; send: (m: Outbound) => void; gate: Gate; signal: AbortSignal }): Promise<void> {
    const { send, gate } = opts;
    clearTimeout(this.idleTimer);
    this.restartIfIdle();
    await this.start();
    const mcpServers = this.mcpHttp ? (opts.mcp?.servers ?? []) : [];
    const mcpKey = this.mcpHttp ? (opts.mcp?.key ?? "") : "";
    let sessionId = this.sessions.get(opts.key);
    // Cambiaron las integraciones: la misma sesión se reabre con los servidores nuevos (o, si no sabe, una nueva).
    let reopen: string | undefined;
    if (sessionId && (this.sessionMcp.get(opts.key) ?? "") !== mcpKey) {
      reopen = sessionId;
      sessionId = undefined;
      this.sessions.delete(opts.key);
    }
    if (!sessionId && reopen && this.canLoad) {
      try {
        await this.request("session/load", { sessionId: reopen, cwd: opts.folder, mcpServers });
        sessionId = reopen;
        this.sessions.set(opts.key, sessionId);
        this.sessionMcp.set(opts.key, mcpKey);
      } catch {
        // No se pudo: sigue en una nueva, con lo último hablado.
      }
    }
    // Tras reiniciarse, reabrir la sesión que Excubia recuerda (su historial se repite sin oyente: no se muestra).
    if (!sessionId && opts.resume && this.canLoad) {
      try {
        const s = await this.request("session/load", { sessionId: opts.resume, cwd: opts.folder, mcpServers });
        sessionId = opts.resume;
        this.sessions.set(opts.key, sessionId);
        this.sessionMcp.set(opts.key, mcpKey);
        this.announceModels(s, opts.send);
      } catch {
        // No la tiene: se sigue en una nueva, con lo último hablado.
      }
    }
    const fresh = !sessionId;
    const lost = fresh && (!!opts.resume || !!reopen);
    if (!sessionId) {
      const s = await this.request("session/new", { cwd: opts.folder, mcpServers });
      sessionId = String(s.sessionId);
      this.sessions.set(opts.key, sessionId);
      this.sessionMcp.set(opts.key, mcpKey);
      this.announceModels(s, opts.send);
    }
    if (opts.model) {
      if (this.usesSetModel) await this.request("session/set_model", { sessionId, modelId: opts.model }).catch(() => undefined);
      else this.announceModels(await this.request("session/set_config_option", { sessionId, configId: "model", value: opts.model }).catch(() => undefined), opts.send);
    }
    send({ type: "session", sessionId });

    let text = "";
    let cost: number | undefined;
    let ctxUsed: number | undefined;
    let ctxSize: number | undefined;
    let denied = 0;
    let spokeAfterDeny = true;
    const refused: string[] = [];
    const shown = new Set<string>();
    // Las actualizaciones no repiten el nombre ni el tipo: se guardan del primer aviso de cada herramienta.
    const calls = new Map<string, Record<string, unknown>>();
    const flush = () => {
      if (text.trim()) send({ type: "text", text: text.trim() });
      text = "";
    };
    const onUpdate = (u: Record<string, unknown>) => {
      switch (u.sessionUpdate) {
        case "agent_message_chunk":
          text += (u.content as { text?: string } | undefined)?.text ?? "";
          spokeAfterDeny = true;
          break;
        case "tool_call":
          calls.set(String(u.toolCallId), { name: u.name, kind: u.kind, args: u.args });
          break;
        case "tool_call_update": {
          const id = String(u.toolCallId);
          const merged = { ...calls.get(id), ...Object.fromEntries(Object.entries(u).filter(([, v]) => v !== undefined)) };
          if (!shown.has(id) && (u.status === "in_progress" || u.status === "completed")) {
            shown.add(id);
            flush();
            const req = toToolRequest(merged as never);
            const summary = req.tool === "execute" ? integrationSummary(String(req.input.code ?? "")) : String(req.input.command ?? req.input.file_path ?? req.input.path ?? u.title ?? "");
            send({ type: "tool", name: req.tool, summary: summary.slice(0, 200) });
          }
          break;
        }
        case "usage_update":
          cost = (u.cost as { amount?: number } | undefined)?.amount ?? cost;
          ctxUsed = typeof u.used === "number" ? u.used : ctxUsed;
          ctxSize = typeof u.size === "number" ? u.size : ctxSize;
          break;
      }
    };
    const onPermission = async (p: Record<string, unknown>) => {
      const params = p as { toolCall: Record<string, unknown>; options: Array<{ optionId: string; kind: string }> };
      flush(); // lo que dijo antes de pedirlo acompaña a la tarjeta
      const req = toToolRequest(params.toolCall as never);
      const verdict = await gate(req);
      if (verdict === "deny") {
        denied++;
        spokeAfterDeny = false;
        refused.push(`${req.tool} «${String(req.input.command ?? req.input.file_path ?? req.input.path ?? "").slice(0, 150)}»`);
      }
      const want = verdict === "allow" ? "allow_once" : "reject_once";
      const opt = params.options.find((o) => o.kind === want);
      return opt ? { outcome: { outcome: "selected", optionId: opt.optionId } } : { outcome: { outcome: "cancelled" } };
    };
    this.listeners.set(sessionId, { update: onUpdate, permission: onPermission });
    const cancel = () => void this.request("session/cancel", { sessionId }).catch(() => undefined);
    opts.signal.addEventListener("abort", cancel, { once: true });
    try {
      // ACP no tiene «prompt de sistema»: las instrucciones de Alfred van delante del primer mensaje.
      const said = lost ? withRecap(opts.text, opts.recap) : opts.text;
      const body = fresh && opts.preamble ? `<instrucciones>\n${opts.preamble}\n</instrucciones>\n\nMensaje de la persona:\n${said}` : said;
      let r = await untilStopped(this.request("session/prompt", { sessionId, prompt: [{ type: "text", text: body }] }), opts.signal);
      flush();
      // Estos motores cortan el turno cuando se rechaza un paso. Como con Claude, Alfred sigue sin ese paso y
      // termina con un resumen (hasta dos veces; si vuelve a cortarse, se le dice a la persona).
      for (let again = 0; again < 2 && denied > 0 && (!spokeAfterDeny || r?.stopReason !== "end_turn") && !opts.signal.aborted; again++) {
        denied = 0;
        spokeAfterDeny = true;
        const follow = `No se permitió: ${refused.join("; ")}. No lo repitas ni lo intentes por otro camino. Sigue con lo que falta sin ese paso y, al terminar, resume lo que hiciste, cómo usarlo y qué quedó pendiente.`;
        refused.length = 0;
        r = await untilStopped(this.request("session/prompt", { sessionId, prompt: [{ type: "text", text: follow }] }), opts.signal);
        flush();
      }
      if (denied > 0 && (!spokeAfterDeny || r?.stopReason !== "end_turn"))
        send({ type: "text", text: `${this.spec.name} paró el turno al rechazarse un paso. Dime cómo seguir.` });
      send({ type: "done", sessionId, result: r?.stopReason === "end_turn" ? "ok" : undefined, costUsd: cost, contextPct: contextPct(ctxUsed, ctxSize) });
    } finally {
      opts.signal.removeEventListener("abort", cancel);
      this.listeners.delete(sessionId);
      this.sleepWhenIdle();
    }
  }

  /** Abre una sesión de prueba (en la carpeta temporal) solo para saber qué modelos ofrece el motor. */
  async listModels(cwd: string, send: (m: Outbound) => void): Promise<void> {
    await this.start();
    const s = await this.request("session/new", { cwd, mcpServers: [] });
    this.announceModels(s, send);
    this.sleepWhenIdle();
  }

  /** Los modelos que ofrece el motor, para que la persona elija en la cabecera. */
  private announceModels(result: unknown, send: (m: Outbound) => void): void {
    const r = result as { models?: { availableModels?: Array<{ modelId: string; name: string }>; currentModelId?: string }; configOptions?: unknown } | undefined;
    if (r?.models?.availableModels?.length) {
      this.usesSetModel = true;
      send({ type: "models", engine: this.spec.name.toLowerCase(), current: r.models.currentModelId, options: r.models.availableModels.map((m) => ({ value: m.modelId, name: m.name })) });
      return;
    }
    const model = (r?.configOptions as Array<{ id: string; currentValue?: string; options?: Array<{ value: string; name: string }> }> | undefined)?.find((o) => o.id === "model");
    if (model?.options) send({ type: "models", engine: this.spec.name.toLowerCase(), current: model.currentValue, options: model.options.map((o) => ({ value: o.value, name: o.name })) });
  }

  stop(): void {
    this.child?.kill();
  }

  /** Cambió la cuenta o la clave: el proceso se reinicia (sin sesiones viejas) en cuanto no esté trabajando,
   *  para que vea los modelos nuevos sin reiniciar Excubia. */
  private stale = false;
  refresh(): void {
    this.stale = true;
    this.restartIfIdle();
  }
  /** Sin uso durante un rato, el proceso del motor se cierra (la sesión se reabre al volver: session/load,
   *  thread/resume). Así un motor que solo se abrió para listar modelos no se queda ocupando memoria. */
  private idleTimer?: ReturnType<typeof setTimeout>;
  private sleepWhenIdle(): void {
    clearTimeout(this.idleTimer);
    const ms = Number(process.env.EXCUBIA_ENGINE_IDLE_MIN ?? 10) * 60_000;
    this.idleTimer = setTimeout(() => {
      if (this.listeners.size > 0) return this.sleepWhenIdle();
      this.sessions.clear();
      this.child?.kill();
      this.child = undefined;
      this.ready = undefined;
    }, ms);
    this.idleTimer.unref?.();
  }

  private restartIfIdle(): void {
    if (!this.stale || this.listeners.size > 0) return;
    this.stale = false;
    for (const p of this.pending.values()) p.reject(new Error("El motor se reinició con la cuenta nueva."));
    this.pending.clear();
    this.sessions.clear();
    this.child?.kill();
    this.child = undefined;
    this.ready = undefined;
  }
}
