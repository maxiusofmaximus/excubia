import { useEffect, useState } from "react";
import { askYesNo } from "@/lib/confirm";
import { invoke } from "@tauri-apps/api/core";
import { cn } from "@/lib/utils";
import { Engines } from "@/components/Engines";
import { VoiceSettings } from "@/components/VoicePicker";
import { InstalledList } from "@/components/Installed";
import { PALETTES, applyPalette, currentPalette, type PaletteId } from "@/lib/palette";

const MODES = [
  {
    id: "importante",
    name: "Solo lo importante",
    text: "Alfred lee en cualquier sitio y trabaja libre en su carpeta. Te pregunta antes de escribir fuera, instalar algo en el PC, leer claves o credenciales, y de todo lo que sale de este PC: subir cambios, publicar, desplegar o escribir en un servicio remoto.",
  },
  {
    id: "libre",
    name: "Sin preguntar",
    text: "Alfred no pregunta casi nunca. Solo para antes de instalar algo en el PC, subir cambios, publicar, desplegar, escribir en un servicio remoto o leer claves. Las reglas «Nunca» de cada carpeta se respetan siempre.",
  },
] as const;

// Ajustes de Excubia: aspecto y cómo trabaja Alfred. El motor y el modelo se eligen junto a la caja de escribir.
export function Settings() {
  const [palette, setPalette] = useState<PaletteId>(currentPalette());
  const [mode, setMode] = useState("importante");
  useEffect(() => {
    invoke<string>("agent_mode", { mode: null }).then(setMode).catch(() => undefined);
  }, []);
  const pickMode = async (m: string) => {
    if (m === "libre" && !(await askYesNo("Con «Sin preguntar», Alfred podrá escribir fuera de la carpeta y cambiar el sistema sin tarjeta (instalar algo en el PC sigue pidiendo permiso). ¿Activarlo?"))) return;
    invoke<string>("agent_mode", { mode: m }).then(setMode).catch(() => undefined);
  };
  return (
    <section className="flex-1 space-y-8 overflow-y-auto px-6 py-5">
      <div>
        <h2 className="comic-title text-lg">Motores</h2>
        <p className="mt-1 mb-3 max-w-3xl text-sm text-muted-foreground">
          Con qué trabaja Alfred. Instala y conecta los que quieras, sin consola; el marcado es el que usa ahora (también se cambia junto al mensaje).
        </p>
        <Engines />
      </div>
      <AboutYou />
      <Judge />
      <VoiceSettings />
      <Notices />
      <div>
        <h2 className="comic-title text-lg">Aspecto</h2>
        <div className="mt-3 flex flex-wrap gap-3">
          {PALETTES.map((p) => (
            <button key={p.id} onClick={() => { applyPalette(p.id); setPalette(p.id); }}
              className={cn("border-2 bg-card p-3 text-left text-sm", palette === p.id ? "border-[var(--accent-text)]" : "border-border hover:border-foreground")}>
              <span className="flex gap-1">
                {p.swatch.map((c) => <span key={c} className="size-6 border border-black/20" style={{ background: c }} />)}
              </span>
              <span className="mt-2 block font-medium">{p.name}{palette === p.id ? " · activa" : ""}</span>
            </button>
          ))}
        </div>
      </div>
      <div>
        <h2 className="comic-title text-lg">Permisos de Alfred</h2>
        <div className="mt-3 grid max-w-3xl gap-3">
          {MODES.map((m) => (
            <button key={m.id} onClick={() => pickMode(m.id)}
              className={cn("border-2 bg-card p-4 text-left", mode === m.id ? "border-[var(--accent-text)]" : "border-border hover:border-foreground")}>
              <span className="font-semibold">{m.name}{mode === m.id ? " · activo" : ""}</span>
              <span className="mt-1 block text-sm text-muted-foreground">{m.text}</span>
            </button>
          ))}
        </div>
        <p className="mt-3 text-xs text-muted-foreground">Las reglas «Nunca» de cada proyecto están en Carpetas.</p>
      </div>
      <InstalledList />
    </section>
  );
}

const FIELDS: Array<{ id: string; label: string; hint: string }> = [
  { id: "pais", label: "País", hint: "Colombia" },
  { id: "ciudad", label: "Ciudad", hint: "Medellín" },
  { id: "moneda", label: "Moneda", hint: "COP (pesos colombianos)" },
  { id: "idioma", label: "Idioma", hint: "español" },
];

// Lo que Alfred debe saber de ti para no suponer (moneda, formatos, idioma). Lo recibe en cada mensaje.
function AboutYou() {
  const [p, setP] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    invoke<Record<string, string>>("profile", { profile: null }).then(setP).catch(() => undefined);
  }, []);
  const save = () => invoke<Record<string, string>>("profile", { profile: p }).then((x) => { setP(x); setSaved(true); }).catch((e) => window.alert(String(e)));
  const set = (k: string, v: string) => { setP((o) => ({ ...o, [k]: v })); setSaved(false); };
  return (
    <div>
      <h2 className="comic-title text-lg">Sobre ti</h2>
      <p className="mt-1 text-sm text-muted-foreground">Alfred lo recibe con cada mensaje, para no suponer moneda, formatos ni idioma.</p>
      <div className="mt-3 grid max-w-3xl gap-3 sm:grid-cols-2">
        {FIELDS.map((f) => (
          <label key={f.id} className="text-sm">
            <span className="mb-1 block font-medium">{f.label}</span>
            <input value={p[f.id] ?? ""} onChange={(e) => set(f.id, e.target.value)} placeholder={f.hint} className="w-full border bg-background px-2 py-1.5" />
          </label>
        ))}
        <label className="text-sm sm:col-span-2">
          <span className="mb-1 block font-medium">Algo más que deba saber</span>
          <textarea value={p.notas ?? ""} onChange={(e) => set("notas", e.target.value)} rows={2} placeholder="Por ejemplo: trabajo con Supabase y Vercel; prefiero respuestas cortas."
            className="w-full border bg-background px-2 py-1.5" />
        </label>
      </div>
      <button onClick={() => void save()} className="mt-3 border-2 border-foreground bg-primary px-4 py-1.5 text-sm font-semibold text-primary-foreground">{saved ? "Guardado ✓" : "Guardar"}</button>
    </div>
  );
}

// Avisos de escritorio cuando Alfred termina o te necesita y no estás mirando Excubia.
function Notices() {
  const [on, setOn] = useState(true);
  useEffect(() => {
    invoke<boolean>("agent_notify", { on: null }).then(setOn).catch(() => undefined);
  }, []);
  const pick = (v: boolean) => invoke<boolean>("agent_notify", { on: v }).then(setOn).catch(() => undefined);
  return (
    <div>
      <h2 className="comic-title text-lg">Avisos</h2>
      <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
        Si no estás mirando Excubia, Windows te avisa cuando Alfred termina, te pide permiso, le falta algo, se detiene o el juez pide revisar. Nunca por el progreso.
      </p>
      <div className="mt-3 flex gap-3">
        {[{ v: true, name: "Avisarme" }, { v: false, name: "Sin avisos" }].map((o) => (
          <button key={o.name} onClick={() => void pick(o.v)}
            className={cn("border-2 bg-card px-4 py-2 text-sm", on === o.v ? "border-[var(--accent-text)] font-semibold" : "border-border hover:border-foreground")}>
            {o.name}{on === o.v ? " · activo" : ""}
          </button>
        ))}
      </div>
    </div>
  );
}

// El juez: al terminar un turno que cambia algo, otro motor (de otra familia) lo revisa en solo lectura.
function Judge() {
  const [judge, setJudge] = useState("auto");
  useEffect(() => {
    invoke<string>("agent_judge", { judge: null }).then(setJudge).catch(() => undefined);
  }, []);
  const pick = (j: string) => invoke<string>("agent_judge", { judge: j }).then(setJudge).catch(() => undefined);
  return (
    <div>
      <h2 className="comic-title text-lg">El juez</h2>
      <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
        Cuando Alfred termina un trabajo que cambió algo o hizo algo que aprobaste, otro motor lo revisa sin tocar nada: corrección, seguridad y privacidad. Con «Revisar y corregir», lo grave vuelve solo a Alfred (dos veces como mucho, con los mismos permisos) y solo te avisa si no se resuelve. Cada corrección gasta un turno más. Si un motor no puede revisar, lo hace el siguiente que tengas conectado.
      </p>
      <div className="mt-3 flex gap-3">
        {[{ id: "auto", name: "Revisar y corregir" }, { id: "avisar", name: "Solo revisar" }, { id: "no", name: "Sin juez" }].map((o) => (
          <button key={o.id} onClick={() => void pick(o.id)}
            className={cn("border-2 bg-card px-4 py-2 text-sm", judge === o.id ? "border-[var(--accent-text)] font-semibold" : "border-border hover:border-foreground")}>
            {o.name}{judge === o.id ? " · activo" : ""}
          </button>
        ))}
      </div>
    </div>
  );
}
