import { useEffect, useState } from "react";
import { Undo2, Redo2 } from "lucide-react";
import { askYesNo } from "@/lib/confirm";
import type { ChangesInfo } from "@/lib/session";

const DID = { creado: "creó", cambiado: "cambió", borrado: "borró" } as const;
const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;

/** «3 archivos: 1 creado, 2 cambiados» */
export function changesSummary(c: ChangesInfo): string {
  const count = (t: ChangesInfo["cambios"][number]["tipo"]) => c.cambios.filter((x) => x.tipo === t).length;
  const all = n(c.total, "archivo", "archivos");
  if (c.total > c.cambios.length) return all; // la lista viene recortada: el detalle engañaría
  const parts = [[count("creado"), "creado", "creados"], [count("cambiado"), "cambiado", "cambiados"], [count("borrado"), "borrado", "borrados"]] as const;
  return `${all}: ${parts.filter(([k]) => k).map(([k, one, many]) => n(k, one, many)).join(", ")}`;
}

/** Lo que se pregunta antes de deshacer: qué pasará, sin sorpresas. */
export function undoQuestion(c: ChangesInfo): string {
  const names = c.cambios.slice(0, 12).map((x) => `· ${x.archivo} (${x.tipo})`).join("\n");
  const more = c.total > 12 ? `\n· y ${c.total - 12} más` : "";
  return `Estos archivos vuelven a como estaban antes de esta petición, también si los cambiaste tú mientras Alfred trabajaba. Los creados se quitan.\n\n${names}${more}\n\nLo que hayas cambiado después no se toca. Puedes volver a ponerlo con «Rehacer».\n\n¿Deshacer?`;
}

/** Qué archivos cambiaron en una petición, con su botón de deshacer. */
export function Changes({ c, onUndo, onOpenFile, busy }: { c: ChangesInfo; onUndo?: (c: ChangesInfo) => Promise<unknown>; onOpenFile?: (path: string) => void; busy: boolean }) {
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => setWaiting(false), [c]);
  const run = async () => {
    setError(undefined);
    if (!c.deshecho && !(await askYesNo(undoQuestion(c)))) return;
    setWaiting(true);
    await onUndo?.(c).catch((e) => { setWaiting(false); setError(String(e)); });
  };
  const failed = error ?? c.error;
  return (
    <div className="msg-new ml-[52px] text-xs text-muted-foreground">
      <div className="flex items-start gap-3">
        <details className="min-w-0">
          <summary className="cursor-pointer font-mono hover:text-foreground">
            {c.total ? <>{c.deshecho ? "Deshecho · " : "Cambios en la carpeta · "}{changesSummary(c)}</> : "Cambiaron archivos de los que no hay copia"}
          </summary>
          <ul className="mt-1 space-y-0.5 border-l pl-3 font-mono">
            {c.cambios.map((x) => (
              <li key={x.archivo} className="truncate" title={x.archivo}>
                {DID[x.tipo]}{" "}
                {x.tipo === "borrado" || c.deshecho || !onOpenFile ? x.archivo : <button className="underline hover:text-foreground" onClick={() => onOpenFile(`${c.carpeta}/${x.archivo}`)}>{x.archivo}</button>}
              </li>
            ))}
            {c.total > c.cambios.length && <li>y {c.total - c.cambios.length} más</li>}
          </ul>
          {c.sinCopia.length > 0 && (
            <p className="mt-1">No se pueden devolver, porque Excubia no copia claves ni archivos muy grandes: {c.sinCopia.join(", ")}</p>
          )}
        </details>
        {onUndo && c.total > 0 && (
          <button disabled={busy || waiting} onClick={() => void run()} title={busy ? "Cuando Alfred termine" : undefined}
            className="flex shrink-0 items-center gap-1 font-semibold underline hover:text-foreground disabled:opacity-50">
            {c.deshecho ? <Redo2 className="size-3.5" /> : <Undo2 className="size-3.5" />}
            {waiting ? "Un momento…" : c.deshecho ? "Rehacer" : "Deshacer"}
          </button>
        )}
      </div>
      {!!c.saltados?.length && (
        <p role="status" className="mt-1 text-state-blocked">
          Sin tocar: {c.saltados.map((s) => `${s.archivo} (${s.porque})`).join(", ")}
        </p>
      )}
      {failed && <p role="alert" className="mt-1 text-destructive">{failed}</p>}
    </div>
  );
}
