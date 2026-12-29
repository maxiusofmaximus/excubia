import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { localVoice, readyVoice, setVoiceSpeed, speakText, SPEEDS, voiceSpeed } from "@/lib/speech";

type Voices = { nube: boolean; voces: { id: string; nombre: string }[]; elegida: string };

/** Con qué voz lee Alfred: las de ElevenLabs si está activo (así se comprueba también la clave), o las de este PC. */
export function VoicePicker() {
  const [list, setList] = useState<Voices>();
  const [installing, setInstalling] = useState<number>();
  const [error, setError] = useState("");
  const [speed, setSpeed] = useState(voiceSpeed);
  const [aloud, setAloud] = useState(false);
  useEffect(() => {
    invoke<boolean>("voice_summary", { on: null }).then(setAloud).catch(() => undefined);
    invoke<Voices>("voice_list").then(setList).catch((e) => setError(String(e)));
  }, []);
  const attempt = (work: Promise<unknown>) => {
    setError("");
    work.catch((e) => setError(String(e instanceof Error ? e.message : e)))
      // La descarga (o no quererla) cambia los nombres y la elegida.
      .then(() => (list?.nube ? undefined : invoke<Voices>("voice_list").then(setList)))
      .catch(() => undefined);
  };
  // Al activarlo se deja lista la voz: si no, la descarga se pediría al acabar una petición, sin nadie delante.
  const chooseAloud = async (on: boolean) => {
    if (on && (await readyVoice(setInstalling)) === "no") return;
    setAloud(await invoke<boolean>("voice_summary", { on }));
    if (!on) return;
    const hello = "Así te contaré cómo quedó cada petición.";
    try {
      await speakText(hello);
    } catch (why) {
      // ElevenLabs no puede (sin créditos, sin internet): con la voz de este PC, Alfred habla igual.
      if ((await localVoice(setInstalling)) === "no") throw why;
      await speakText(hello);
    }
  };
  return (
    <div className="space-y-2 text-xs">
      {list ? (
        <div className="flex flex-wrap items-center gap-3">
          <label htmlFor="voz" className="font-semibold">Voz de Alfred</label>
          <select id="voz" value={list.elegida} className="min-w-0 border-2 border-foreground bg-background px-2 py-1 text-sm"
            onChange={(e) => { setList({ ...list, elegida: e.target.value }); attempt(invoke("voice_choose", { id: e.target.value })); }}>
            {!list.voces.some((v) => v.id === list.elegida) && <option value={list.elegida}>La de siempre</option>}
            {list.voces.map((v) => <option key={v.id} value={v.id}>{v.nombre}</option>)}
          </select>
          <label htmlFor="velocidad" className="font-semibold">Velocidad</label>
          <select id="velocidad" value={speed} className="border-2 border-foreground bg-background px-2 py-1 text-sm"
            onChange={(e) => { const v = Number(e.target.value); setSpeed(v); setVoiceSpeed(v); }}>
            {SPEEDS.map(([v, name]) => <option key={v} value={v}>{name}</option>)}
          </select>
          <button className="font-semibold underline" disabled={installing !== undefined} onClick={() => attempt(speakText("Hola, soy Alfred. Así sonarán mis respuestas.", setInstalling))}>Probar</button>
          {installing !== undefined && <span role="status">Descargando la voz… {installing} %</span>}
        </div>
      ) : !error && <p className="text-muted-foreground">Buscando las voces…</p>}
      <label className="flex max-w-3xl items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={aloud} disabled={installing !== undefined} onChange={(e) => attempt(chooseAloud(e.target.checked))} />
        <span>
          <span className="font-semibold">Contarme en voz alta cómo quedó cada petición</span>
          <span className="block text-xs text-muted-foreground">Una o dos frases cuando Alfred termina, aunque tengas Excubia minimizado. Gasta un poco más de cuota en cada respuesta.</span>
        </span>
      </label>
      {error && <p role="alert" className="text-state-blocked">{error}</p>}
    </div>
  );
}

const CREDITS = [
  { name: "Supertonic 3 (OpenRAIL-M)", url: "https://huggingface.co/Supertone/supertonic-3" },
  { name: "Parakeet v3 de NVIDIA (CC BY 4.0)", url: "https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3" },
  { name: "sherpa-onnx (Apache 2.0)", url: "https://github.com/k2-fsa/sherpa-onnx" },
];

/** Ajustes → Voz. */
export function VoiceSettings() {
  return (
    <div>
      <h2 className="comic-title text-lg">Voz</h2>
      <p className="mt-1 mb-3 max-w-3xl text-sm text-muted-foreground">
        El dictado y la lectura en voz alta se hacen en este PC, gratis y sin enviar nada a internet. Las voces numeradas son las naturales y se descargan una vez; las de Windows no necesitan descarga, pero suenan más robóticas. Si activas ElevenLabs en Integraciones, se usa su voz.
      </p>
      <VoicePicker />
      <p className="mt-3 max-w-3xl text-xs text-muted-foreground">
        Voces generadas con IA: no las uses para hacerte pasar por otra persona ni para engañar o acosar a nadie. Modelos:{" "}
        {CREDITS.map((c, i) => (
          <span key={c.url}>{i > 0 && ", "}<button className="underline" onClick={() => void openUrl(c.url)}>{c.name}</button></span>
        ))}.
      </p>
    </div>
  );
}
