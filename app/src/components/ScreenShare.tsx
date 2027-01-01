import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { MonitorSmartphone } from "lucide-react";
import { Button } from "@/components/ui/button";

export interface ScreenStatus { on: boolean; watcher: string | null }

export const shareText = (s: ScreenStatus): string =>
  s.watcher ? `${s.watcher} está viendo tu pantalla ahora.`
    : s.on ? "Encendido. Mientras alguien mire, verás un aviso arriba en la pantalla con el botón para cortar."
    : "Apagado. Si lo enciendes, tus móviles emparejados podrán ver esta pantalla, pero no tocar nada. No se graba.";

// Ver la pantalla del PC en el móvil: solo se enciende aquí, en el PC.
export function ScreenShare() {
  const [status, setStatus] = useState<ScreenStatus | null>(null);
  const [error, setError] = useState("");
  const refresh = useCallback(() => {
    invoke<ScreenStatus>("screen_status").then(setStatus).catch((e) => setError(String(e)));
  }, []);
  useEffect(() => {
    refresh();
    const off = listen("screen", refresh);
    return () => void off.then((f) => f());
  }, [refresh]);

  if (!status) return error ? <p className="border-l-4 border-destructive bg-card px-4 py-2 text-sm">{error}</p> : null;
  const set = (on: boolean) => {
    setError("");
    invoke("screen_set", { on }).catch((e) => setError(String(e))).finally(refresh);
  };
  return (
    <div className={`flex items-center gap-4 border-l-4 bg-card px-4 py-3 ${status.watcher ? "border-state-blocked" : status.on ? "border-primary" : "border-border"}`}>
      <MonitorSmartphone className="size-5 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">Ver esta pantalla en el móvil</p>
        <p className="text-xs text-muted-foreground">{shareText(status)}</p>
        {error && <p className="text-xs text-destructive">{error}</p>}
      </div>
      <Button variant={status.on ? "outline" : "default"} onClick={() => set(!status.on)}>
        {status.watcher ? "Cortar y apagar" : status.on ? "Apagar" : "Encender"}
      </Button>
    </div>
  );
}

/** La ventanita de arriba mientras alguien mira. Sin animaciones: cada parpadeo sería una imagen más que enviar. */
export function ScreenNotice() {
  const [who, setWho] = useState("Tu móvil");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const look = () => invoke<ScreenStatus>("screen_status").then((s) => s.watcher && setWho(s.watcher)).catch(() => undefined);
    void look();
    const t = setInterval(look, 2000);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="flex h-screen items-center gap-3 border-2 border-primary bg-card px-3" role="status">
      <span className="size-2.5 shrink-0 rounded-full bg-destructive" />
      <p className="min-w-0 flex-1 truncate text-sm font-semibold" title={who}>{failed ? "No se pudo cortar. Cierra Excubia." : `${who} ve tu pantalla`}</p>
      <Button size="sm" onClick={() => invoke("screen_set", { on: false }).catch(() => setFailed(true))}>Cortar</Button>
    </div>
  );
}
