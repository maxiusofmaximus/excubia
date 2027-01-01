import { useState } from "react";
import { motion } from "motion/react";
import { ShieldAlert } from "lucide-react";
import { MailCard } from "@/components/MailCard";
import { Button } from "@/components/ui/button";
import { toolLabel, type Approval } from "@/lib/session";

// Globo de permiso: flota justo encima del cuadro de escribir, mínimo, para contestar sin buscarlo en el
// hilo. Lo que pide va en una línea; el detalle (lo que dijo Alfred, el comando entero) se despliega.
export function ApprovalBubble({ approvals, onAnswer }: { approvals: Approval[]; onAnswer: (id: string, allow: boolean, always?: boolean, edit?: Record<string, string>) => void }) {
  const [open, setOpen] = useState(false);
  const a = approvals[0];
  if (!a) return null;
  if (a.mail) return <MailCard key={a.id} a={a} mail={a.mail} more={approvals.length - 1} onAnswer={(allow, always, edit) => onAnswer(a.id, allow, always, edit)} />;
  // La primera línea del motivo va en la cabecera; las demás (a quién va un correo, un aviso) se ven siempre debajo.
  const [head, ...notes] = a.reason.split("\n");
  return (
    <motion.div key={a.id} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} role="alertdialog" aria-label="Alfred pide permiso"
      className="mb-2 border-2 border-foreground bg-card px-3 py-2 shadow-[var(--comic-shadow)]">
      <div className="flex items-center gap-2 text-sm">
        <ShieldAlert className="size-4 shrink-0 text-state-blocked" />
        <button onClick={() => setOpen((o) => !o)} title="Ver el detalle" className="min-w-0 flex-1 text-left [overflow-wrap:anywhere]">
          {a.tool === "Carpeta" ? (
            // Lo que importa es qué carpeta; la explicación larga va en el detalle.
            <span className="font-semibold">Alfred pide trabajar en «{a.summary.split(/[\\/]/).filter(Boolean).pop()}»</span>
          ) : (
            <>
              <span className="line-clamp-3 font-semibold text-pretty">{head}</span>
              {/* En su propia línea: pegado al texto, lo partía a media frase. Desplegado ya se ve entero abajo. */}
              {a.summary && !open && <span className="mt-0.5 block truncate font-mono text-xs text-muted-foreground">{a.summary}</span>}
            </>
          )}
        </button>
        <button onClick={() => setOpen((o) => !o)} className="shrink-0 text-xs font-semibold underline">{open ? "Ocultar" : "Ver todo"}</button>
        {approvals.length > 1 && <span className="font-mono text-xs text-muted-foreground">1 de {approvals.length}</span>}
        <Button size="sm" onClick={() => onAnswer(a.id, true)}>Permitir</Button>
        {a.canAlways && <Button size="sm" variant="secondary" title="Permitir siempre en este proyecto" onClick={() => onAnswer(a.id, true, true)}>Siempre</Button>}
        <Button size="sm" variant="ghost" onClick={() => onAnswer(a.id, false)}>No</Button>
      </div>
      {a.tool !== "Carpeta" && notes.length > 0 && <p className="mt-1 pl-6 text-sm text-state-blocked">{notes.join(" ")}</p>}
      {open && (
        <div className="mt-2 space-y-2 border-t pt-2">
          {a.tool === "Carpeta" && <p className="text-sm">{a.reason}</p>}
          {a.context && <p className="border-l-2 border-[var(--accent)] pl-3 text-sm italic text-muted-foreground">Alfred: {a.context}</p>}
          <p className="font-mono text-xs text-muted-foreground">{toolLabel(a.tool)}</p>
          {a.summary && <pre className="max-h-72 overflow-auto rounded-sm bg-muted px-3 py-2 font-mono text-xs whitespace-pre-wrap">{a.summary}</pre>}
        </div>
      )}
    </motion.div>
  );
}
