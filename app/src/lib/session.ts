// Estado de una conversación con el agente, derivado solo de sus eventos.
export type EngineErrorKind = "sin_cuota" | "sin_sesion" | "ocupado" | "tope" | "motor";
export interface EngineError { kind: EngineErrorKind; titulo: string; queHacer: string; detalle?: string }
export interface Approval { id: string; tool: string; summary: string; reason: string; canAlways: boolean; context?: string }
export interface EngineModels { engine: string; current?: string; options: Array<{ value: string; name: string }> }
export interface Grant { folder: string; grantedAt: string; rules: string[]; never?: string[] }
export interface Problem { que: string; porque: string }
/** Algo que Alfred necesita que la persona decida; se guarda en el proyecto hasta que responde. */
export interface Decision { id: string; pregunta: string; opciones: string[] }

export type AgentEvent =
  | { type: "ready" }
  | { type: "project"; folder: string }
  | { type: "project_activity"; folder: string; event?: string }
  | ({ type: "decision" } & Decision)
  | { type: "decision_answered"; id: string; respuesta?: string; origin?: string }
  | { type: "exited" }
  | { type: "user"; text: string; origin?: string; folder?: string }
  | { type: "device_paired"; deviceId: string }
  | { type: "context"; folder?: string | null }
  | { type: "engine_download"; percent: number }
  | { type: "approval_answered"; id: string; allow?: boolean; origin?: string }
  | { type: "session"; sessionId: string }
  | { type: "text"; text: string }
  | { type: "tool"; name: string; summary: string }
  | ({ type: "approval_request" } & Approval)
  | ({ type: "problem" } & Problem)
  | { type: "done"; sessionId?: string; result?: string; costUsd?: number; turns?: number }
  | { type: "engine_error"; error: EngineError }
  | { type: "check"; command: string; ok: boolean; output: string }
  | { type: "grants"; grants: Grant[] }
  | { type: "denied"; tool: string; summary: string; reason: string }
  | ({ type: "models" } & EngineModels);

export type ThreadEntry =
  | { kind: "user"; text: string }
  | { kind: "agent"; text: string }
  | { kind: "tool"; name: string; summary: string };

export type Status = "idle" | "working" | "blocked" | "done" | "failed";

export interface Session {
  status: Status;
  thread: ThreadEntry[];
  approvals: Approval[];
  problems: Problem[];
  engineError?: EngineError;
  sessionId?: string;
  lastCostUsd?: number;
  check?: { command: string; ok: boolean; output: string };
  grants: Grant[];
  /** Carpeta de la conversación actual (puede venir del móvil o de la última sesión). */
  folder?: string;
  /** Descarga del motor la primera vez (0-100), mientras dura. */
  downloadPercent?: number;
  /** Decisiones del proyecto que esperan a la persona. */
  decisions: Decision[];
  /** Sube cuando algo pudo cambiar la lista de proyectos (para refrescarla). */
  revision: number;
  /** Modelos que ofrece el motor (Opencode los lista al abrir sesión). */
  models?: EngineModels;
}

export const initialSession: Session = { status: "idle", thread: [], approvals: [], problems: [], grants: [], decisions: [], revision: 0 };

const sameFolder = (a?: string | null, b?: string | null) => !!a && !!b && a.replace(/[\\/]+$/, "").toLowerCase() === b.replace(/[\\/]+$/, "").toLowerCase();

export function reduce(s0: Session, e: AgentEvent): Session {
  const bump = ["project", "project_activity", "decision", "decision_answered", "done", "grants", "user"].includes(e.type);
  const s = bump ? { ...s0, revision: s0.revision + 1 } : s0;
  // Lo que pasa en otro proyecto (Alfred trabajando allí) no entra en la conversación que se mira.
  const tag = (e as { _proyecto?: string })._proyecto;
  if (tag && s.folder && !sameFolder(tag, s.folder)) return s;
  switch (e.type) {
    case "project":
      // Se pasa a mirar otro proyecto: su conversación llega detrás, evento a evento.
      return { ...initialSession, grants: s.grants, models: s.models, folder: e.folder, revision: s.revision };
    case "project_activity":
      return s;
    case "decision": {
      const { type: _t, ...d } = e;
      return s.decisions.some((x) => x.id === d.id) ? s : { ...s, decisions: [...s.decisions, { id: d.id, pregunta: d.pregunta, opciones: d.opciones ?? [] }] };
    }
    case "decision_answered":
      return { ...s, decisions: s.decisions.filter((d) => d.id !== e.id) };
    case "user":
      // Un mensaje nuevo responde a lo que faltaba: los avisos anteriores ya no bloquean.
      return { ...s, folder: e.folder ?? s.folder, status: "working", engineError: undefined, check: undefined, problems: [], thread: [...s.thread, { kind: "user", text: e.text }] };
    case "session":
      return { ...s, sessionId: e.sessionId, downloadPercent: undefined };
    case "text":
      return { ...s, status: s.approvals.length ? "blocked" : "working", thread: [...s.thread, { kind: "agent", text: e.text }] };
    case "models": {
      const { type: _t, ...models } = e;
      return { ...s, models };
    }
    case "denied":
      return { ...s, thread: [...s.thread, { kind: "tool", name: "Bloqueado", summary: `${e.reason} (${e.summary})` }] };
    case "tool":
      return { ...s, thread: [...s.thread, { kind: "tool", name: e.name, summary: e.summary }] };
    case "approval_request": {
      const { type: _t, ...a } = e;
      return { ...s, status: "blocked", approvals: [...s.approvals, a] };
    }
    case "approval_answered": {
      const approvals = s.approvals.filter((a) => a.id !== e.id);
      return { ...s, approvals, status: approvals.length ? "blocked" : "working" };
    }
    case "problem": {
      const { type: _t, ...p } = e;
      return { ...s, status: "blocked", problems: [...s.problems, p] };
    }
    case "grants":
      return { ...s, grants: e.grants };
    case "engine_download":
      // Solo la barra: la descarga no cambia el estado (se puede escribir mientras tanto).
      return { ...s, downloadPercent: e.percent < 100 ? e.percent : undefined };
    case "context":
      return { ...s, folder: e.folder ?? s.folder };
    case "check": {
      const { type: _t, ...check } = e;
      return { ...s, check };
    }
    case "engine_error":
      return { ...s, status: "failed", engineError: e.error };
    case "done":
      return {
        ...s,
        status: s.engineError || s.check?.ok === false ? "failed" : s.problems.length ? "blocked" : "done",
        sessionId: e.sessionId ?? s.sessionId,
        lastCostUsd: e.costUsd,
        approvals: [],
      };
    case "exited":
      return s.status === "working" || s.status === "blocked"
        ? { ...s, status: "failed", engineError: { kind: "motor", titulo: "El proceso del agente se cerró", queHacer: "Pulsa Reintentar; si se repite, revisa la consola." } }
        : s;
    default:
      return s;
  }
}
