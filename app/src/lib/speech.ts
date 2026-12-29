import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { askYesNo } from "@/lib/confirm";

const lastPart = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;
// Una ruta es lo que empieza por unidad, ~ o punto, o acaba en un archivo: «y/o», «km/h» y las fechas se leen tal cual.
const PATH = /^(?:[a-z]:[\\/]|~[\\/]|\.{1,2}[\\/]).+|^[^\s\\/]+(?:[\\/][^\s\\/]+)*[\\/][^\s\\/]+\.[a-z][a-z0-9]{0,4}$/i;

/** Lo que se lee en voz alta de una respuesta: sin marcas, sin código ni direcciones; de una ruta, solo el nombre. */
export function speakable(md: string): string {
  return md
    .replace(/```[\s\S]*?(```|$)/g, "\nAquí hay un bloque de código.\n")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "el enlace")
    .replace(/`([^`\n]+)`/g, (_, code: string) => (PATH.test(code.trim()) ? lastPart(code.trim()) : code))
    .replace(/[^\s()"'«»,;*|]*[\\/][^\s()"'«»,;*|]*[^\s()"'«»,;:.!?*|]/g, (word) => (PATH.test(word) ? lastPart(word) : word))
    .replace(/\s*\(?\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b\)?/g, "") // códigos de commit y huellas
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, "")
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

const SPEED = "excubia.voz.velocidad";
export const SPEEDS: Array<[number, string]> = [[0.85, "Lenta"], [1, "Normal"], [1.2, "Rápida"], [1.4, "Muy rápida"]];
/** A qué velocidad lee Alfred. */
export function voiceSpeed(): number {
  const v = Number(localStorage.getItem(SPEED));
  return SPEEDS.some(([s]) => s === v) ? v : 1;
}
export const setVoiceSpeed = (v: number) => localStorage.setItem(SPEED, String(v));

const play = (src: string) =>
  new Promise<void>((done, fail) => {
    const audio = new Audio(src);
    audio.playbackRate = voiceSpeed();
    halt = () => {
      audio.pause();
      done();
    };
    audio.onended = () => done();
    audio.onerror = () => fail(new Error("No se pudo reproducir el audio."));
    audio.play().catch(fail);
  });

/** El audio que llega del programa: MP3 de ElevenLabs o WAV de la voz de este PC. */
export const audioSrc = (base64: string) => `data:audio/${base64.startsWith("UklGR") ? "wav" : "mpeg"};base64,${base64}`;

/** Deja lista la voz: ElevenLabs, o la de este PC (la primera vez pregunta y la descarga). «no» si no la quiso. */
export async function readyVoice(onInstall?: (percent: number | undefined) => void): Promise<"nube" | "pc" | "no"> {
  if (await invoke<boolean>("voice_cloud").catch(() => false)) return "nube";
  return localVoice(onInstall);
}

/** La voz de este PC: si falta, pregunta y la descarga. Con ella, si ElevenLabs falla, Alfred habla igual. */
export async function localVoice(onInstall?: (percent: number | undefined) => void): Promise<"pc" | "no"> {
  if (await invoke<boolean>("voice_speech_status")) return "pc";
  if (!(await askYesNo("Alfred puede hablarte con una voz natural en este PC, gratis y sin internet. La primera vez hay que descargarla (unos 150 MB).\n\n¿Descargarla ahora? Si no, usará la voz de Windows, que suena más robótica.")))
    return (await invoke<boolean>("voice_speech_decline")) ? "pc" : "no";
  onInstall?.(0);
  const off = await listen<{ percent: number }>("voice_speech_install", (e) => onInstall?.(e.payload.percent)).catch(() => undefined);
  try {
    await invoke("voice_speech_install");
  } finally {
    off?.();
    onInstall?.(undefined);
  }
  return "pc";
}

/** Lee un texto en voz alta, pidiendo cada trozo mientras suena el anterior. Con `using` no pregunta nada: habla con esa voz. */
export async function speakText(text: string, onInstall?: (percent: number | undefined) => void, using?: "nube" | "pc"): Promise<void> {
  stopSpeaking();
  const mine = turn;
  const voice = using ?? (await readyVoice(onInstall));
  if (voice === "no" || mine !== turn) return;
  // La voz de este PC tarda más en preparar cada trozo: más cortos, para que empiece antes.
  const parts = voice === "pc" ? chunks(speakable(text), 80, 300) : chunks(speakable(text));
  const ask = (i: number) => {
    const p = i < parts.length ? invoke<string>("voice_speak", { text: parts[i], local: using && using === "pc" }) : undefined;
    p?.catch(() => undefined); // el fallo se ve al llegar a ese trozo
    return p;
  };
  let next = ask(0);
  for (let i = 0; next; i++) {
    const audio = await next;
    if (mine !== turn) return;
    next = ask(i + 1);
    await play(audioSrc(audio));
    if (mine !== turn) return;
  }
}

/** Botón «Escuchar» de las respuestas: qué se está leyendo y qué falló. */
export function useSpeaker() {
  const [installing, setInstalling] = useState<number>();
  const [speaking, setSpeaking] = useState<string>();
  const [error, setError] = useState<{ text: string; why: string }>();
  useEffect(() => stopSpeaking, []);
  const toggle = useCallback(
    async (text: string) => {
      setError(undefined);
      if (speaking === text) return stopSpeaking();
      setSpeaking(text);
      try {
        await speakText(text, setInstalling);
      } catch (e) {
        setError({ text, why: String(e instanceof Error ? e.message : e) });
      } finally {
        setSpeaking((s) => (s === text ? undefined : s));
      }
    },
    [speaking],
  );
  return { installing, speaking, error, toggle };
}
