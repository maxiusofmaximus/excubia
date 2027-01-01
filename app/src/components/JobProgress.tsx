import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import type { Job } from "@/lib/session";

export type Reading = { hechos: number; total: number; estado: "marcha" | "parado" | "uniendo" | "listo"; faltan?: number | null; quieto: number; ultimo?: string | null };

export function span(seconds: number): string {
  if (seconds < 60) return "menos de un minuto";
  const min = Math.round(seconds / 60);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
}

export function progressLine(r: Reading): string {
  const n = `${r.hechos} de ${r.total}`;
  if (r.estado === "listo") return "Listo";
  if (r.estado === "uniendo") return `${n} · preparando el archivo final`;
  if (r.estado === "parado") return `${n} · sin avanzar desde hace ${span(r.quieto)}. Pregúntale a Alfred qué pasó`;
  if (r.faltan == null) return `${n} · calculando cuánto falta`;
  return `${n} · falta ${r.faltan < 60 ? "" : "más o menos "}${span(r.faltan)}`;
}

// La barra de un trabajo largo. Mira los archivos cada pocos segundos mientras está a la vista; sigue bien
// aunque Alfred haya terminado de hablar o Excubia se haya vuelto a abrir.
export function JobProgress({ job, onOpenFile }: { job: Job; onOpenFile?: (path: string) => void }) {
  const [r, setR] = useState<Reading | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [shot, setShot] = useState<{ file: string; url: string } | undefined>();
  const conversationId = job.conversationId ?? null;
  const done = r?.estado === "listo";
  useEffect(() => {
    if (done) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const look = async () => {
      if (!document.hidden) await invoke<Reading>("progress_read", { job, conversationId }).then((x) => { if (live) { setR(x); setError(undefined); } }, (e) => live && setError(String(e)));
      if (live) timer = setTimeout(look, 4000);
    };
    void look();
    return () => { live = false; clearTimeout(timer); };
  }, [job, conversationId, done]);
  const last = r?.ultimo && /\.(png|jpe?g|webp)$/i.test(r.ultimo) ? r.ultimo : undefined;
  useEffect(() => {
    if (!last) return;
    let live = true;
    invoke<string>("preview_url", { path: last, conversationId }).then((url) => live && setShot({ file: last, url }), () => {});
    return () => { live = false; };
  }, [last, conversationId]);
  const pct = done ? 100 : r ? Math.floor((r.hechos / r.total) * 100) : 0;
  return (
    <div className="msg-new ml-[52px] flex gap-3 border-2 border-foreground bg-card p-3">
      {shot && <img src={shot.url} alt="Lo último que salió" className="max-h-32 w-24 shrink-0 bg-muted object-contain" />}
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-pretty">{job.titulo}</p>
        <div role="progressbar" aria-label={job.titulo} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} className="mt-2 h-3 border-2 border-foreground bg-muted">
          <div className="h-full bg-primary" style={{ width: `${pct}%` }} />
        </div>
        <p className={`mt-1 text-xs ${r?.estado === "parado" || error ? "text-state-blocked" : "text-muted-foreground"}`}>{error ?? (r ? `${done ? "" : `${pct} % · `}${progressLine(r)}` : "Mirando cómo va…")}</p>
        {done && <Button size="sm" className="mt-2" onClick={() => onOpenFile?.(job.resultado ?? job.carpeta)}>Ver el resultado</Button>}
      </div>
    </div>
  );
}
