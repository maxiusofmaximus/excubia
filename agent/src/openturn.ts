// El turno de Claude, con el canal abierto mientras quede trabajo en segundo plano.
// Con un texto suelto, el motor cierra el canal al responder: si luego acaba un render y Alfred sigue, lo que pida
// se da por rechazado sin que salga ninguna tarjeta. Aquí el canal se cierra cuando ya no queda nada vivo.
import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";

/** Lo que se mira de cada mensaje del motor. */
type Seen = { type: string; subtype?: string; tasks?: { ambient?: boolean }[] };

/** Al acabar un trabajo, el motor tarda un momento en despertar a Alfred: se espera por si sigue. */
const GRACE_MS = 15_000;

export function openTurn(text: string, graceMs = GRACE_MS) {
  let end!: () => void;
  const ended = new Promise<void>((r) => (end = r));
  let live = 0;
  let background = false;
  let answered = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function* prompt(): AsyncGenerator<SDKUserMessage> {
    yield { type: "user", message: { role: "user", content: text }, parent_tool_use_id: null };
    await ended;
  }
  return {
    prompt: prompt(),
    /** Con cada mensaje del motor, para saber si ya se puede cerrar. */
    see(m: Seen): void {
      if (m.type === "result") answered = true;
      else if (m.type === "assistant" || m.type === "user") answered = false;
      else if (m.type === "system" && m.subtype === "background_tasks_changed") {
        live = (m.tasks ?? []).filter((t) => !t.ambient).length;
        background ||= live > 0;
      }
      clearTimeout(timer);
      if (!answered || live > 0) return;
      if (background) timer = setTimeout(end, graceMs);
      else end();
    },
    close(): void {
      clearTimeout(timer);
      end();
    },
  };
}
