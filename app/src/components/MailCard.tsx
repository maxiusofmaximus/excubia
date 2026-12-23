import { useState } from "react";
import { motion } from "motion/react";
import { Mail } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { changes, mailProblem, scheduleHint, startDraft, type MailField, type MailForm } from "@/lib/mail";
import type { Approval } from "@/lib/session";

const LABEL: Record<MailField, string> = { to: "Para", cc: "CC", bcc: "CCO", subject: "Asunto", body: "Texto", cuando: "Enviar" };
const box = "min-w-0 rounded-sm border border-input bg-background px-2 py-1 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50";
const input = `w-full ${box}`;

// Permiso de un correo: se ve entero y se puede corregir (cuenta, destinatarios, asunto, texto y hora) antes de enviarlo.
export function MailCard({ a, mail, more, onAnswer }: { a: Approval; mail: MailForm; more: number; onAnswer: (allow: boolean, always?: boolean, edit?: Record<string, string>) => void }) {
  const [d, setD] = useState(() => startDraft(mail));
  const [editing, setEditing] = useState(false);
  const [later, setLater] = useState(!!d.cuando);
  const [sent, setSent] = useState(false);
  const set = (k: MailField | "cuenta", v: string) => setD((x) => ({ ...x, [k]: v }));
  const [head, ...notes] = a.reason.split("\n");
  const problem = mailProblem(mail, d) ?? (later && !d.cuando ? "Elige la fecha y la hora." : undefined);
  const attachments = /^Adjuntos: (.+)$/m.exec(a.summary)?.[1];
  const answer = (allow: boolean, always = false) => { setSent(true); onAnswer(allow, always, allow ? changes(mail, d) : undefined); };
  const row = (k: string, label: string, child: React.ReactNode) => (
    <label key={k} className="grid grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-2 text-sm"><span className="text-xs text-muted-foreground">{label}</span>{child}</label>
  );
  return (
    <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} role="alertdialog" aria-label="Alfred pide permiso para un correo"
      className="mb-2 max-h-[min(60vh,calc(100vh-22rem))] overflow-y-auto border-2 border-foreground bg-card px-3 py-2 shadow-[var(--comic-shadow)]">
      <div className="flex items-center gap-2 text-sm">
        <Mail className="size-4 shrink-0 text-state-blocked" />
        <span className="min-w-0 flex-1 font-semibold">{mail.cuentas.length > 1 ? (mail.borrador ? "Quiere guardar este borrador." : "Quiere enviar este correo.") : head}</span>
        {more > 0 && <span className="font-mono text-xs text-muted-foreground">1 de {more + 1}</span>}
      </div>
      {notes.length > 0 && <p className="mt-1 text-sm text-state-blocked">{notes.join(" ")}</p>}
      <div className="mt-2 space-y-1.5">
        {row("cuenta", "De", mail.cuentas.length > 1
          ? <select className={input} value={d.cuenta} onChange={(e) => set("cuenta", e.target.value)}>{mail.cuentas.map((c) => <option key={c.id} value={c.id} className="bg-card text-foreground">{c.nombre}</option>)}</select>
          : <span>{mail.cuentas[0]?.nombre}</span>)}
        {(["to", "cc", "bcc", "subject"] as const).filter((k) => mail.campos.includes(k) && (editing || d[k])).map((k) =>
          row(k, LABEL[k], editing ? <input className={input} value={d[k] ?? ""} onChange={(e) => set(k, e.target.value)} /> : <span className="[overflow-wrap:anywhere]">{d[k]}</span>))}
        {mail.campos.includes("body") && (editing
          ? <Textarea aria-label="Texto del correo" className="max-h-60 overflow-y-auto" value={d.body ?? ""} onChange={(e) => set("body", e.target.value)} />
          : <p className="max-h-40 overflow-y-auto rounded-sm bg-muted px-3 py-2 text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{d.body}</p>)}
        {attachments && row("adjuntos", "Adjuntos", <span className="font-mono text-xs [overflow-wrap:anywhere]">{attachments}</span>)}
        {mail.campos.includes("cuando") && row("cuando", LABEL.cuando, (
          <span className="flex flex-wrap gap-2">
            <select aria-label="Cuándo se envía" className={box} value={later ? "luego" : "ya"} onChange={(e) => { setLater(e.target.value === "luego"); if (e.target.value === "ya") set("cuando", ""); }}>
              <option value="ya" className="bg-card text-foreground">Ahora</option>
              <option value="luego" className="bg-card text-foreground">Programar</option>
            </select>
            {later && <input type="datetime-local" aria-label="Fecha y hora de envío" className={box} value={d.cuando ?? ""} onChange={(e) => set("cuando", e.target.value)} />}
          </span>
        ))}
        {later && mail.campos.includes("cuando") && <p className="text-xs text-muted-foreground">{scheduleHint(d.cuenta)}</p>}
      </div>
      <div className="sticky -bottom-2 mt-2 flex items-center gap-2 bg-card py-2">
        {problem && <span role="alert" className="min-w-0 flex-1 text-xs text-state-blocked">{problem}</span>}
        <span className="ml-auto" />
        <Button size="sm" disabled={!!problem || sent} onClick={() => answer(true)}>{mail.borrador ? "Guardar borrador" : later ? "Programar" : "Enviar"}</Button>
        {a.canAlways && <Button size="sm" variant="secondary" disabled={!!problem || sent} title="Permitir siempre en este proyecto" onClick={() => answer(true, true)}>Siempre</Button>}
        <Button size="sm" variant="secondary" onClick={() => setEditing((x) => !x)}>{editing ? "Ver" : "Editar"}</Button>
        <Button size="sm" variant="ghost" disabled={sent} onClick={() => answer(false)}>No</Button>
      </div>
    </motion.div>
  );
}
