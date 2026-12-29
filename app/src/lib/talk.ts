import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { micSamples } from "@/lib/live";
import type { ThreadEntry } from "@/lib/session";
import { readyVoice, speakText, stopSpeaking } from "@/lib/speech";
import { micError, readyDictation, transcribe } from "@/lib/voice";

// Modo conversación: hablas, al callarte se manda lo dicho y Alfred contesta en voz alta. Si hablas mientras él
// habla, se calla y te escucha. Los permisos no se dan nunca por voz: siguen en su tarjeta.

/** Trozos de una décima de segundo. */
const FRAME = 0.1;
/** Silencio que cierra tu turno. */
const END_FRAMES = 10;
/** Voz mínima para tomarla en cuenta (un golpe o una tos no lo son). */
const MIN_VOICED = 3;
/** Lo que se guarda de antes de detectarte, para no comerse la primera sílaba. */
const PRE_FRAMES = 5;
/** Un turno no pasa de cinco minutos. */
const MAX_FRAMES = 3000;
/** Sin oír a nadie este tiempo, la conversación se cierra sola y suelta el micrófono. */
const IDLE_FRAMES = 6000;

export type Heard = "start" | "discard" | Float32Array | undefined;

const loudness = (f: Float32Array) => Math.sqrt(f.reduce((a, s) => a + s * s, 0) / Math.max(f.length, 1));

/** Separa turnos de voz del ruido de fondo, que va midiendo mientras nadie habla. */
export class TurnDetector {
  private floor = 0.004;
  private recent: Float32Array[] = [];
  private turn: Float32Array[] | undefined;
  private run = 0;
  private voiced = 0;
  private quiet = 0;

  /** `alfred`: si él está hablando hace falta voz más clara y sostenida, para que su propio eco no le corte. */
  push(frame: Float32Array, alfred = false): Heard {
    const level = loudness(frame);
    const voice = level > Math.max(alfred ? 0.03 : 0.01, this.floor * (alfred ? 5 : 3));
    if (!this.turn) {
      if (!voice) this.floor = Math.min(0.05, level < this.floor ? level * 0.5 + this.floor * 0.5 : this.floor * 0.95 + level * 0.05);
      this.recent.push(frame);
      if (this.recent.length > PRE_FRAMES + 4) this.recent.shift();
      this.run = voice ? this.run + 1 : 0;
      if (this.run < (alfred ? 4 : 2)) return undefined;
      this.turn = this.recent;
      this.voiced = this.run;
      this.recent = [];
      this.run = this.quiet = 0;
      return "start";
    }
    this.turn.push(frame);
    // Para seguir en el turno basta con menos: los finales de frase bajan la voz.
    if (level > Math.max(0.007, this.floor * 2)) {
      this.voiced++;
      this.quiet = 0;
    } else this.quiet++;
    if (this.quiet < END_FRAMES && this.turn.length < MAX_FRAMES) return undefined;
    const said = this.turn;
    this.turn = undefined;
    if (this.voiced < MIN_VOICED) return "discard";
    const out = new Float32Array(said.reduce((n, f) => n + f.length, 0));
    said.reduce((at, f) => (out.set(f, at), at + f.length), 0);
    return out;
  }
}

/** La pregunta con la que termina una respuesta («¿Lo publico?»), si la hay y es corta. */
export function lastQuestion(text: string): string {
  const line = text.trim().split("\n").pop() ?? "";
  return /(?:^|(?<=[.!?…:]\s))[^.!?…]*(?:\?["»*_)]*\s*[^.!?…]*)*\?["»*_)]*$/.exec(line.slice(-300))?.[0].trim() ?? "";
}

/** Lo que Alfred dice de una respuesta larga: el principio, por frases enteras, y su pregunta final; el resto se lee en pantalla. */
export function spoken(text: string, max = 700): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const at = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf(".\n"), cut.lastIndexOf("? "), cut.lastIndexOf("! "), cut.lastIndexOf("\n\n"));
  const question = lastQuestion(text);
  return `${cut.slice(0, at > max / 3 ? at + 1 : cut.lastIndexOf(" "))}\n\nLo demás lo tienes en pantalla.${question && `\n\n${question}`}`;
}

export type TalkState =
  | { kind: "off" }
  | { kind: "installing"; what: string; percent: number }
  | { kind: "listening" | "hearing" | "understanding" | "thinking" | "speaking" }
  | { kind: "error"; message: string; privacy?: boolean };

interface Conversation {
  thread: ThreadEntry[];
  /** Peticiones de permiso sin contestar. */
  approvals: number;
  busy: boolean;
  failed: boolean;
  /** Manda lo dicho. Devuelve false si no se pudo (falta motor o carpeta). */
  send: (text: string) => Promise<boolean>;
}

export function useTalk(c: Conversation) {
  const [state, setState] = useState<TalkState>({ kind: "off" });
  const now = useRef(c);
  now.current = c;
  const line = useRef<{ close: () => void; queue: string[]; seen: number; asked: number; failed: boolean; talking: boolean; hearing: boolean; pending: number } | undefined>(undefined);

  const refresh = useCallback(() => {
    const l = line.current;
    if (l) setState({ kind: l.talking ? "speaking" : l.hearing ? "hearing" : l.pending ? "understanding" : now.current.busy ? "thinking" : "listening" });
  }, []);

  const end = useCallback((why?: TalkState) => {
    line.current?.close();
    line.current = undefined;
    stopSpeaking();
    setState(why ?? { kind: "off" });
  }, []);
  useEffect(() => () => end(), [end]);

  /** Alfred dice lo que tenga en cola, salvo que le hayas interrumpido. */
  const talk = useCallback(async () => {
    const l = line.current;
    if (!l || l.talking) return;
    while (line.current === l && l.queue.length && !l.hearing) {
      l.talking = true;
      refresh();
      try {
        await speakText(l.queue.shift()!);
      } catch (e) {
        if (line.current === l) end({ kind: "error", message: `No pude hablar: ${String(e instanceof Error ? e.message : e)}` });
        return;
      }
    }
    l.talking = false;
    if (line.current === l) refresh();
  }, [end, refresh]);

  const start = useCallback(async () => {
    stopSpeaking();
    try {
      const dictation = await readyDictation((percent) => setState({ kind: "installing", what: "el dictado", percent }));
      if (!dictation) return setState({ kind: "off" });
      if ((await readyVoice((percent) => percent !== undefined && setState({ kind: "installing", what: "la voz", percent }))) === "no") return setState({ kind: "off" });
      const local = dictation === "pc";
      const warm = () => local && void invoke("voice_prepare").catch(() => undefined);

      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
      } catch (e) {
        return setState(micError(e));
      }
      const ears = new TurnDetector();
      let idle = 0;
      const l = { close: () => undefined as void, queue: [] as string[], seen: now.current.thread.length, asked: now.current.approvals, failed: now.current.failed, talking: false, hearing: false, pending: 0 };
      line.current = l;
      const heard = async (samples: Float32Array) => {
        l.pending++;
        refresh();
        try {
          const text = await transcribe(samples);
          warm();
          if (line.current !== l) return;
          // Un ruido suelto se transcribe como nada o como una letra.
          if (text.replace(/[^\p{L}\p{N}]/gu, "").length > 1 && !(await now.current.send(text))) return end({ kind: "error", message: "Antes de hablar, elige carpeta o conecta un motor." });
        } catch (e) {
          return end({ kind: "error", message: String(e instanceof Error ? e.message : e) });
        } finally {
          l.pending--;
        }
        if (line.current === l) refresh();
        void talk();
      };
      const close = micSamples(
        stream,
        (frame) => {
          if (line.current !== l) return;
          const what = ears.push(frame, l.talking);
          idle = what || l.talking || now.current.busy ? 0 : idle + 1;
          if (idle > IDLE_FRAMES) return end();
          if (!what) return;
          if (what === "start") {
            l.hearing = true;
            l.queue = [];
            stopSpeaking();
            warm();
          } else {
            l.hearing = false;
            if (what !== "discard") return void heard(what);
          }
          refresh();
        },
        () => line.current === l && end({ kind: "error", message: "No pude abrir el micrófono." }),
      );
      l.close = () => {
        close();
        stream.getTracks().forEach((t) => t.stop());
      };
      warm();
      refresh();
    } catch (e) {
      end({ kind: "error", message: String(e instanceof Error ? e.message : e) });
    }
  }, [end, refresh, talk]);

  // Lo nuevo de la conversación: respuestas, permisos y fallos.
  useEffect(() => {
    const l = line.current;
    if (!l) return;
    if (c.thread.length < l.seen) l.seen = 0; // se acaba de crear la conversación: su historial empieza de cero
    for (const e of c.thread.slice(l.seen)) if (e.kind === "agent" && e.text.trim()) l.queue.push(spoken(e.text));
    l.seen = c.thread.length;
    if (c.approvals > l.asked) l.queue.push("Necesito tu permiso para seguir. Míralo en la tarjeta.");
    l.asked = c.approvals;
    if (c.failed && !l.failed) l.queue.push("Algo falló. Te lo cuento en pantalla.");
    l.failed = c.failed;
    refresh();
    void talk();
  }, [c.thread, c.approvals, c.failed, c.busy, refresh, talk]);

  const on = state.kind !== "off" && state.kind !== "error";
  return { state, on, start, end };
}
export const FRAME_SECONDS = FRAME;
