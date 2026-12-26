import { useCallback, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { askYesNo } from "@/lib/confirm";
import { startLive, type Live } from "@/lib/live";
import { stopSpeaking } from "@/lib/speech";

/** WAV PCM 16 bits mono con las muestras dadas (lo que espera el motor de dictado). */
export function encodeWav(samples: Float32Array, rate: number): Uint8Array {
  const out = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const text = (at: number, s: string) => [...s].forEach((c, i) => out.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF");
  out.setUint32(4, 36 + samples.length * 2, true);
  text(8, "WAVE");
  text(12, "fmt ");
  out.setUint32(16, 16, true);
  out.setUint16(20, 1, true); // PCM
  out.setUint16(22, 1, true); // mono
  out.setUint32(24, rate, true);
  out.setUint32(28, rate * 2, true);
  out.setUint16(32, 2, true);
  out.setUint16(34, 16, true);
  text(36, "data");
  out.setUint32(40, samples.length * 2, true);
  samples.forEach((s, i) => out.setInt16(44 + i * 2, Math.max(-1, Math.min(1, s)) * 0x7fff, true));
  return new Uint8Array(out.buffer);
}

const toBase64 = (bytes: Uint8Array) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

/** Lo grabado (webm/opus) a 16 kHz mono. */
async function to16k(blob: Blob): Promise<Float32Array> {
  const decoded = await new AudioContext().decodeAudioData(await blob.arrayBuffer());
  const frames = Math.ceil(decoded.duration * 16000);
  const offline = new OfflineAudioContext(1, Math.max(frames, 1), 16000);
  const src = offline.createBufferSource();
  src.buffer = decoded;
  src.connect(offline.destination);
  src.start();
  return (await offline.startRendering()).getChannelData(0);
}

export type DictationState =
  | { kind: "idle" }
  | { kind: "installing"; percent: number }
  | { kind: "recording"; seconds: number; live: boolean }
  | { kind: "transcribing" }
  | { kind: "error"; message: string; privacy?: boolean };

/** Qué decir cuando el micrófono no arranca: sin jerga y con el arreglo concreto. */
export function micError(e: unknown): Extract<DictationState, { kind: "error" }> {
  const name = (e as { name?: string } | null)?.name ?? "";
  if (name === "NotFoundError" || name === "OverconstrainedError")
    return { kind: "error", message: "No encuentro ningún micrófono. Conecta uno y vuelve a pulsar el micrófono." };
  if (name === "NotReadableError" || name === "AbortError")
    return { kind: "error", message: "Otra aplicación está usando el micrófono. Ciérrala y vuelve a probar." };
  return { kind: "error", privacy: true, message: "Windows no deja que las aplicaciones usen el micrófono. Actívalo en sus ajustes y vuelve a probar." };
}

/** Si ya se ofreció cambiar al dictado nuevo. */
const OFFERED = "excubia:dictado-nuevo-ofrecido";

/** Deja listo el dictado: ElevenLabs, o el de este PC (la primera vez pregunta y lo descarga). undefined si no lo quiso. */
export async function readyDictation(onInstall: (percent: number) => void): Promise<"nube" | "pc" | undefined> {
  if (await invoke<boolean>("voice_cloud").catch(() => false)) return "nube";
  const local = await invoke<string>("voice_status").catch(() => "falta");
  // Con el dictado anterior se ofrece el nuevo una sola vez; si no lo quiere, sigue con el que tiene.
  if (local === "listo" || (local === "anterior" && localStorage.getItem(OFFERED) === "si")) return "pc";
  const ok = await askYesNo(
    local === "anterior"
      ? "Hay un dictado nuevo que entiende mejor el español, también sin enviar tu voz a internet. Hay que descargarlo una vez (unos 700 MB) y sustituye al actual.\n\n¿Descargarlo ahora?"
      : "El dictado se hace en este PC, sin enviar tu voz a internet. La primera vez hay que descargarlo (unos 700 MB).\n\n¿Descargarlo ahora?",
  );
  if (!ok) {
    if (local === "falta") return undefined;
    localStorage.setItem(OFFERED, "si");
    return "pc";
  }
  onInstall(0);
  const off = await listen<{ percent: number }>("voice_install", (e) => onInstall(e.payload.percent)).catch(() => undefined);
  try {
    await invoke("voice_install");
  } catch (e) {
    throw new Error(`No se pudo instalar el dictado: ${String(e)}`);
  } finally {
    off?.();
  }
  return "pc";
}

/** Pasa a texto lo grabado (16 kHz mono). */
export const transcribe = async (samples: Float32Array) =>
  (await invoke<string>("voice_transcribe", { data: toBase64(encodeWav(samples, 16000)), lang: "es" })).trim();

/** Dictado: pulsar para hablar y otra vez para terminar. En este PC, o en vivo con ElevenLabs si está activo
 * (`onLive` recibe lo que se lleva dicho; al terminar llega entero por `onText`). */
export function useDictation(onText: (text: string) => void, onLive: (text: string) => void) {
  const [state, setState] = useState<DictationState>({ kind: "idle" });
  const rec = useRef<{ media: MediaRecorder; stream: MediaStream; chunks: Blob[]; timer: number; live?: Live } | null>(null);
  const heard = useRef(onLive);
  heard.current = onLive;

  const start = useCallback(async () => {
    stopSpeaking(); // que el micrófono no oiga a Alfred
    let cloud: boolean;
    try {
      const where = await readyDictation((percent) => setState({ kind: "installing", percent }));
      if (!where) return setState({ kind: "idle" });
      cloud = where === "nube";
    } catch (e) {
      return setState({ kind: "error", message: String(e instanceof Error ? e.message : e) });
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
      if (!cloud) void invoke("voice_prepare").catch(() => undefined);
      const media = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      media.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      media.start(250);
      const begun = Date.now();
      const timer = window.setInterval(() => setState({ kind: "recording", seconds: Math.floor((Date.now() - begun) / 1000), live: cloud }), 500);
      const live = cloud ? startLive(stream, invoke<string>("voice_live_token"), (said) => heard.current(said)) : undefined;
      rec.current = { media, stream, chunks, timer, live };
      setState({ kind: "recording", seconds: 0, live: cloud });
    } catch (e) {
      setState(micError(e));
    }
  }, []);

  const stop = useCallback(async () => {
    const r = rec.current;
    if (!r) return;
    rec.current = null;
    window.clearInterval(r.timer);
    setState({ kind: "transcribing" });
    const live = await r.live?.finish();
    await new Promise<void>((done) => {
      r.media.onstop = () => done();
      r.media.stop();
    });
    r.stream.getTracks().forEach((t) => t.stop());
    if (live) {
      onText(live);
      return setState({ kind: "idle" });
    }
    // Sin dictado en vivo, o se cortó: la grabación entera.
    try {
      const samples = await to16k(new Blob(r.chunks, { type: r.media.mimeType }));
      if (samples.length < 16000 * 0.4) return setState({ kind: "idle" }); // menos de medio segundo: nada que dictar
      const text = await transcribe(samples);
      if (text) onText(text);
      setState(text ? { kind: "idle" } : { kind: "error", message: "No entendí nada. Prueba a hablar más cerca del micrófono." });
    } catch (e) {
      setState({ kind: "error", message: String(e) });
    }
  }, [onText]);

  const toggle = useCallback(() => (rec.current ? stop() : state.kind === "idle" || state.kind === "error" ? start() : undefined), [start, stop, state.kind]);
  const dismiss = () => setState({ kind: "idle" });
  const openSettings = () => void invoke("mic_settings").catch(() => undefined);
  return { state, toggle, dismiss, openSettings };
}
