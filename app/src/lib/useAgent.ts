import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { initialSession, reduce, type AgentEvent, type ChangesInfo } from "./session";
import { DEMO_EVENTS, DEMO_WAITING } from "./demo";

const isDemo = import.meta.env.DEV && new URLSearchParams(location.search).has("demo");
const demoEvents = DEMO_WAITING[new URLSearchParams(location.search).get("demo") ?? ""] ?? DEMO_EVENTS;

const send = (message: unknown) => invoke("agent_send", { message });

type Tagged = AgentEvent & { conversationId?: string };

/**
 * La conversación que tiene abierta ESTA ventana. Cada dispositivo abre la suya: los eventos en directo
 * traen su conversationId y solo se pintan los de la conversación abierta. `listVersion` sube cuando algo
 * puede haber cambiado la lista de conversaciones (otra trabajando, una nueva, una decisión).
 */
export function useAgent() {
  const [session, dispatch] = useReducer(reduce, isDemo ? demoEvents.reduce(reduce, initialSession) : initialSession);
  const [conversationId, setConversationId] = useState<string | undefined>();
  const [listVersion, setListVersion] = useState(0);
  const current = useRef<string | undefined>(undefined);
  current.current = conversationId;

  useEffect(() => {
    if (isDemo) return;
    // Lo común (carpetas concedidas) y después lo que vaya llegando.
    void invoke<AgentEvent[]>("agent_snapshot").then((past) => past.forEach(dispatch)).catch(() => undefined);
    const off = listen<Tagged>("agent", (e) => {
      const ev = e.payload;
      const cid = ev.conversationId;
      if (cid === undefined || cid === current.current) dispatch(ev);
      if (cid !== undefined && ["user", "done", "exited", "decision", "decision_answered", "approval_request", "conversation", "task"].includes(ev.type)) setListVersion((v) => v + 1);
      if (["conversation", "project"].includes(ev.type as string)) setListVersion((v) => v + 1);
    });
    void send({ type: "list_grants" }).catch(() => undefined);
    return () => void off.then((f) => f());
  }, []);

  /** Abrir una conversación guardada: su historial y, después, lo que llegue en directo. */
  const open = useCallback(async (id: string) => {
    current.current = id;
    setConversationId(id);
    dispatch({ type: "reset" });
    const past = await invoke<AgentEvent[]>("conversation_history", { id }).catch(() => []);
    if (current.current === id) for (const e of past) dispatch(e);
  }, []);

  /** Empezar una conversación nueva (se crea al mandar el primer mensaje). */
  const startNew = useCallback(() => {
    current.current = undefined;
    setConversationId(undefined);
    dispatch({ type: "reset" });
  }, []);

  const prompt = useCallback(
    async (text: string, folder: string) => {
      try {
        const id = await invoke<string>("conversation_send", { text, conversationId: current.current ?? null, folder: current.current ? null : folder });
        if (id !== current.current) await open(id);
      } catch (err) {
        dispatch({ type: "engine_error", error: { kind: "motor", titulo: "No se pudo hablar con el agente", queHacer: String(err), detalle: String(err) } });
      }
    },
    [open],
  );

  const answer = useCallback(async (id: string, allow: boolean, always = false, edit?: Record<string, string>) => {
    await send({ type: "approval", id, allow, always, ...(edit ? { edit } : {}) });
  }, []);

  const stop = useCallback(() => (current.current ? invoke("conversation_stop", { id: current.current }) : Promise.resolve()), []);
  const decide = useCallback((id: string, text: string) => invoke("decision_answer", { conversationId: current.current, id, text }), []);
  const clearQueue = useCallback(() => invoke("conversation_queue_clear", { conversationId: current.current }), []);
  const dismiss = useCallback((id: string) => invoke("decision_dismiss", { conversationId: current.current, id }), []);
  /** Deshacer (o rehacer) lo que cambió una petición. */
  const undo = useCallback((c: ChangesInfo) => send({ type: "undo", conversationId: current.current, carpeta: c.carpeta, id: c.id }), []);
  const grant = useCallback((folder: string) => send({ type: "grant", folder }), []);
  const revoke = useCallback((folder: string) => send({ type: "revoke_grant", folder }), []);
  const addNever = useCallback((folder: string, pattern: string) => send({ type: "add_never", folder, pattern }), []);
  const removeNever = useCallback((folder: string, pattern: string) => send({ type: "remove_never", folder, pattern }), []);
  /** Retira una regla «permitir siempre» (sin carpeta: la de las conversaciones sin carpeta). */
  const removeRule = useCallback((folder: string | undefined, rule: string) => send({ type: "remove_rule", folder, rule }), []);

  return { session, conversationId, listVersion, open, startNew, prompt, answer, stop, decide, dismiss, clearQueue, undo, grant, revoke, addNever, removeNever, removeRule };
}
