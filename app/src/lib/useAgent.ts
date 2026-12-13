import { useCallback, useEffect, useReducer } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { initialSession, reduce, type AgentEvent } from "./session";
import { DEMO_EVENTS } from "./demo";

const isDemo = import.meta.env.DEV && new URLSearchParams(location.search).has("demo");

const send = (message: unknown) => invoke("agent_send", { message });

export function useAgent() {
  const [session, dispatch] = useReducer(reduce, isDemo ? DEMO_EVENTS.reduce(reduce, initialSession) : initialSession);

  useEffect(() => {
    if (isDemo) return;
    // Lo ya ocurrido (al abrir o recargar) y después lo que vaya llegando; todo sale del hub.
    void invoke<AgentEvent[]>("agent_snapshot").then((past) => past.forEach(dispatch)).catch(() => undefined);
    const off = listen<AgentEvent>("agent", (e) => dispatch(e.payload));
    void send({ type: "list_grants" }).catch(() => undefined);
    return () => void off.then((f) => f());
  }, []);

  const prompt = useCallback(
    async (text: string, folder: string) => {
      try {
        await send({ type: "prompt", text, folder, sessionId: session.sessionId });
      } catch (err) {
        dispatch({ type: "engine_error", error: { kind: "motor", titulo: "No se pudo hablar con el agente", queHacer: "Comprueba que Node está instalado y pulsa Reintentar.", detalle: String(err) } });
      }
    },
    [session.sessionId],
  );

  const answer = useCallback(async (id: string, allow: boolean, always = false) => {
    await send({ type: "approval", id, allow, always });
  }, []);

  const stop = useCallback(() => send({ type: "stop" }), []);
  const grant = useCallback((folder: string) => send({ type: "grant", folder }), []);
  const revoke = useCallback((folder: string) => send({ type: "revoke_grant", folder }), []);
  const addNever = useCallback((folder: string, pattern: string) => send({ type: "add_never", folder, pattern }), []);
  const removeNever = useCallback((folder: string, pattern: string) => send({ type: "remove_never", folder, pattern }), []);

  return { session, prompt, answer, stop, grant, revoke, addNever, removeNever };
}
