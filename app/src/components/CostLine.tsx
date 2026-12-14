import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

interface Costs {
  turn: number | null;
  conversation: number;
  today: number;
  month: number;
  recent: { conversationId: string; title: string; at: number; usd: number }[];
}

const usd = (n: number) => `${n.toLocaleString("es", { minimumFractionDigits: 2, maximumFractionDigits: n < 0.1 ? 3 : 2 })} US$`;
const hour = (secs: number) => new Date(secs * 1000).toLocaleString("es", { weekday: "short", hour: "2-digit", minute: "2-digit" });

// Una línea discreta: lo que costó el último turno y la conversación. El «?» abre el resumen (hoy, este mes y
// las últimas ejecuciones). Con suscripción es el precio de API equivalente: mide cuánto cupo se gasta.
export function CostLine({ conversationId, version }: { conversationId?: string; version: number }) {
  const [c, setC] = useState<Costs | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!conversationId) return setC(null);
    invoke<Costs>("costs_summary", { conversationId }).then(setC).catch(() => setC(null));
  }, [conversationId, version]);
  if (!c || c.turn === null) return null;
  return (
    <div className="relative font-mono text-xs text-muted-foreground">
      <span>Este turno {usd(c.turn)} · conversación {usd(c.conversation)}</span>
      <button onClick={() => setOpen((o) => !o)} aria-expanded={open} title="Resumen de gasto"
        className="ml-2 inline-grid size-4 place-items-center rounded-full border text-[10px] leading-none hover:bg-muted hover:text-foreground">?</button>
      {open && (
        <div role="dialog" className="absolute bottom-full left-0 z-10 mb-2 w-80 border-2 border-foreground bg-card p-3 font-sans text-foreground shadow-[var(--comic-shadow)]">
          <div className="flex justify-between text-sm"><span>Hoy</span><span className="font-semibold">{usd(c.today)}</span></div>
          <div className="flex justify-between text-sm"><span>Este mes</span><span className="font-semibold">{usd(c.month)}</span></div>
          {c.recent.length > 0 && (
            <>
              <p className="mt-3 mb-1 text-xs text-muted-foreground">Últimas ejecuciones</p>
              <ul className="space-y-0.5">
                {c.recent.map((r) => (
                  <li key={`${r.conversationId}-${r.at}`} className="flex gap-2 text-xs">
                    <span className="w-20 shrink-0 text-muted-foreground">{hour(r.at)}</span>
                    <span className={`min-w-0 flex-1 truncate ${r.conversationId === conversationId ? "font-semibold" : ""}`}>{r.title}</span>
                    <span className="font-mono">{usd(r.usd)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          <p className="mt-3 text-[11px] text-muted-foreground">Precio de API equivalente. Con tu suscripción no se cobra aparte: indica cuánto cupo gasta cada turno.</p>
        </div>
      )}
    </div>
  );
}
