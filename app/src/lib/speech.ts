import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

/** La pantalla Integraciones avisa con esto cuando la voz se activa, se quita o cambia. */
export const VOICE_CHANGED = "excubia:voz";

/** Lo que se lee en voz alta de una respuesta: sin marcas, sin código y sin direcciones. */
export function speakable(md: string): string {
  return md
    .replace(/```[\s\S]*?(```|$)/g, "\nAquí hay un bloque de código.\n")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "el enlace")
    .replace(/^[ \t]*\|?[ \t:|-]*-{3,}[ \t:|-]*$/gm, "") // rayas y separadores de tabla
    .replace(/^[ \t]*\|(.*)\|[ \t]*$/gm, (_, row: string) => row.split("|").map((c) => c.trim()).filter(Boolean).join(", ") + ".")
    .replace(/^ {0,3}#{1,6}[ \t]+(.*?)[.:]?[ \t]*$/gm, "$1.")
    .replace(/^\s*>\s?/gm, "")
    .replace(/^\s*[-*+]\s+(\[[ xX]\]\s+)?/gm, "")
    .replace(/(\*\*|__|~~|`)/g, "")
    .replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=[\s).,;:!?]|$)/gm, "$1$2")
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

/** Parte el texto por frases: el primer trozo corto, para que empiece a sonar pronto. */
export function chunks(text: string, first = 160, rest = 600): string[] {
  const out: string[] = [];
  let cur = "";
  const limit = () => (out.length ? rest : first);
  const push = () => {
    if (cur.trim()) out.push(cur.trim());
    cur = "";
  };
  for (const sentence of text.match(/[^.!?…\n]+(?:[.!?…]+(?=\s|$)|[.!?…]+|\n|$)[)»"]*\s*/g) ?? []) {
    if (cur && cur.length + sentence.length > limit()) push();
    cur += sentence;
    // Una frase larguísima (sin puntos): por palabras.
    while (cur.length > rest) {
      const at = cur.lastIndexOf(" ", rest);
      const cut = at > 0 ? at : rest;
      out.push(cur.slice(0, cut).trim());
      cur = cur.slice(cut);
    }
  }
  push();
  return out;
}

let turn = 0;
let halt: (() => void) | undefined;

/** Calla a Alfred (si está leyendo). */
export function stopSpeaking() {
  turn++;
  halt?.();
}

const play = (src: string) =>
  new Promise<void>((done, fail) => {
    const audio = new Audio(src);
    halt = () => {
      audio.pause();
      done();
    };
    audio.onended = () => done();
    audio.onerror = () => fail(new Error("No se pudo reproducir el audio."));
    audio.play().catch(fail);
  });

/** Lee un texto en voz alta, pidiendo cada trozo mientras suena el anterior. */
export async function speakText(text: string): Promise<void> {
  stopSpeaking();
  const mine = turn;
  const parts = chunks(speakable(text));
  const ask = (i: number) => {
    const p = i < parts.length ? invoke<string>("voice_speak", { text: parts[i] }) : undefined;
    p?.catch(() => undefined); // el fallo se ve al llegar a ese trozo
    return p;
  };
  let next = ask(0);
  for (let i = 0; next; i++) {
    const audio = await next;
    if (mine !== turn) return;
    next = ask(i + 1);
    await play(`data:audio/mpeg;base64,${audio}`);
    if (mine !== turn) return;
  }
}

/** Botón «Escuchar» de las respuestas: si hay voz, qué se está leyendo y qué falló. */
export function useSpeaker() {
  const [available, setAvailable] = useState(false);
  const [speaking, setSpeaking] = useState<string>();
  const [error, setError] = useState<{ text: string; why: string }>();
  useEffect(() => {
    const look = () => void invoke<boolean>("voice_cloud").then(setAvailable).catch(() => setAvailable(false));
    look();
    window.addEventListener(VOICE_CHANGED, look);
    return () => {
      window.removeEventListener(VOICE_CHANGED, look);
      stopSpeaking();
    };
  }, []);
  const toggle = useCallback(
    async (text: string) => {
      setError(undefined);
      if (speaking === text) return stopSpeaking();
      setSpeaking(text);
      try {
        await speakText(text);
      } catch (e) {
        setError({ text, why: String(e instanceof Error ? e.message : e) });
      } finally {
        setSpeaking((s) => (s === text ? undefined : s));
      }
    },
    [speaking],
  );
  return { available, speaking, error, toggle };
}
