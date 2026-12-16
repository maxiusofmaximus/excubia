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
      note: started && seconds >= 90 ? "El modelo está tardando en contestar. Si se alarga, pulsa Parar (■) y prueba con otro modelo." : undefined,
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
