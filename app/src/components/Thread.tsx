import { motion } from "motion/react";
import type { ThreadEntry } from "@/lib/session";

// Zona de lectura: sobria, sin inclinaciones ni letra de cómic.
export function Thread({ entries }: { entries: ThreadEntry[] }) {
  return (
    <div className="space-y-3">
      {entries.map((e, i) => (
        <motion.div key={i} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.15 }}>
          {e.kind === "user" && <div className="ml-auto w-fit max-w-[75%] rounded-md bg-secondary px-3 py-2 text-sm">{e.text}</div>}
          {e.kind === "agent" && <div className="max-w-[85%] whitespace-pre-wrap text-sm leading-relaxed">{e.text}</div>}
          {e.kind === "tool" && (
            <div className="flex items-baseline gap-2 font-mono text-xs text-muted-foreground">
              <span className="text-accent-text">{e.name}</span>
              <span className="truncate">{e.summary}</span>
            </div>
          )}
        </motion.div>
      ))}
    </div>
  );
}
