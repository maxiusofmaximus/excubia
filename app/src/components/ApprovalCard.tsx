import { motion } from "motion/react";
import { Button } from "@/components/ui/button";
import type { Approval } from "@/lib/session";

export function ApprovalCard({ approval, onAnswer }: { approval: Approval; onAnswer: (allow: boolean, always?: boolean) => void }) {
  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="border-2 border-foreground bg-card shadow-[var(--comic-shadow)]">
      <div className="comic-halftone flex items-center justify-between border-b-2 border-foreground px-4 py-2">
        <span className="comic-title text-sm">¿Lo permites?</span>
        <span className="font-mono text-xs text-muted-foreground">{approval.tool}</span>
      </div>
      <div className="space-y-2 px-4 py-3">
        {approval.context && <p className="border-l-2 border-[var(--accent)] pl-3 text-sm italic text-muted-foreground">Alfred: {approval.context}</p>}
        <p className="text-sm">{approval.reason}</p>
        <pre className="overflow-x-auto rounded-sm bg-muted px-3 py-2 font-mono text-xs">{approval.summary}</pre>
        <div className="flex gap-2 pt-1">
          <Button onClick={() => onAnswer(true)}>Permitir</Button>
          {approval.canAlways && (
            <Button variant="secondary" onClick={() => onAnswer(true, true)}>Permitir siempre en este proyecto</Button>
          )}
          <Button variant="ghost" onClick={() => onAnswer(false)}>Rechazar</Button>
        </div>
      </div>
    </motion.div>
  );
}
