import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { speakText } from "@/lib/speech";
import { spoken } from "@/lib/talk";

export interface AloudEvent { type: string; conversationId?: string; text?: string; result?: string }

/** Junta el resumen que escribe Alfred con el final de su turno: solo se habla cuando de verdad terminó. */
export class Aloud {
  private notes = new Map<string, string>();
  private failed = new Set<string>();

  /** Lo que hay que decir tras este evento, si algo. */
  on(e: AloudEvent): string | undefined {
    const c = e.conversationId;
    if (!c) return undefined;
    if (e.type === "user") {
      this.notes.delete(c);
      this.failed.delete(c);
    } else if (e.type === "aloud" && e.text) this.notes.set(c, e.text);
    else if (e.type === "engine_error") this.failed.add(c);
    else if (e.type === "done") {
      const said = this.notes.get(c) ?? (e.result ? spoken(e.result, 200) : undefined);
      const failed = this.failed.has(c);
      this.notes.delete(c);
      this.failed.delete(c);
      return failed ? undefined : said;
    }
    return undefined;
  }
}

/** Al terminar una petición, Alfred cuenta en voz alta cómo quedó, si está activado. `quiet`: ya se habla con él.
 *  Devuelve por qué no pudo hablar la última vez, si falló. */
export function useAloud(quiet: boolean): { error?: string; clear: () => void } {
  const [error, setError] = useState<string>();
  const silent = useRef(quiet);
  silent.current = quiet;
  useEffect(() => {
    const state = new Aloud();
    const off = listen<AloudEvent>("agent", (e) => {
      const text = state.on(e.payload);
      if (!text || silent.current) return;
      void invoke<boolean>("voice_summary", { on: null })
        .then((on) => {
          if (!on || silent.current) return;
          setError(undefined);
          return speakText(text);
        })
        .catch((err) => setError(String(err instanceof Error ? err.message : err)));
    });
    return () => void off.then((f) => f());
  }, []);
  return { error, clear: () => setError(undefined) };
}
