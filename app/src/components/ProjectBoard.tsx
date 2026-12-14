import { useState } from "react";
import { askYesNo } from "@/lib/confirm";
import { invoke } from "@tauri-apps/api/core";
import { MessageSquare, Pencil, Plus } from "lucide-react";
import type { Project, Task, TaskState } from "@/lib/useProjects";
import { Button } from "@/components/ui/button";

const COLUMNS: Array<{ state: TaskState; label: string }> = [
  { state: "pendiente", label: "Por hacer" },
  { state: "en curso", label: "En curso" },
  { state: "para revisar", label: "Para revisar" },
  { state: "hecho", label: "Hecho" },
];

// Un proyecto: el objetivo con tus palabras, cuánto falta y el tablero. «Para ti» son las decisiones que
// esperan tu respuesta en cualquiera de sus conversaciones; el resto lo lleva Alfred con líneas TAREA.
export function ProjectBoard({ project, onOpen, onNew, onChanged, onRemoved }: { project: Project; onOpen: (conversationId: string) => void; onNew: () => void; onChanged: () => void; onRemoved: () => void }) {
  const [editing, setEditing] = useState(false);
  const [goal, setGoal] = useState(project.goal);
  const saveGoal = async () => {
    await invoke("project_goal", { folder: project.folder, goal }).catch((e) => window.alert(String(e)));
    setEditing(false);
    onChanged();
  };
  const column = (tasks: Task[]) =>
    tasks.map((t) => (
      <button key={t.titulo} onClick={() => t.conversationId && onOpen(t.conversationId)} title={t.conversationId ? "Abrir la conversación donde se lleva" : undefined}
        className="block w-full border bg-card px-3 py-2 text-left text-sm hover:border-foreground">
        {t.titulo}
      </button>
    ));
  return (
    <section className="app-backdrop flex-1 overflow-y-auto px-6 py-6">
      <div className="mx-auto max-w-5xl space-y-6">
        {project.plan && (() => {
          // Alfred empieza en la conversación más reciente del proyecto.
          const where = project.conversations[0];
          return (
            <div className="flex items-center gap-3 border-l-4 border-primary bg-card px-4 py-3 text-sm">
              <span className="flex-1"><span className="font-semibold">Modo plan.</span> <span className="text-muted-foreground">Alfred lee, propone el tablero y te pregunta lo que haya que definir; no cambia nada hasta que apruebes el plan.</span></span>
              <button disabled={!where || where.running} title={where?.running ? "Espera a que Alfred termine" : undefined}
                onClick={() => void invoke("project_approve_plan", { folder: project.folder, conversationId: where?.id }).then(onChanged, (e) => window.alert(String(e)))}
                className="bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground disabled:opacity-50">Aprobar plan y empezar</button>
            </div>
          );
        })()}
        <div className="space-y-2">
          <p className="comic-title text-xs text-muted-foreground">Objetivo</p>
          {editing ? (
            <div className="space-y-2">
              <textarea value={goal} onChange={(e) => setGoal(e.target.value)} rows={3} className="w-full border bg-card p-3 text-sm" />
              <div className="flex gap-2">
                <Button onClick={() => void saveGoal()} disabled={!goal.trim()}>Guardar</Button>
                <Button variant="ghost" onClick={() => { setGoal(project.goal); setEditing(false); }}>Cancelar</Button>
              </div>
            </div>
          ) : (
            <p className="flex items-start gap-2 text-lg">
              <span className="flex-1">«{project.goal}»</span>
              <button onClick={() => setEditing(true)} title="Cambiar el objetivo" className="text-muted-foreground hover:text-foreground"><Pencil className="size-4" /></button>
            </p>
          )}
          <div className="flex items-center gap-3">
            <div className="h-2 flex-1 bg-muted"><div className="h-2 bg-primary transition-all" style={{ width: `${project.progress}%` }} /></div>
            <span className="font-mono text-sm">{project.progress}%</span>
          </div>
          {project.tasks.length === 0 && <p className="text-sm text-muted-foreground">Alfred todavía no ha propuesto el tablero; aparecerá aquí en cuanto responda.</p>}
        </div>

        <div className="grid grid-cols-5 gap-3">
          <div className="space-y-2">
            <p className="comic-title text-xs text-state-blocked">Para ti · {project.forYou.length}</p>
            {project.forYou.map((d) => (
              <button key={d.id} onClick={() => onOpen(d.conversationId)} className="block w-full border-l-4 border-state-blocked bg-card px-3 py-2 text-left text-sm hover:bg-muted">
                {d.pregunta}
              </button>
            ))}
          </div>
          {COLUMNS.map((c) => {
            const tasks = project.tasks.filter((t) => t.estado === c.state);
            return (
              <div key={c.state} className="space-y-2">
                <p className="comic-title text-xs text-muted-foreground">{c.label} · {tasks.length}</p>
                {column(tasks)}
              </div>
            );
          })}
        </div>

        {(project.decided ?? []).length > 0 && (
          <details className="space-y-2">
            <summary className="comic-title cursor-pointer text-xs text-muted-foreground">Decisiones tomadas · {project.decided.length}</summary>
            <p className="text-xs text-muted-foreground">Alfred las recibe al empezar cada turno y mandan sobre lo que digan los documentos.</p>
            <ul className="space-y-1.5">
              {[...project.decided].reverse().map((d) => (
                <li key={d.pregunta} className="border bg-card px-3 py-2 text-sm">
                  <p className="text-muted-foreground">{d.pregunta}</p>
                  <p className="font-semibold">{d.respuesta} <span className="font-mono text-xs font-normal text-muted-foreground">· {d.fecha}</span></p>
                </li>
              ))}
            </ul>
          </details>
        )}

        <div className="space-y-2">
          <p className="comic-title text-xs text-muted-foreground">Conversaciones</p>
          {project.conversations.map((c) => (
            <button key={c.id} onClick={() => onOpen(c.id)} className="flex w-full items-center gap-2 border bg-card px-3 py-2 text-left text-sm hover:border-foreground">
              <MessageSquare className="size-4 shrink-0" /><span className="flex-1 truncate">{c.title}</span>
              {c.running && <span className="size-2 animate-pulse rounded-full bg-[var(--state-working)]" />}
            </button>
          ))}
          <button onClick={onNew} className="flex items-center gap-2 px-3 py-2 text-sm font-semibold hover:bg-muted"><Plus className="size-4" /> Nueva conversación en este proyecto</button>
        </div>

        <div className="border-t pt-4">
          <button
            onClick={async () => {
              const n = project.conversations.length;
              if (!(await askYesNo(`¿Quitar el proyecto «${project.project}» de Excubia? Se archivan sus ${n} conversaciones y se olvida su tablero. Los archivos de la carpeta no se tocan.`))) return;
              void invoke("project_remove", { folder: project.folder }).then(onRemoved, (e) => window.alert(String(e)));
            }}
            className="text-xs text-muted-foreground underline hover:text-destructive">Quitar proyecto de Excubia</button>
        </div>
      </div>
    </section>
  );
}

// Convertir la conversación abierta en proyecto: el objetivo, con tus palabras (de entrada, tu primer mensaje).
export function MakeProject({ conversationId, firstMessage, onDone, onCancel }: { conversationId: string; firstMessage: string; onDone: () => void; onCancel: () => void }) {
  const [goal, setGoal] = useState(firstMessage);
  const go = async () => {
    try {
      await invoke("project_create", { conversationId, goal });
      onDone();
    } catch (e) {
      window.alert(String(e));
    }
  };
  return (
    <div className="mx-6 mt-3 space-y-2 border bg-card p-4">
      <p className="comic-title text-sm">Convertir en proyecto</p>
      <p className="text-sm text-muted-foreground">¿Qué quieres conseguir? Con tus palabras: Alfred lo usará como brújula y propondrá el tablero.</p>
      <textarea value={goal} onChange={(e) => setGoal(e.target.value)} rows={3} className="w-full border bg-background p-3 text-sm" />
      <div className="flex gap-2">
        <Button onClick={() => void go()} disabled={!goal.trim()}>Crear proyecto</Button>
        <Button variant="ghost" onClick={onCancel}>Cancelar</Button>
      </div>
    </div>
  );
}
