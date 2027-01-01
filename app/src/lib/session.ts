// Estado de una conversación con el agente, derivado solo de sus eventos.
export type EngineErrorKind = "sin_cuota" | "sin_sesion" | "ocupado" | "tope" | "motor";
export interface EngineError { kind: EngineErrorKind; titulo: string; queHacer: string; detalle?: string }
export interface Approval { id: string; tool: string; summary: string; reason: string; canAlways: boolean; context?: string; mail?: import("./mail").MailForm }
export interface EngineModels { engine: string; current?: string; options: Array<{ value: string; name: string }> }
export interface Grant { folder: string; grantedAt: string; rules: string[]; never?: string[] }
/** `stall`: el aviso del vigía (el motor no da señales); se va solo cuando el motor contesta o el turno acaba. */
export interface Problem { que: string; porque: string; stall?: boolean }
const withoutStall = (ps: Problem[]) => (ps.some((p) => p.stall) ? ps.filter((p) => !p.stall) : ps);
/** Algo que Alfred necesita que la persona decida; se guarda en el proyecto hasta que responde. */
export interface Decision { id: string; pregunta: string; opciones: string[]; recomendada?: string; porque?: string }

export type Veredicto = "bien" | "revisar" | "mal";
export type Area = "correccion" | "seguridad" | "privacidad";
export interface Hallazgo { nivel: "grave" | "leve"; area: Area; archivo?: string; que: string; arreglo?: string }
/** Lo que dijo el juez. `arregla`: Alfred ya lo está corrigiendo solo; `ronda`: tras qué ronda de corrección llegó. */
export interface VerdictInfo {
  juez: string; veredicto: Veredicto; resumen: string; error?: boolean;
  areas?: Partial<Record<Area, Veredicto>>; hallazgos?: Hallazgo[]; sinComprobar?: string;
  arregla?: boolean; ronda?: number; relevo?: string; bloqueos?: string[];
}

/** El juez encontró algo grave y nadie lo está corrigiendo: el trabajo espera a la persona, no está «terminado». */
export function needsReview(s: Pick<Session, "thread">): boolean {
  const last = [...s.thread].reverse().find((e) => e.kind === "verdict" || e.kind === "user");
  return last?.kind === "verdict" && !last.error && !last.arregla && last.veredicto === "mal";
}

/** Lo que la persona debe saber del juez antes de contestar una decisión de Alfred; nada si no hay reparos. */
export function reviewWarning(s: Pick<Session, "judging" | "thread">): string | undefined {
  if (s.judging) return "El juez aún está revisando este trabajo: conviene esperar a lo que diga.";
  const last = [...s.thread].reverse().find((e) => e.kind === "verdict" || e.kind === "user");
  if (last?.kind === "user") return last.auto ? "Alfred está atendiendo algo grave que encontró el juez: míralo antes de decidir." : undefined;
  return last?.kind === "verdict" && !last.error && last.veredicto === "mal" ? "El juez encontró algo grave en este trabajo: míralo antes de decidir." : undefined;
}

/** Los archivos que cambiaron en una petición; `deshecho`: la persona los devolvió a como estaban. */
export interface ChangesInfo {
  id: string;
  carpeta: string;
  cambios: Array<{ archivo: string; tipo: "creado" | "cambiado" | "borrado" }>;
  total: number;
  sinCopia: string[];
  deshecho?: boolean;
  saltados?: Array<{ archivo: string; porque: string }>;
  error?: string;
}

export type AgentEvent =
  | { type: "ready" }
  | { type: "reset" }
  | { type: "conversation"; id: string; folder: string; title: string }
  | ({ type: "decision" } & Decision)
  | { type: "decision_answered"; id: string; respuesta?: string; origin?: string; descartada?: boolean }
  | { type: "exited" }
  | { type: "waiting_quota"; porque: string; hasta: number; intento: number; detalle?: string }
  | { type: "user"; text: string; origin?: string; folder?: string; carried?: number; answersCarried?: number }
  | { type: "queued"; text: string; origin?: string }
  | { type: "queue_cleared"; origin?: string }
  | { type: "folder_changed"; folder: string }
  | { type: "worktree"; branch: string; root: string; cwd: string; path: string }
  | { type: "worktree_done"; merged?: boolean }
  | { type: "device_paired"; deviceId: string }
  | { type: "context"; folder?: string | null }
  | { type: "engine_download"; percent: number }
  | { type: "approval_answered"; id: string; allow?: boolean; origin?: string }
  | { type: "session"; sessionId: string }
  | { type: "text"; text: string }
  | { type: "tool"; name: string; summary: string }
  | { type: "photos"; fotos: Photo[] }
  | ({ type: "progress" } & Job)
  | ({ type: "changes" } & ChangesInfo)
  | { type: "undone"; id: string; deshecho: boolean; hechos: number; saltados: Array<{ archivo: string; porque: string }>; error?: string }
  | ({ type: "approval_request" } & Approval)
  | ({ type: "problem" } & Problem)
  | { type: "reminder"; texto: string; mensaje: string; cuando: number; atrasado: boolean }
  | { type: "done"; sessionId?: string; result?: string; costUsd?: number; turns?: number; contextPct?: number }
  | { type: "compacted" }
  | { type: "engine_error"; error: EngineError }
  | { type: "check"; command: string; ok: boolean; output: string; missing?: string }
  | { type: "verdict_pending"; juez: string }
  | ({ type: "verdict" } & VerdictInfo)
  | { type: "grants"; grants: Grant[]; general?: string[] }
  | { type: "denied"; tool: string; summary: string; reason: string; needsFolder?: boolean }
  | ({ type: "models" } & EngineModels);

/** Una foto de lo que Alfred compara; `referencia`: del mismo modelo, no de esa unidad. */
/** Un trabajo largo que va dejando archivos; cuánto lleva lo cuenta el PC, no Alfred. */
export interface Job { titulo: string; carpeta: string; extension: string; total: number; resultado?: string; desde: number; conversationId?: string }
export interface Photo { archivo: string; titulo: string; fuente: string; enlace: string; referencia: boolean }

export type ThreadEntry =
  /** `auto`: no lo escribió la persona; es Excubia devolviendo a Alfred lo que encontró el juez. */
  | { kind: "user"; text: string; auto?: boolean }
  | { kind: "agent"; text: string }
  | { kind: "tool"; name: string; summary: string }
  | { kind: "photos"; fotos: Photo[] }
  | { kind: "progress"; job: Job }
  | ({ kind: "changes" } & ChangesInfo)
  | ({ kind: "verdict" } & VerdictInfo);

export type Status = "idle" | "working" | "blocked" | "done" | "failed";

export interface Session {
  status: Status;
  thread: ThreadEntry[];
  approvals: Approval[];
  problems: Problem[];
  engineError?: EngineError;
  /** Alfred quiso cambiar un archivo de una carpeta que no tiene: cuál. Sale el botón para elegirla. */
  needsFolder?: string;
  sessionId?: string;
  lastCostUsd?: number;
  /** Cuánto de la memoria de la conversación ocupa ya (al terminar el último turno), en %. */
  contextPct?: number;
  check?: { command: string; ok: boolean; output: string; missing?: string };
  grants: Grant[];
  /** Reglas «permitir siempre» de las conversaciones sin carpeta. */
  generalRules: string[];
  /** Carpeta de la conversación actual (puede venir del móvil o de la última sesión). */
  folder?: string;
  /** Descarga del motor la primera vez (0-100), mientras dura. */
  downloadPercent?: number;
  /** Decisiones del proyecto que esperan a la persona. */
  decisions: Decision[];
  /** El juez está revisando el último turno (nombre del motor que juzga). */
  judging?: string;
  /** La copia separada en la que trabaja Alfred (otra conversación cambiaba la misma carpeta). */
  copy?: { branch: string; root: string };
  /** Los cambios de la copia acaban de llegar a la carpeta de la persona. */
  copyBrought?: boolean;
  /** Lo escrito mientras Alfred trabajaba: le llega junto al terminar el turno. */
  queued: string[];
  /** Respuestas guardadas que Alfred aún no recibió (le llegan juntas). */
  ready: number;
  /** El motor ya abrió la sesión de este turno (ya no está arrancando: está pensando). */
  started?: boolean;
  /** Sube cuando algo pudo cambiar la lista de proyectos (para refrescarla). */
  revision: number;
  /** Corte pasajero: Alfred espera hasta `hasta` y sigue solo (se borra con lo siguiente que haga). */
  waiting?: { porque: string; hasta: number; intento: number };
  /** Modelos que ofrece el motor (Opencode los lista al abrir sesión). */
  models?: EngineModels;
}

export const initialSession: Session = { status: "idle", thread: [], approvals: [], problems: [], grants: [], generalRules: [], decisions: [], queued: [], ready: 0, revision: 0 };


/** Tras la espera, cualquier señal del motor (o el final) quita el aviso de espera. */
const ENDS_WAIT = new Set(["user", "session", "text", "tool", "approval_request", "engine_error", "done", "exited"]);

export function reduce(s0: Session, e: AgentEvent): Session {
  const r = reduceEvent(s0, e);
  return r.waiting && ENDS_WAIT.has(e.type) ? { ...r, waiting: undefined } : r;
}

function reduceEvent(s0: Session, e: AgentEvent): Session {
  const bump = ["decision", "decision_answered", "done", "grants", "user"].includes(e.type);
  const s = bump ? { ...s0, revision: s0.revision + 1 } : s0;
  switch (e.type) {
    case "reset":
      // Se abre otra conversación (o una nueva): su historial llega detrás, evento a evento.
      return { ...initialSession, grants: s.grants, generalRules: s.generalRules, models: s.models, revision: s.revision };
    case "conversation":
      return s;
    case "decision": {
      const { type: _t, ...d } = e;
      return s.decisions.some((x) => x.id === d.id) ? s : { ...s, decisions: [...s.decisions, { ...d, opciones: d.opciones ?? [] }] };
    }
    case "decision_answered":
      return { ...s, decisions: s.decisions.filter((d) => d.id !== e.id), ready: e.descartada ? s.ready : s.ready + 1 };
    case "user":
      // Un mensaje nuevo responde a lo que faltaba: los avisos anteriores ya no bloquean.
      return { ...s, needsFolder: undefined, folder: e.folder ?? s.folder, /* La petición de carpeta puede llegar antes que el mensaje. */ status: s.approvals.length ? "blocked" : "working", engineError: undefined, check: undefined, problems: [], ready: e.answersCarried === undefined ? 0 : Math.max(0, s.ready - e.answersCarried), queued: e.carried === undefined ? [] : s.queued.slice(e.carried), copyBrought: false, started: false, thread: [...s.thread, { kind: "user", text: e.text, ...(e.origin === "juez" ? { auto: true } : {}) }] };
    case "queued":
      return { ...s, queued: [...s.queued, e.text] };
    case "folder_changed":
      return { ...s, folder: e.folder, needsFolder: undefined };
    case "worktree":
      return { ...s, copy: { branch: e.branch, root: e.root }, copyBrought: false };
    case "worktree_done":
      return { ...s, copy: undefined, copyBrought: e.merged === true };
    case "queue_cleared":
      return { ...s, queued: [] };
    case "waiting_quota":
      return { ...s, status: "working", problems: withoutStall(s.problems), waiting: { porque: e.porque, hasta: e.hasta, intento: e.intento } };
    case "session":
      return { ...s, sessionId: e.sessionId, downloadPercent: undefined, started: true };
    case "text":
      return { ...s, status: s.approvals.length ? "blocked" : "working", problems: withoutStall(s.problems), thread: [...s.thread, { kind: "agent", text: e.text }] };
    case "photos":
      return { ...s, thread: [...s.thread, { kind: "photos", fotos: e.fotos }] };
    case "progress": {
      const { type: _, ...job } = e;
      return { ...s, thread: [...s.thread, { kind: "progress", job }] };
    }
    case "changes": {
      const { type: _t, ...c } = e;
      return { ...s, thread: [...s.thread, { kind: "changes", ...c }] };
    }
    case "undone":
      // Con error no cambió nada: se queda como estaba y se dice por qué.
      return { ...s, thread: s.thread.map((t) => (t.kind === "changes" && t.id === e.id ? { ...t, deshecho: e.error ? t.deshecho : e.deshecho, saltados: e.saltados, error: e.error } : t)) };
    case "reminder":
      // Un recordatorio que tocó: aparece en la conversación como un mensaje de Alfred (no cambia el estado del turno).
      return { ...s, thread: [...s.thread, { kind: "agent", text: e.mensaje }] };
    case "models": {
      const { type: _t, ...models } = e;
      return { ...s, models };
    }
    case "denied":
      return { ...s, needsFolder: e.needsFolder ? e.summary : s.needsFolder, thread: [...s.thread, { kind: "tool", name: "Bloqueado", summary: `${e.reason} (${e.summary})` }] };
    case "compacted":
      return { ...s, contextPct: undefined, thread: [...s.thread, { kind: "tool", name: "Resumen", summary: "La conversación se llenó: Alfred la resumió para seguir con espacio" }] };
    case "tool":
      return { ...s, thread: [...s.thread, { kind: "tool", name: e.name, summary: e.summary }] };
    case "approval_request": {
      const { type: _t, ...a } = e;
      // Puede llegar dos veces (en directo y al cargar el historial): una tarjeta por id.
      return { ...s, status: "blocked", approvals: s.approvals.some((x) => x.id === a.id) ? s.approvals : [...s.approvals, a] };
    }
    case "approval_answered": {
      const approvals = s.approvals.filter((a) => a.id !== e.id);
      return { ...s, approvals, status: approvals.length ? "blocked" : "working" };
    }
    case "problem": {
      const { type: _t, ...p } = e;
      return { ...s, status: p.stall ? s.status : "blocked", problems: [...s.problems, p] };
    }
    case "grants":
      return { ...s, grants: e.grants, generalRules: e.general ?? [] };
    case "engine_download":
      // Solo la barra: la descarga no cambia el estado (se puede escribir mientras tanto).
      return { ...s, downloadPercent: e.percent < 100 ? e.percent : undefined };
    case "context":
      return { ...s, folder: e.folder ?? s.folder };
    case "verdict_pending":
      return { ...s, judging: e.juez };
    case "verdict": {
      const { type: _t, ...v } = e;
      return { ...s, judging: undefined, thread: [...s.thread, { kind: "verdict", ...v }] };
    }
    case "check": {
      const { type: _t, ...check } = e;
      return { ...s, check };
    }
    case "engine_error":
      return { ...s, status: "failed", engineError: e.error };
    case "done": {
      const problems = withoutStall(s.problems);
      return {
        ...s,
        problems,
        status: s.engineError || (s.check?.ok === false && !s.check.missing) ? "failed" : problems.length ? "blocked" : "done",
        sessionId: e.sessionId ?? s.sessionId,
        lastCostUsd: e.costUsd,
        contextPct: e.contextPct ?? s.contextPct,
        approvals: [],
      };
    }
    case "exited":
      return s.status === "working" || s.status === "blocked"
        ? { ...s, status: "failed", engineError: { kind: "motor", titulo: "El proceso del agente se cerró", queHacer: "Pulsa Reintentar; si se repite, revisa la consola." } }
        : s;
    default:
      return s;
  }
}

/** Qué reenviar con «Reintentar»: todos los mensajes que Alfred no llegó a contestar (el encargo y lo que
 *  se añadió en cola), no solo el último; si ya había contestado, el último mensaje. */
export function retryText(thread: ThreadEntry[]): string | undefined {
  const pending: string[] = [];
  for (let i = thread.length - 1; i >= 0; i--) {
    const e = thread[i];
    if (e.kind === "user" && e.auto) continue;
    if (e.kind === "user") pending.unshift(e.text);
    else if (e.kind === "agent" || e.kind === "verdict") break;
  }
  if (pending.length) return pending.join("\n\n");
  return [...thread].reverse().find((e): e is Extract<ThreadEntry, { kind: "user" }> => e.kind === "user" && !e.auto)?.text;
}

/** El aviso cuando el programa de las pruebas no está instalado: no es un fallo del trabajo. */
export function checkMissingText(c: { command: string; missing?: string }): string {
  return `No pude ejecutar las pruebas: «${c.missing}» no está instalado en este PC. Instálalo para que Excubia las compruebe (${c.command}).`;
}

const SERVICE_NAMES: Record<string, string> = { github: "GitHub", gmail: "Gmail", google_drive: "Google Drive", outlook: "Outlook", onedrive: "OneDrive", supabase: "Supabase", google_calendar: "Google Calendar", notion: "Notion", canva: "Canva", vercel: "Vercel", aws: "AWS", hugging_face: "Hugging Face" };

/** El nombre de una herramienta de integración para la persona: «mcp__gmail_excubia__create_draft» → «Gmail · create draft». */
export function toolLabel(tool: string): string {
  const m = /^mcp__(.+?)__(.+)$/.exec(tool);
  if (!m) return tool;
  const id = m[1].replace(/^claude_ai_/, "").replace(/_(excubia|cambios)$/, "");
  const service = SERVICE_NAMES[id.toLowerCase()] ?? id.split("_").filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");
  return `${service} · ${m[2].replace(/^(aws___|notion-)/, "").replace(/[_-]/g, " ")}`;
}
