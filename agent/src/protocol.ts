// Mensajes entre el núcleo (Tauri) y este proceso: una línea JSON por mensaje, por stdin/stdout.
import type { EngineError } from "./errors.ts";

export type Inbound =
  | { type: "prompt"; text: string; folder: string; sessionId?: string; model?: string; mode?: "importante" | "libre"; engine?: "claude" | "opencode" | "antigravity" | "chatgpt"; conversationId?: string }
  | { type: "approval"; id: string; allow: boolean; always?: boolean }
  | { type: "stop"; conversationId?: string }
  | { type: "list_grants" }
  | { type: "grant"; folder: string }
  | { type: "revoke_grant"; folder: string }
  | { type: "list_models"; engine: "opencode" | "antigravity" | "chatgpt" }
  | { type: "add_never"; folder: string; pattern: string }
  | { type: "remove_never"; folder: string; pattern: string };

export type Outbound =
  | { type: "ready" }
  | { type: "session"; sessionId: string }
  | { type: "text"; text: string }
  | { type: "tool"; name: string; summary: string }
  | { type: "approval_request"; id: string; tool: string; summary: string; reason: string; canAlways: boolean; context?: string }
  | { type: "denied"; tool: string; summary: string; reason: string }
  | { type: "decision"; id: string; pregunta: string; opciones: string[] }
  | { type: "models"; engine: string; current?: string; options: Array<{ value: string; name: string }> }
  | { type: "grants"; grants: Array<{ folder: string; grantedAt: string; rules: string[]; never: string[] }> }
  | { type: "problem"; que: string; porque: string }
  | { type: "done"; sessionId?: string; result?: string; costUsd?: number; turns?: number }
  | { type: "engine_error"; error: EngineError }
  | { type: "check"; command: string; ok: boolean; output: string };

/** Cada evento de una conversación lleva su identificador: varias pueden trabajar a la vez. */
export function send(msg: Outbound & { conversationId?: string }): void {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

export function summarize(input: Record<string, unknown>): string {
  const v = input.command ?? input.file_path ?? input.path ?? input.pattern ?? input.url ?? "";
  return String(v).slice(0, 200);
}
