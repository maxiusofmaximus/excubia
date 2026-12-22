import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Button } from "@/components/ui/button";
import { askYesNo } from "@/lib/confirm";

export type Installed = {
  fecha: string;
  gestor: string;
  paquetes: string[];
  donde: "sistema" | "usuario" | "fuera";
  carpeta: string;
  comando: string;
  quitar?: string;
  sePuedeQuitar?: boolean;
};

/** Dónde quedó, en palabras de la persona. */
export function placeText(i: Pick<Installed, "donde" | "gestor">): string {
  if (i.donde === "sistema") return "para todo el PC";
  if (i.donde === "usuario") return "solo para tu usuario";
  return /^(npm|pnpm|yarn|bun)$/.test(i.gestor) ? "en una carpeta fuera del proyecto (se va al borrar esa carpeta)" : "fuera del proyecto";
}

/** La fecha corta: «21 dic. 2026, 18:05». */
export function whenText(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("es", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

// Lo que Alfred instaló en el PC con tu permiso (cada instalación pasa por una tarjeta): para revisarlo y quitarlo.
export function InstalledList() {
  const [list, setList] = useState<Installed[] | undefined>();
  const [busy, setBusy] = useState<string | undefined>();
  const [note, setNote] = useState<string | undefined>();
  const load = () => invoke<Installed[]>("installs_list").then(setList).catch(() => setList([]));
  useEffect(() => {
    void load();
  }, []);
  const remove = async (i: Installed, olvidar: boolean) => {
    const what = i.paquetes.join(", ") || "esta instalación";
    if (!olvidar && !(await askYesNo(`¿Desinstalar ${what} (con ${i.gestor})?`))) return;
    setBusy(i.fecha);
    setNote(undefined);
    try {
      setNote(await invoke<string>("install_remove", { fecha: i.fecha, olvidar }));
      await load();
    } catch (e) {
      setNote(String(e));
    } finally {
      setBusy(undefined);
    }
  };
  return (
    <div>
      <h2 className="comic-title text-lg">Lo que Alfred instaló</h2>
      <p className="mt-1 mb-3 max-w-3xl text-sm text-muted-foreground">
        Instalar algo en el PC (fuera de un proyecto) siempre pide tu permiso. Lo que permitiste queda aquí para revisarlo o quitarlo.
      </p>
      {list === undefined ? (
        <p className="text-sm text-muted-foreground">Cargando…</p>
      ) : list.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nada todavía.</p>
      ) : (
        <ul className="max-w-3xl space-y-2">
          {list.map((i) => (
            <li key={i.fecha} className="border-2 border-border bg-card px-4 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold">{i.paquetes.join(", ") || "(sin nombre en el comando)"}</span>
                <span className="text-xs text-muted-foreground">con {i.gestor} · {placeText(i)} · {whenText(i.fecha)}</span>
                <span className="ml-auto flex gap-2">
                  {i.sePuedeQuitar && (
                    <Button size="sm" variant="secondary" disabled={busy !== undefined} onClick={() => void remove(i, false)}>
                      {busy === i.fecha ? "Quitando…" : "Desinstalar"}
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" disabled={busy !== undefined} title="Sacarlo de esta lista sin desinstalar nada" onClick={() => void remove(i, true)}>
                    Olvidar
                  </Button>
                </span>
              </div>
              <p className="mt-1 truncate font-mono text-xs text-muted-foreground" title={i.comando}>{i.comando}</p>
              {!i.sePuedeQuitar && i.quitar && <p className="mt-1 font-mono text-xs">Para quitarlo: {i.quitar}</p>}
            </li>
          ))}
        </ul>
      )}
      {note && <p role="status" className="mt-2 text-sm">{note}</p>}
    </div>
  );
}
