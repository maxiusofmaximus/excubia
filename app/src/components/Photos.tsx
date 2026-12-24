import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { Photo } from "@/lib/session";

/** De dónde sale la foto, dicho claro: una de referencia no es la unidad que se vende. */
export const photoNote = (p: Photo): string => (p.referencia ? "De referencia, mismo modelo" : "Foto de la fuente");

// Una foto guardada no cambia nunca (su nombre es su contenido): se lee una vez.
const cache = new Map<string, Promise<string>>();
function load(file: string): Promise<string> {
  let p = cache.get(file);
  if (!p) {
    p = invoke<string>("photo_read", { file });
    p.catch(() => cache.delete(file));
    cache.set(file, p);
  }
  return p;
}

function usePhoto(file: string): { src?: string; failed: boolean } {
  const [state, setState] = useState<{ src?: string; failed: boolean }>({ failed: false });
  useEffect(() => {
    let live = true;
    load(file).then((src) => live && setState({ src, failed: false })).catch(() => live && setState({ failed: true }));
    return () => { live = false; };
  }, [file]);
  return state;
}

function Card({ p, onOpen }: { p: Photo; onOpen: () => void }) {
  const { src, failed } = usePhoto(p.archivo);
  return (
    <figure className="flex flex-col border-2 border-foreground bg-card">
      <button type="button" onClick={onOpen} disabled={!src} title="Ver más grande" className="block aspect-[4/3] w-full overflow-hidden border-b-2 border-foreground bg-muted">
        {src ? <img src={src} alt={p.titulo} className="size-full object-contain" /> : <span className="text-xs text-muted-foreground">{failed ? "Esta foto ya no está en el PC" : "Cargando…"}</span>}
      </button>
      <figcaption className="space-y-0.5 px-2 py-1.5 text-xs">
        <p className="text-sm font-semibold">{p.titulo}</p>
        <p className="text-muted-foreground">{photoNote(p)}</p>
        <a href={p.enlace} target="_blank" rel="noreferrer" className="block truncate underline">{p.fuente}</a>
      </figcaption>
    </figure>
  );
}

function Large({ p, onClose }: { p: Photo; onClose: () => void }) {
  const { src } = usePhoto(p.archivo);
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  // Fuera de la conversación: la animación de los mensajes encerraría la ampliación dentro de ellos.
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={p.titulo} onClick={onClose} className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-3 bg-black/85 p-6">
      {src && <img src={src} alt={p.titulo} className="min-h-0 max-w-full flex-1 object-contain" />}
      <div onClick={(e) => e.stopPropagation()} className="flex max-w-full flex-wrap items-center gap-3 border-2 border-foreground bg-card px-3 py-2 text-sm">
        <span className="font-semibold">{p.titulo}</span>
        <span className="text-muted-foreground">{photoNote(p)}</span>
        <a href={p.enlace} target="_blank" rel="noreferrer" className="underline">Ver en {p.fuente}</a>
        <button type="button" autoFocus onClick={onClose} className="font-semibold underline">Cerrar</button>
      </div>
    </div>,
    document.body,
  );
}

/** Las fotos de lo que Alfred compara: se reconocen de un vistazo y se amplían al pulsarlas. */
export function Photos({ fotos }: { fotos: Photo[] }) {
  const [open, setOpen] = useState<Photo>();
  return (
    <div className="msg-new ml-[52px] grid max-w-3xl gap-3" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 200px), 1fr))" }}>
      {fotos.map((p) => <Card key={p.archivo} p={p} onOpen={() => setOpen(p)} />)}
      {open && <Large p={open} onClose={() => setOpen(undefined)} />}
    </div>
  );
}
