import { Check } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { useEffect, useState } from "react";

export type StepState = "done" | "active" | "pending";
export interface WaitingStep { label: string; state: StepState; note?: string }

const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

/** Los pasos mientras Alfred no ha contestado todavía, según si el motor ya arrancó y cuánto lleva. */
export function waitingSteps(started: boolean, seconds: number): WaitingStep[] {
  return [
    { label: "Mensaje recibido", state: "done" },
    started
      ? { label: "Motor listo", state: "done" }
      : {
          label: "Arrancando el motor",
          state: "active",
          // La primera vez Windows revisa el motor y tarda: se explica en vez de dejar la pantalla quieta.
          note: seconds >= 8 ? "La primera vez puede tardar un par de minutos." : undefined,
        },
    {
      label: "Alfred está pensando",
      state: started ? "active" : "pending",
      // El motor ya arrancó: si el modelo no contesta, que la persona sepa que puede cambiarlo.
      // Tardar no es estar parado: hay proveedores que tardan media hora o más. Se tranquiliza, no se alarma.
      note: started && seconds >= 90 ? "Algunos modelos tardan varios minutos (o mucho más) en contestar. Alfred sigue esperando; no hace falta hacer nada." : undefined,
    },
  ];
}

function Dot({ state }: { state: StepState }) {
  const still = useReducedMotion();
  if (state === "done")
    return (
      <span className="grid size-4 place-items-center rounded-full bg-primary text-primary-foreground">
        <Check className="size-3" strokeWidth={3} />
      </span>
    );
  if (state === "pending") return <span className="block size-4 rounded-full border border-muted-foreground/50" />;
  return (
    <span className="relative grid size-4 place-items-center">
      {!still && (
        <motion.span className="absolute inset-0 rounded-full bg-primary/40" animate={{ scale: [1, 1.8], opacity: [0.6, 0] }}
          transition={{ duration: 1.4, repeat: Infinity, ease: "easeOut" }} />
      )}
      <span className="size-2.5 rounded-full bg-primary" />
    </span>
  );
}

/** Mientras Alfred no ha dicho nada todavía: qué está pasando, paso a paso, y cuánto lleva. */
export function Waiting({ started = false }: { started?: boolean }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const steps = waitingSteps(started, seconds);
  return (
    <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} className="border bg-card px-4 py-3 text-sm" role="status" aria-live="polite">
      <ol className="space-y-2">
        {steps.map((s) => (
          <motion.li key={s.label} layout="position" className="flex items-start gap-3">
            <span className="mt-0.5"><Dot state={s.state} /></span>
            <div className="min-w-0 flex-1">
              <p className="flex items-baseline gap-2">
                <span className={s.state === "active" ? "agent-shimmer font-medium" : s.state === "pending" ? "text-muted-foreground" : ""}>{s.label}</span>
                {s.state === "active" && <span className="font-mono text-xs text-muted-foreground">{clock(seconds)}</span>}
              </p>
              {s.note && (
                <motion.p initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="mt-0.5 text-muted-foreground">{s.note}</motion.p>
              )}
            </div>
          </motion.li>
        ))}
      </ol>
    </motion.div>
  );
}

export interface QuotaWait { porque: string; hasta: number; intento: number }

/** Lo que se dice mientras Alfred espera a que vuelva la cuota: a qué hora sigue y cuánto falta. */
export function quotaWaitText(w: QuotaWait, now = Date.now()): { title: string; when: string } {
  const left = Math.max(0, Math.round((w.hasta - now) / 1000));
  const h = Math.floor(left / 3600);
  const rest = h ? `${h} h ${Math.floor((left % 3600) / 60)} min` : left < 60 ? "menos de un minuto" : `${Math.ceil(left / 60)} min`;
  const at = new Date(w.hasta).toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" });
  return { title: `${w.porque}: Alfred espera y seguirá solo`, when: `Vuelve a intentarlo a las ${at} (faltan ${rest}).` };
}

/** Corte pasajero (sin cuota o proveedor saturado): el trabajo no se da por parado, solo espera. */
export function QuotaWaiting({ wait, onAccounts }: { wait: QuotaWait; onAccounts?: () => void }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const { title, when } = quotaWaitText(wait, now);
  return (
    <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} className="flex items-start gap-3 border bg-card px-4 py-3 text-sm" role="status" aria-live="polite">
      <span className="mt-0.5"><Dot state="active" /></span>
      <div className="min-w-0 flex-1">
        <p className="font-medium">{title}</p>
        <p className="text-muted-foreground">{when} No hace falta hacer nada; si prefieres no esperar, pulsa Parar (■).</p>
        {onAccounts && <button onClick={onAccounts} className="mt-1 text-xs font-semibold underline">Cambiar de cuenta en Ajustes</button>}
      </div>
    </motion.div>
  );
}
