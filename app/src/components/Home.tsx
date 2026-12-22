import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { FolderGit2, MessageSquare, Plus, ShieldAlert } from "lucide-react";
import { DecisionCard, SavedAnswers } from "@/components/DecisionCard";
import type { ConversationSummary } from "@/lib/useConversations";
import type { Project } from "@/lib/useProjects";

// Inicio: lo que te necesita (de una en una, respondiendo aquí mismo), lo que está en marcha y los
// proyectos con su avance. Es lo mismo que ve el móvil al abrir, pero cada uno mira lo suyo.
export function Home({ conversations, projects, onOpen, onProject, onNew, onOpenFile, onChanged }: {
  conversations: ConversationSummary[];
  projects: Project[];
  onOpen: (id: string) => void;
  onProject: (folder: string) => void;
  onNew: () => void;
  onOpenFile: (path: string, conversationId: string) => void;
  onChanged: () => void;
}) {
  const [later, setLater] = useState<string[]>([]);
  const all = conversations.flatMap((c) => c.decisions.map((d) => ({ ...d, conversation: c })));
  const queue = [...all.filter((d) => !later.includes(d.id)), ...all.filter((d) => later.includes(d.id))];
  const d = queue[0];
  const waiting = conversations.filter((c) => c.approvals > 0);
  const saved = conversations.filter((c) => (c.ready ?? 0) > 0);
  const running = conversations.filter((c) => c.running && c.approvals === 0);
  const inProject = (c: ConversationSummary) => projects.some((p) => p.folder.toLowerCase().replace(/[\\/]+$/, "") === c.folder.toLowerCase().replace(/[\\/]+$/, ""));
  const loose = conversations.filter((c) => !inProject(c)).slice(0, 6);
  const fail = (e: unknown) => window.alert(String(e));
  const label = "comic-title text-xs text-muted-foreground";

  return (
    <section className="app-backdrop flex-1 overflow-y-auto px-6 py-6">
      <div className="mx-auto max-w-4xl space-y-8">
        {(d || waiting.length > 0) && (
          <div className="space-y-3">
            <p className="comic-title text-xs text-state-blocked">Te necesita · {queue.length + waiting.length}</p>
            {waiting.map((c) => (
              <button key={c.id} onClick={() => onOpen(c.id)} className="flex w-full items-center gap-3 border-l-4 border-state-blocked bg-card px-4 py-3 text-left text-sm hover:bg-muted">
                <ShieldAlert className="size-4 shrink-0 text-state-blocked" />
                <span className="flex-1">Alfred espera tu permiso en «{c.title}» <span className="text-muted-foreground">· {c.project}</span></span>
                <span className="text-xs font-semibold">Abrir</span>
              </button>
            ))}
            {saved.map((c) => (
              <div key={c.id} className="space-y-1">
                <p className="text-xs text-muted-foreground">{c.project} · {c.title}</p>
                <SavedAnswers count={c.ready ?? 0} left={c.pending} working={c.running}
                  onSend={() => void invoke("decisions_send", { conversationId: c.id }).then(onChanged, fail)} />
              </div>
            ))}
            {d && (
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground">
                  {d.conversation.project} · <button onClick={() => onOpen(d.conversation.id)} className="underline hover:text-foreground">{d.conversation.title}</button>
                </p>
                <DecisionCard key={d.id} decision={d} position={1} total={queue.length} onOpenFile={(p) => onOpenFile(p, d.conversation.id)}
                  onAnswer={(text) => void invoke("decision_answer", { conversationId: d.conversation.id, id: d.id, text }).then(onChanged, fail)}
                  onLater={() => setLater((l) => [...l.filter((x) => x !== d.id), d.id])}
                  onDismiss={() => void invoke("decision_dismiss", { conversationId: d.conversation.id, id: d.id }).then(onChanged, fail)} />
              </div>
            )}
          </div>
        )}

        {running.length > 0 && (
          <div className="space-y-2">
            <p className={label}>En marcha · {running.length}</p>
            {running.map((c) => (
              <button key={c.id} onClick={() => onOpen(c.id)} className="flex w-full items-center gap-3 border bg-card px-4 py-2.5 text-left text-sm hover:border-foreground">
                <span className="size-2 animate-pulse rounded-full bg-[var(--state-working)]" />
                <span className="flex-1 truncate">{c.title}</span>
                <span className="text-xs text-muted-foreground">{c.project}</span>
              </button>
            ))}
          </div>
        )}

        <div className="space-y-2">
          <p className={label}>Proyectos · {projects.length}</p>
          {projects.length === 0 && <p className="text-sm text-muted-foreground">Aún no hay proyectos. Cualquier conversación se puede convertir en uno cuando quieras darle objetivo y tablero.</p>}
          <div className="grid grid-cols-2 gap-3">
            {projects.map((p) => {
              const doing = p.tasks.filter((t) => t.estado === "en curso").length;
              const review = p.tasks.filter((t) => t.estado === "para revisar").length;
              return (
                <button key={p.folder} onClick={() => onProject(p.folder)} className="space-y-2 border bg-card p-4 text-left hover:border-foreground">
                  <div className="flex items-center gap-2">
                    <FolderGit2 className="size-4" />
                    <span className="comic-title flex-1 truncate text-sm">{p.project}</span>
                    {p.running && <span className="size-2 animate-pulse rounded-full bg-[var(--state-working)]" title="Alfred trabaja aquí" />}
                    <span className="font-mono text-sm">{p.progress}%</span>
                  </div>
                  <p className="line-clamp-2 text-sm text-muted-foreground">«{p.goal}»</p>
                  <div className="h-1.5 bg-muted"><div className="h-1.5 bg-primary" style={{ width: `${p.progress}%` }} /></div>
                  <p className="text-xs text-muted-foreground">
                    {p.forYou.length > 0 && <span className="font-semibold text-state-blocked">{p.forYou.length} para ti · </span>}
                    {doing} en curso · {review} para revisar · {p.tasks.length} tareas
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-2">
          <p className={label}>Conversaciones sueltas</p>
          {loose.map((c) => (
            <button key={c.id} onClick={() => onOpen(c.id)} className="flex w-full items-center gap-3 border bg-card px-4 py-2.5 text-left text-sm hover:border-foreground">
              <MessageSquare className="size-4 shrink-0" />
              <span className="flex-1 truncate">{c.title}</span>
              <span className="text-xs text-muted-foreground">{c.project}</span>
            </button>
          ))}
          <button onClick={onNew} className="flex items-center gap-2 px-3 py-2 text-sm font-semibold hover:bg-muted"><Plus className="size-4" /> Nueva conversación</button>
        </div>
      </div>
    </section>
  );
}
