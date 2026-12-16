import { useEffect, useState } from "react";

/** Lo que se dice mientras Alfred no ha contestado todavía, según cuánto lleva. */
export function waitingText(started: boolean, seconds: number): { title: string; note?: string } {
  // La primera vez el motor tarda en arrancar (Windows lo revisa): se explica en vez de dejar la pantalla quieta.
  if (!started) return seconds < 8 ? { title: "Alfred está pensando…" } : { title: "Preparando a Alfred…", note: "La primera vez puede tardar un par de minutos." };
  // El motor ya arrancó: si el modelo no contesta, que la persona sepa que puede cambiarlo.
  if (seconds >= 90) return { title: "Alfred está pensando…", note: "El modelo está tardando en contestar. Si se alarga, pulsa Parar (■) y prueba con otro modelo." };
  return { title: "Alfred está pensando…" };
}

/** Mientras Alfred no ha dicho nada todavía. */
export function Waiting({ started = false }: { started?: boolean }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const { title, note } = waitingText(started, seconds);
  return (
    <div className="border bg-card px-4 py-3 text-sm" role="status">
      <p>{title}</p>
      {note && <p className="mt-1 text-muted-foreground">{note}</p>}
    </div>
  );
}
