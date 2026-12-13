import { useEffect, useState } from "react";

/** Mientras Alfred no ha dicho nada todavía. La primera vez el motor tarda en arrancar (Windows lo
 *  revisa), así que, si se alarga, se explica en vez de dejar la pantalla quieta. */
export function Waiting() {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 8000);
    return () => clearTimeout(t);
  }, []);
  return (
    <div className="border bg-card px-4 py-3 text-sm" role="status">
      <p>{slow ? "Preparando a Alfred…" : "Alfred está pensando…"}</p>
      {slow && <p className="mt-1 text-muted-foreground">La primera vez puede tardar un par de minutos.</p>}
    </div>
  );
}
