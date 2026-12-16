import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { askYesNo } from "@/lib/confirm";

/** WAV PCM 16 bits mono con las muestras dadas (lo que espera whisper.cpp). */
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
  | { kind: "recording"; seconds: number }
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

/** Dictado: pulsar para hablar y otra vez para terminar; el texto se transcribe en este PC. */
export function useDictation(onText: (text: string) => void) {
  const [state, setState] = useState<DictationState>({ kind: "idle" });
  const rec = useRef<{ media: MediaRecorder; stream: MediaStream; chunks: Blob[]; timer: number } | null>(null);

  useEffect(() => {
    const off = listen<{ percent: number }>("voice_install", (e) => setState({ kind: "installing", percent: e.payload.percent })).catch(() => undefined);
    return () => void off.then((f) => f?.());
  }, []);

  const start = useCallback(async () => {
    const ready = await invoke<boolean>("voice_status").catch(() => false);
    if (!ready) {
      const ok = await askYesNo("El dictado se hace en este PC, sin enviar tu voz a internet. La primera vez hay que descargarlo (unos 200 MB).\n\n¿Descargarlo ahora?");
      if (!ok) return;
      setState({ kind: "installing", percent: 0 });
      try {
        await invoke("voice_install");
      } catch (e) {
        return setState({ kind: "error", message: `No se pudo instalar el dictado: ${String(e)}` });
      }
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
      const media = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      media.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      media.start(250);
      const begun = Date.now();
      const timer = window.setInterval(() => setState({ kind: "recording", seconds: Math.floor((Date.now() - begun) / 1000) }), 500);
      rec.current = { media, stream, chunks, timer };
      setState({ kind: "recording", seconds: 0 });
    } catch (e) {
      setState(micError(e));
    }
  }, []);

  const stop = useCallback(async () => {
    const r = rec.current;
    if (!r) return;
    rec.current = null;
    window.clearInterval(r.timer);
    await new Promise<void>((done) => {
      r.media.onstop = () => done();
      r.media.stop();
    });
    r.stream.getTracks().forEach((t) => t.stop());
    setState({ kind: "transcribing" });
    try {
      const samples = await to16k(new Blob(r.chunks, { type: r.media.mimeType }));
      if (samples.length < 16000 * 0.4) return setState({ kind: "idle" }); // menos de medio segundo: nada que dictar
      const text = await invoke<string>("voice_transcribe", { data: toBase64(encodeWav(samples, 16000)), lang: "es" });
      if (text.trim()) onText(text.trim());
      setState(text.trim() ? { kind: "idle" } : { kind: "error", message: "No entendí nada. Prueba a hablar más cerca del micrófono." });
    } catch (e) {
      setState({ kind: "error", message: String(e) });
    }
  }, [onText]);

  const toggle = useCallback(() => (rec.current ? stop() : state.kind === "idle" || state.kind === "error" ? start() : undefined), [start, stop, state.kind]);
  const dismiss = () => setState({ kind: "idle" });
  const openSettings = () => void invoke("mic_settings").catch(() => undefined);
  return { state, toggle, dismiss, openSettings };
}
