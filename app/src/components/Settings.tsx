import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { cn } from "@/lib/utils";
import { PALETTES, applyPalette, currentPalette, type PaletteId } from "@/lib/palette";

const MODES = [
  {
    id: "importante",
    name: "Solo lo importante",
    text: "Alfred lee en cualquier sitio y trabaja libre en su carpeta. Te pregunta antes de escribir fuera, leer claves o credenciales, y de todo lo que sale de este PC: subir cambios, publicar, desplegar o escribir en un servicio remoto.",
  },
  {
    id: "libre",
    name: "Sin preguntar",
    text: "Alfred no pregunta casi nunca. Solo para antes de subir cambios, publicar, desplegar, escribir en un servicio remoto o leer claves. Las reglas «Nunca» de cada carpeta se respetan siempre.",
  },
] as const;

// Ajustes de Excubia: aspecto y cómo trabaja Alfred. El motor y el modelo se eligen junto a la caja de escribir.
export function Settings() {
  const [palette, setPalette] = useState<PaletteId>(currentPalette());
  const [mode, setMode] = useState("importante");
  useEffect(() => {
    invoke<string>("agent_mode", { mode: null }).then(setMode).catch(() => undefined);
  }, []);
  const pickMode = (m: string) => {
    if (m === "libre" && !window.confirm("Con «Sin preguntar», Alfred podrá escribir fuera de la carpeta, instalar programas y cambiar el sistema sin tarjeta. ¿Activarlo?")) return;
    invoke<string>("agent_mode", { mode: m }).then(setMode).catch(() => undefined);
  };
  return (
    <section className="flex-1 space-y-8 overflow-y-auto px-6 py-5">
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
    </section>
  );
}
