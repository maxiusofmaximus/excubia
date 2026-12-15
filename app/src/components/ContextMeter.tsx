// Cuánto de la memoria de la conversación (ventana de contexto del motor) está ocupado. Al llenarse, el motor
// la resume solo; para un tema nuevo conviene empezar otra conversación.
export function contextNote(pct: number): string | undefined {
  if (pct >= 80) return "Casi llena: Alfred la resumirá solo para seguir. Para un tema nuevo, mejor una conversación nueva.";
  return undefined;
}

export function ContextMeter({ pct }: { pct?: number }) {
  if (pct === undefined) return null;
  const note = contextNote(pct);
  return (
    <div className="font-mono text-xs text-muted-foreground" title="Cuánto recuerda ya el motor de esta conversación">
      <span className="inline-flex items-center gap-2">
        Memoria de la conversación
        <span className="inline-block h-1.5 w-20 bg-muted" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Memoria de la conversación">
          <span className={`block h-full ${pct >= 80 ? "bg-[var(--accent)]" : "bg-foreground/50"}`} style={{ width: `${pct}%` }} />
        </span>
        {pct} %
      </span>
      {note && <p className="mt-1 font-sans text-[var(--accent-text)]">{note}</p>}
    </div>
  );
}
