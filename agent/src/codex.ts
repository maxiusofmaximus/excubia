// Motor ChatGPT: Codex App Server (`codex app-server`, JSON-RPC por stdio, sin campo "jsonrpc").
// Inicia sesión con la cuenta de ChatGPT de la persona («codex login»). Un proceso vivo, un hilo por carpeta.
// Codex pregunta (approvalPolicy «untrusted») y cada petición pasa por la misma política que los demás motores.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { untilStopped } from "./acp.ts";
import { withRecap } from "./acp.ts";
import { contextPct, type Outbound } from "./protocol.ts";
import type { Gate } from "./acp.ts";
import { unwrapShell } from "./policy.ts";
import { managed } from "./acp.ts";

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void };

/** Resumen corto de un comando de Codex: sin el `pwsh.exe -Command "..."` que lo envuelve. */
export function shortCommand(command: string): string {
  return unwrapShell(command).slice(0, 200);
}

export class CodexEngine {
  private child?: ChildProcessWithoutNullStreams;
  private nextId = 0;
  private pending = new Map<number, Pending>();
  /** Hilo de Codex por conversación de Excubia. */
  private threads = new Map<string, { id: string; model?: string; mcp?: string }>();
  /** Quién escucha cada hilo: varias conversaciones pueden trabajar a la vez. */
  private listeners = new Map<string, { note: (method: string, params: any) => void; request: (method: string, params: any) => Promise<unknown> }>();
  private ready?: Promise<void>;
  /** Cómo quedó cada servidor MCP de cada hilo: Codex lo avisa una vez, a menudo antes de que empiece el turno. */
  private mcpStates = new Map<string, Map<string, string>>();

  private start(): Promise<void> {
    if (this.ready) return this.ready;
    // El Codex que instaló Excubia va directo; el del PATH (lanzador .cmd de npm), por cmd.
    const own = managed("EXCUBIA_CODEX");
    const exe = own ?? "codex";
    const child = own
      ? spawn(own, ["app-server"], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true })
      : process.platform === "win32"
        ? spawn(process.env.ComSpec ?? "cmd.exe", ["/d", "/c", exe, "app-server"], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true })
        : spawn(exe, ["app-server"], { stdio: ["pipe", "pipe", "pipe"] });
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
      this.threads.clear();
      this.mcpStates.clear();
      this.ready = undefined;
      this.child = undefined;
    };
    child.on("exit", (code) => died(`ChatGPT (Codex) se cerró (código ${code}).`));
    child.on("error", (err) => died(`No se pudo arrancar Codex: ${err.message}`));
    this.ready = this.request("initialize", { clientInfo: { name: "excubia", title: "Excubia", version: "3.1.0" }, capabilities: null }).then(() => {
      this.child?.stdin.write(`${JSON.stringify({ method: "initialized" })}\n`);
    });
    return this.ready;
  }

  private request(method: string, params: unknown): Promise<any> {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      if (!this.child) return reject(new Error("Codex no está en marcha."));
      this.pending.set(id, { resolve, reject });
      this.child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    });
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
      if (m.error) p.reject(new Error(m.error.message ?? "Error de Codex"));
      else p.resolve(m.result);
      return;
    }
    if (m.method && m.id !== undefined) {
      try {
        const who = this.listeners.get(String(m.params?.threadId ?? ""));
        const result = await (who?.request(m.method, m.params) ?? Promise.reject(new Error("sin turno activo")));
        this.child?.stdin.write(`${JSON.stringify({ id: m.id, result })}\n`);
      } catch (err) {
        this.child?.stdin.write(`${JSON.stringify({ id: m.id, error: { code: -32601, message: err instanceof Error ? err.message : String(err) } })}\n`);
      }
      return;
    }
    if (m.method) {
      const id = m.params?.threadId;
      const mcp = m.method === MCP_STATUS ? mcpState(m.params) : undefined;
      if (mcp) {
        const key = String(id ?? "");
        this.mcpStates.set(key, (this.mcpStates.get(key) ?? new Map()).set(mcp.name, mcp.status));
      }
      if (id) this.listeners.get(String(id))?.note(m.method, m.params);
      // Avisos sin hilo (p. ej. un error general): a todas las conversaciones en marcha.
      else for (const l of this.listeners.values()) l.note(m.method, m.params);
    }
  }

  /** Los modelos que ofrece la cuenta de ChatGPT, para la cabecera. */
  async listModels(send: (m: Outbound) => void): Promise<void> {
    await this.start();
    const r = await this.request("model/list", { includeHidden: false });
    const data = (r?.data ?? []) as Array<{ id: string; model: string; displayName: string; hidden: boolean }>;
    send({ type: "models", engine: "chatgpt", options: data.filter((d) => !d.hidden).map((d) => ({ value: d.model ?? d.id, name: d.displayName ?? d.model })) });
    this.sleepWhenIdle();
  }

  /** Cambió la cuenta o la clave: se reinicia (sin hilos viejos) en cuanto no esté trabajando. */
  private stale = false;
  /** Los hilos empezados con la cuenta de ahora. Sin cambio de cuenta desde que arrancó Excubia, vale cualquiera. */
  private ofThisAccount?: Set<string>;
  refresh(): void {
    this.ofThisAccount = new Set();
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
      this.threads.clear();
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
    this.threads.clear();
    this.child?.kill();
    this.child = undefined;
    this.ready = undefined;
  }

  /** Olvidar el hilo de una clave (el juez empieza limpio cada vez). */
  forget(key: string): void {
    this.threads.delete(key);
  }

  async prompt(opts: { key: string; text: string; folder: string; model?: string; preamble?: string; resume?: string; recap?: string; mcp?: { key: string; config: Record<string, unknown> }; onMcp?: (servers: Array<{ name: string; status: string }>) => void; send: (m: Outbound) => void; gate: Gate; signal: AbortSignal }): Promise<void> {
    const { send, gate } = opts;
    // Las integraciones (servidores MCP de solo lectura) van en la configuración del hilo.
    const mcpKey = opts.mcp?.key ?? "";
    const config = opts.mcp && Object.keys(opts.mcp.config).length ? { config: opts.mcp.config } : {};
    clearTimeout(this.idleTimer);
    this.restartIfIdle();
    await this.start();
    let thread = this.threads.get(opts.key);
    const settings = { cwd: opts.folder, approvalPolicy: "untrusted", sandbox: "danger-full-access", developerInstructions: opts.preamble, ...(opts.model ? { model: opts.model } : {}), ...config };
    // Tras reiniciarse, Codex carga el hilo guardado en disco (thread/resume).
    let lost = false;
    // Un hilo de otra cuenta lleva razonamiento cifrado que esta no puede leer: hilo nuevo con lo último hablado.
    if (!thread && opts.resume && this.ofThisAccount && !this.ofThisAccount.has(opts.resume)) lost = true;
    else if (!thread && opts.resume) {
      try {
        const t = await this.request("thread/resume", { threadId: opts.resume, ...settings });
        thread = { id: String(t.thread.id), model: opts.model, mcp: mcpKey };
        this.threads.set(opts.key, thread);
      } catch {
        lost = true;
      }
    }
    if (!thread || (opts.model && thread.model !== opts.model) || (thread.mcp ?? "") !== mcpKey) {
      if (thread) lost = true; // otro modelo u otras integraciones = hilo nuevo: que lleve lo último hablado
      // Codex pregunta por todo lo que no sea leer de forma segura; Excubia decide con su política.
      const t = await this.request("thread/start", {
        cwd: opts.folder,
        approvalPolicy: "untrusted",
        sandbox: "danger-full-access",
        developerInstructions: opts.preamble,
        ...(opts.model ? { model: opts.model } : {}),
        ...config,
      });
      thread = { id: String(t.thread.id), model: opts.model, mcp: mcpKey };
      this.threads.set(opts.key, thread);
    }
    this.ofThisAccount?.add(thread.id);
    send({ type: "session", sessionId: thread.id });
    for (const key of ["", thread.id]) {
      const known = this.mcpStates.get(key);
      if (known) opts.onMcp?.([...known].map(([name, status]) => ({ name, status })));
    }

    const fileChanges = new Map<string, string[]>();
    let turnId: string | undefined;
    const refused: string[] = [];
    let spokeAfterDeny = true;
    let finished!: (err?: string) => void;
    let done!: Promise<string | undefined>;
    const nextTurn = () => (done = new Promise<string | undefined>((r) => (finished = r)));
    nextTurn();

    let ctxUsed: number | undefined;
    let ctxSize: number | undefined;
    const onNote = (method: string, p: any) => {
      if (method === "thread/tokenUsage/updated") {
        ctxUsed = p.tokenUsage?.last?.totalTokens ?? ctxUsed;
        ctxSize = p.tokenUsage?.modelContextWindow ?? ctxSize;
      } else if (method === MCP_STATUS) {
        const mcp = mcpState(p);
        if (mcp) opts.onMcp?.([mcp]);
      } else if (method === "thread/compacted") send({ type: "compacted" });
      else if (method === "item/started") {
        const it = p.item;
        if (it.type === "contextCompaction") send({ type: "compacted" });
        if (it.type === "commandExecution") send({ type: "tool", name: "Bash", summary: shortCommand(String(it.command ?? "")) });
        else if (it.type === "fileChange") {
          const paths = (it.changes ?? []).map((c: { path: string }) => c.path);
          fileChanges.set(it.id, paths);
          send({ type: "tool", name: "Write", summary: paths.join(", ").slice(0, 200) });
        } else if (it.type === "webSearch") send({ type: "tool", name: "WebSearch", summary: String(it.query ?? "") });
        else if (it.type === "mcpToolCall") send({ type: "tool", name: String(it.tool ?? "mcp"), summary: String(it.server ?? "") });
      } else if (method === "item/completed" && p.item?.type === "agentMessage" && p.item.text) {
        spokeAfterDeny = true;
        send({ type: "text", text: String(p.item.text) });
      } else if (method === "turn/completed") finished(p.turn?.error ? String(p.turn.error.message ?? JSON.stringify(p.turn.error)) : undefined);
      // «Reconnecting… 2/5» y parecidos llegan con willRetry: Codex reintenta solo y el turno sigue; no es el final.
      else if (method === "error" && isFinalError(p)) finished(String(p?.error?.message ?? p?.message ?? "Error de Codex"));
    };

    const onRequest = async (method: string, p: any): Promise<unknown> => {
      const verdict = async (tool: string, input: Record<string, unknown>) => {
        const v = await gate({ tool, input });
        if (v === "deny") {
          refused.push(`${tool} «${String(input.command ?? input.file_path ?? "").slice(0, 150)}»`);
          spokeAfterDeny = false;
        }
        return v;
      };
      if (method === "item/commandExecution/requestApproval") {
        const cmd = String(p.command ?? "");
        const v = await verdict("Bash", { command: p.cwd ? `cd "${p.cwd}" && ${cmd}` : cmd });
        return { decision: v === "allow" ? "accept" : "decline" };
      }
      if (method === "item/fileChange/requestApproval") {
        const paths = fileChanges.get(p.itemId) ?? [];
        for (const file of paths.length ? paths : [p.grantRoot ?? opts.folder]) {
          if ((await verdict("Write", { file_path: file })) === "deny") return { decision: "decline" };
        }
        return { decision: "accept" };
      }
      if (method === "execCommandApproval") {
        const cmd = (p.command as string[]).join(" ");
        const v = await verdict("Bash", { command: `cd "${p.cwd}" && ${cmd}` });
        return { decision: v === "allow" ? "approved" : { denied: { rejection: "Rechazado por Excubia." } } };
      }
      if (method === "applyPatchApproval") {
        const files = Object.keys(p.fileChanges ?? {});
        for (const file of files) if ((await verdict("Write", { file_path: file })) === "deny") return { decision: { denied: { rejection: "Rechazado por Excubia." } } };
        return { decision: "approved" };
      }
      if (method === "mcpServer/elicitation/request") {
        // Codex pide permiso para una herramienta de una integración: la misma política y tarjeta que en los demás motores.
        const call = mcpApprovalCall(p);
        if (!call) return { action: "decline", content: null, _meta: null };
        return (await verdict(call.tool, call.input)) === "allow" ? { action: "accept", content: {}, _meta: null } : { action: "decline", content: null, _meta: null };
      }
      // Pedir permisos extra o preguntas a la persona: por ahora no; Codex sigue sin ellos.
      throw new Error(`Excubia todavía no admite ${method}.`);
    };

    this.listeners.set(thread.id, { note: onNote, request: onRequest });
    const cancel = () => {
      if (turnId) void this.request("turn/interrupt", { threadId: thread!.id, turnId }).catch(() => undefined);
    };
    opts.signal.addEventListener("abort", cancel, { once: true });
    try {
      let text = lost ? withRecap(opts.text, opts.recap) : opts.text;
      // Si cierra el turno justo después de un «No», se le pide (hasta 2 veces) que siga sin ese paso, igual que en ACP.
      for (let round = 0; ; round++) {
        const r = await this.request("turn/start", { threadId: thread.id, input: [{ type: "text", text, text_elements: [] }] });
        turnId = r?.turn?.id;
        // Con Parar y un turno que no se deja interrumpir, se da por parado a los pocos segundos.
        const err = await untilStopped(done, opts.signal);
        if (typeof err === "string" && err) throw new Error(err);
        if (spokeAfterDeny || !refused.length || opts.signal.aborted) break;
        if (round >= 2) {
          send({ type: "text", text: "ChatGPT paró al rechazarse un paso. Dime cómo seguir." });
          break;
        }
        text = `No se permitió: ${refused.join("; ")}. No lo repitas ni lo intentes por otro camino. Sigue con lo que falta sin ese paso y, al terminar, resume lo que hiciste, cómo usarlo y qué quedó pendiente.`;
        refused.length = 0;
        spokeAfterDeny = true;
        nextTurn();
      }
      send({ type: "done", sessionId: thread.id, result: "ok", contextPct: contextPct(ctxUsed, ctxSize) });
    } finally {
      opts.signal.removeEventListener("abort", cancel);
      this.listeners.delete(thread.id);
      this.sleepWhenIdle();
    }
  }
}

/** La herramienta y sus argumentos de una petición de permiso de Codex para una herramienta MCP; otra cosa, nada. */
export function mcpApprovalCall(p: any): { tool: string; input: Record<string, unknown> } | undefined {
  const meta = p?._meta;
  if (meta?.codex_approval_kind !== "mcp_tool_call" || typeof meta.tool_name !== "string" || typeof p.serverName !== "string") return undefined;
  const tool = meta.tool_name.startsWith("mcp__") ? meta.tool_name : `mcp__${p.serverName}__${meta.tool_name}`;
  const input = meta.tool_params && typeof meta.tool_params === "object" && !Array.isArray(meta.tool_params) ? (meta.tool_params as Record<string, unknown>) : {};
  return { tool, input };
}

const MCP_STATUS = "mcpServer/startupStatus/updated";

/** Un aviso de arranque de un servidor MCP, con los nombres de estado que usa Excubia; «arrancando» aún no dice nada. */
export function mcpState(p: { name?: unknown; status?: unknown; failureReason?: unknown } | undefined): { name: string; status: string } | undefined {
  if (typeof p?.name !== "string") return undefined;
  if (p.status === "ready") return { name: p.name, status: "connected" };
  if (p.status === "failed") return { name: p.name, status: p.failureReason === "reauthenticationRequired" ? "needs-auth" : "failed" };
  return undefined;
}

/** Un aviso «error» de Codex acaba el turno solo si no va a reintentar (willRetry). */
export function isFinalError(p: { willRetry?: boolean; will_retry?: boolean } | undefined): boolean {
  return !(p?.willRetry ?? p?.will_retry);
}
