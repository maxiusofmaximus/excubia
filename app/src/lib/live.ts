// Dictado en vivo con ElevenLabs: el micrófono va por trozos a su servidor y el texto vuelve mientras hablas.
// La ventana solo tiene un pase de un solo uso; la clave se queda en el almacén de Windows.

const URL_LIVE = "wss://api.elevenlabs.io/v1/speech-to-text/realtime";
const RATE = 16000;

export interface LiveText {
  done: string[];
  partial: string;
  error?: string;
}
export const emptyLive: LiveText = { done: [], partial: "" };

/** Avisos que no son un fallo: solo dicen que no había voz nueva que cerrar. */
const HARMLESS = new Set(["insufficient_audio_activity", "commit_throttled"]);

/** Aplica un mensaje del servidor a lo que se lleva dicho. */
export function readLive(t: LiveText, msg: { message_type?: string; text?: string; error?: string }): LiveText {
  if (msg.message_type === "partial_transcript") return { ...t, partial: msg.text ?? "" };
  if (msg.message_type === "committed_transcript") return { ...t, done: msg.text?.trim() ? [...t.done, msg.text.trim()] : t.done, partial: "" };
  if (msg.error && !HARMLESS.has(msg.message_type ?? "")) return { ...t, error: msg.message_type || "error" };
  return t;
}

export const liveText = (t: LiveText) => [...t.done, t.partial.trim()].filter(Boolean).join(" ");

export function liveUrl(token: string, lang = "es"): string {
  const q = new URLSearchParams({ model_id: "scribe_v3_live", audio_format: `pcm_${RATE}`, commit_strategy: "vad", language_code: lang, token });
  return `${URL_LIVE}?${q}`;
}

/** Muestras (−1…1) a PCM de 16 bits en base64. */
export function pcmBase64(samples: Float32Array): string {
  const out = new DataView(new ArrayBuffer(samples.length * 2));
  samples.forEach((s, i) => out.setInt16(i * 2, Math.max(-1, Math.min(1, s)) * 0x7fff, true));
  return btoa(String.fromCharCode(...new Uint8Array(out.buffer)));
}

// Junta décimas de segundo de micrófono y las manda a la ventana.
const WORKLET = `registerProcessor("excubia-mic", class extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(${RATE / 10}); this.n = 0; }
  process(inputs) {
    for (const s of inputs[0][0] ?? []) {
      this.buf[this.n++] = s;
      if (this.n === this.buf.length) { this.port.postMessage(this.buf.slice()); this.n = 0; }
    }
    return true;
  }
});`;

/** El micrófono en décimas de segundo a 16 kHz. Devuelve cómo cerrarlo. */
export function micSamples(stream: MediaStream, onFrame: (samples: Float32Array) => void, onFail: () => void): () => void {
  const ctx = new AudioContext({ sampleRate: RATE });
  const url = URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" }));
  void ctx.audioWorklet
    .addModule(url)
    .then(() => {
      const node = new AudioWorkletNode(ctx, "excubia-mic", { numberOfOutputs: 0, channelCount: 1, channelCountMode: "explicit" });
      node.port.onmessage = (e: MessageEvent<Float32Array>) => onFrame(e.data);
      ctx.createMediaStreamSource(stream).connect(node);
    })
    .catch(onFail)
    .finally(() => URL.revokeObjectURL(url));
  return () => void ctx.close().catch(() => undefined);
}

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

export interface Live {
  /** Cierra lo dicho y devuelve el texto, o undefined si el dictado en vivo falló (hay que usar la grabación). */
  finish: () => Promise<string | undefined>;
}

/** Empieza a transcribir en vivo. Lo dicho antes de que conecte no se pierde: espera en cola. */
export function startLive(stream: MediaStream, token: Promise<string>, onText: (text: string) => void): Live {
  let state = emptyLive;
  let failed = false;
  let ws: WebSocket | undefined;
  let queue: string[] = [];
  let settled: (() => void) | undefined;
  const fail = () => {
    failed = true;
    queue = [];
    settled?.();
  };
  const send = (audio: string, commit = false) => {
    const msg = JSON.stringify({ message_type: "input_audio_chunk", audio_base_64: audio, commit, sample_rate: RATE });
    if (ws?.readyState === WebSocket.OPEN) ws.send(msg);
    else if (!failed) queue.push(msg);
  };

  const ctx = new AudioContext({ sampleRate: RATE });
  const url = URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" }));
  const ready = ctx.audioWorklet
    .addModule(url)
    .then(() => {
      const node = new AudioWorkletNode(ctx, "excubia-mic", { numberOfOutputs: 0, channelCount: 1, channelCountMode: "explicit" });
      node.port.onmessage = (e: MessageEvent<Float32Array>) => send(pcmBase64(e.data));
      ctx.createMediaStreamSource(stream).connect(node);
    })
    .catch(fail)
    .finally(() => URL.revokeObjectURL(url));

  void token
    .then((t) => {
      if (failed) return;
      ws = new WebSocket(liveUrl(t));
      ws.onopen = () => {
        queue.forEach((m) => ws!.send(m));
        queue = [];
      };
      ws.onmessage = (e) => {
        const msg = JSON.parse(String(e.data)) as Parameters<typeof readLive>[1];
        state = readLive(state, msg);
        if (state.error) return fail();
        if (msg.message_type === "partial_transcript" || msg.message_type === "committed_transcript") onText(liveText(state));
        if (msg.message_type === "committed_transcript" || HARMLESS.has(msg.message_type ?? "")) settled?.();
      };
      ws.onerror = fail;
      ws.onclose = fail; // antes de terminar: se cortó
    })
    .catch(fail);

  return {
    finish: async () => {
      await ready;
      await ctx.close().catch(() => undefined);
      if (!failed) {
        const closed = new Promise<void>((done) => (settled = done));
        send("", true);
        await Promise.race([closed, wait(4000)]);
        await wait(250); // por si lo que llegó era un cierre anterior y falta el último
      }
      const ok = !failed && ws?.readyState === WebSocket.OPEN;
      failed = true;
      if (ws) ws.onclose = ws.onerror = ws.onmessage = null;
      ws?.close();
      return ok ? liveText(state) || undefined : undefined;
    },
  };
}
