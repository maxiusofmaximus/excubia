import { useState } from "react";
import { motion } from "motion/react";
import { Button } from "@/components/ui/button";
import type { Decision } from "@/lib/session";
import { Md } from "@/components/Markdown";

// Una decisión que Alfred dejó pendiente en este proyecto. Se responde con una opción o con texto libre;
// la respuesta queda anotada y Alfred sigue con ella.
export function DecisionCard({ decision, position, total, onAnswer, onLater, onDismiss, onOpenFile }: { decision: Decision; position: number; total: number; onAnswer: (text: string) => void; onLater: () => void; onDismiss: () => void; onOpenFile?: (path: string) => void }) {
  const [text, setText] = useState("");
  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="border-2 border-foreground bg-card shadow-[var(--comic-shadow)]">
      <div className="comic-halftone flex items-center justify-between border-b-2 border-foreground px-4 py-2">
        <span className="comic-title text-sm">Tu decisión</span>
        {total > 1 && <span className="font-mono text-xs text-muted-foreground">{position} de {total}</span>}
      </div>
      <div className="space-y-3 px-4 py-3">
        <div className="text-sm font-medium"><Md text={decision.pregunta} onOpenFile={onOpenFile} inline /></div>
        {decision.opciones.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {decision.opciones.map((o) => <Button key={o} variant="secondary" onClick={() => onAnswer(o)}>{o}</Button>)}
          </div>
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
