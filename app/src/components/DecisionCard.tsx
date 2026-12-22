import { Scale } from "lucide-react";
import { useState } from "react";
import { motion } from "motion/react";
import { Button } from "@/components/ui/button";
import type { Decision } from "@/lib/session";
import { Md } from "@/components/Markdown";

// Una decisión que Alfred dejó pendiente. Se responde con una opción o con texto libre; la respuesta se
// guarda y Alfred las recibe todas juntas en un solo mensaje. La opción que recomienda va primera y marcada.
export function DecisionCard({ decision, warning, position, total, onAnswer, onLater, onDismiss, onOpenFile }: { decision: Decision; /** Reparo del juez que conviene ver antes de contestar. */ warning?: string; position: number; total: number; onAnswer: (text: string) => void; onLater: () => void; onDismiss: () => void; onOpenFile?: (path: string) => void }) {
  // Las opciones largas parten en varias líneas dentro de la tarjeta (antes se salían por el borde).
  const wrap = "h-auto max-w-full whitespace-normal py-1.5 text-left";
  const [text, setText] = useState("");
  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="border-2 border-foreground bg-card shadow-[var(--comic-shadow)]">
      <div className="comic-halftone flex items-center justify-between border-b-2 border-foreground px-4 py-2">
        <span className="comic-title text-sm">Tu decisión</span>
        {total > 1 && <span className="font-mono text-xs text-muted-foreground">{position} de {total}</span>}
      </div>
      <div className="space-y-3 px-4 py-3">
        {warning && <p role="status" className="flex items-center gap-1.5 text-xs font-semibold text-primary"><Scale className="size-3.5 shrink-0" />{warning}</p>}
        <div className="text-sm font-medium"><Md text={decision.pregunta} onOpenFile={onOpenFile} inline /></div>
        {decision.opciones.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {[...decision.opciones].sort((a, b) => Number(b === decision.recomendada) - Number(a === decision.recomendada)).map((o) =>
              o === decision.recomendada ? (
                <Button key={o} className={wrap} onClick={() => onAnswer(o)} title="La que recomienda Alfred">★ {o}</Button>
              ) : (
                <Button key={o} className={wrap} variant="secondary" onClick={() => onAnswer(o)}>{o}</Button>
              ))}
          </div>
        )}
        {decision.opciones.length > 1 && !decision.recomendada && (
          // Sin recomendación la persona decide a ciegas: se la puede pedir con un clic (la tarjeta queda superada).
          <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            Alfred no dijo cuál recomienda.
            <button className="font-semibold text-foreground underline" onClick={() => onAnswer(ASK_RECOMMENDATION)}>Pídele su recomendación</button>
          </p>
        )}
        {decision.porque && (
          <p className="text-xs text-muted-foreground">
            <span className="font-semibold text-foreground">Alfred recomienda{decision.recomendada ? " «" + decision.recomendada + "»" : ""}:</span> {decision.porque}
          </p>
        )}
        <div className="flex gap-2">
          <input value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === "Enter" && text.trim() && onAnswer(text.trim())}
            placeholder={decision.opciones.length ? "…o responde con tus palabras" : "Tu respuesta"} className="min-w-0 flex-1 border bg-background px-2 py-1 text-sm" />
          <Button disabled={!text.trim()} onClick={() => onAnswer(text.trim())}>Responder</Button>
        </div>
        <div className="flex gap-3 text-xs">
          {total > 1 && <button className="text-muted-foreground hover:text-foreground" onClick={onLater}>Después</button>}
          <button className="text-muted-foreground hover:text-foreground" onClick={onDismiss} title="Quitar sin mandarle nada a Alfred (ya está decidido o no procede)">Descartar</button>
        </div>
      </div>
    </motion.div>
  );
}

/** Lo que se le manda a Alfred cuando una decisión llega sin recomendación. */
export const ASK_RECOMMENDATION = "No me dijiste cuál recomiendas. Dime cuál de esas opciones recomiendas y por qué, en una frase, y vuelve a escribir la DECISIÓN con (recomendada) y PORQUE.";

/** Respuestas guardadas que Alfred aún no recibió: le llegan juntas al contestar la última, o ya con el botón. */
export function SavedAnswers({ count, left, working, onSend }: { count: number; left: number; working: boolean; onSend: () => void }) {
  if (count === 0) return null;
  const what = count === 1 ? "1 respuesta guardada" : `${count} respuestas guardadas`;
  const when = working ? "Alfred las recibe al terminar lo que está haciendo" : left === 1 ? "Alfred las recibe juntas cuando contestes la que queda" : left > 0 ? `Alfred las recibe juntas cuando contestes las ${left} que quedan` : "Saliendo hacia Alfred…";
  return (
    <div className="flex items-center gap-3 border-l-4 border-primary bg-card px-4 py-2.5 text-sm">
      <span className="flex-1"><span className="font-semibold">{what}</span> <span className="text-muted-foreground">· {when}</span></span>
      {!working && left > 0 && <Button size="sm" variant="secondary" onClick={onSend}>Enviar ya</Button>}
    </div>
  );
}
