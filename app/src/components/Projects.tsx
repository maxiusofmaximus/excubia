import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { FolderGit2, MessageSquare, Plus } from "lucide-react";
import { cn } from "@/lib/utils";

export interface ConversationInfo { id: string; title: string; folder: string; project: string; running: boolean; pending: number; last?: string | null; updated: number; general?: boolean }

// Las conversaciones, agrupadas por proyecto (carpeta), como los chats de ChatGPT. Cada ventana abre la
// suya: elegir aquí no cambia lo que ve el móvil. `version` sube cuando la lista pudo cambiar.
export function Conversations({ version, current, onOpen, onNew, onProject, projectOf }: { version: number; current?: string; onOpen: (id: string) => void; onNew: () => void; onProject: (folder: string) => void; projectOf: (folder?: string) => { progress: number } | undefined }) {
  const [list, setList] = useState<ConversationInfo[]>([]);
  useEffect(() => {
    invoke<ConversationInfo[]>("conversations_list").then(setList).catch(() => undefined);
  }, [version, current]);
  const groups = new Map<string, ConversationInfo[]>();
  // Las de «Sin carpeta» van juntas, sea cual sea su carpeta de trabajo.
  for (const c of list) {
    const k = c.general ? "" : c.folder;
    groups.set(k, [...(groups.get(k) ?? []), c]);
  }
  return (
    <div className="mt-4 flex min-h-0 flex-1 flex-col">
      <button onClick={onNew} className="mx-1 mb-2 flex items-center gap-2 px-3 py-2 text-left text-sm font-semibold text-foreground hover:bg-muted">
        <Plus className="size-4" /> Nueva conversación
      </button>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto">
        {[...groups.entries()].map(([folder, convs]) => (
          <div key={folder}>
            {projectOf(folder) ? (
              <button onClick={() => onProject(folder)} title={`Proyecto: objetivo y tablero (${folder})`}
                className="flex w-full items-center gap-1.5 px-3 pb-1 text-left text-xs font-semibold uppercase tracking-wide text-foreground hover:underline">
                <FolderGit2 className="size-3.5" /> <span className="flex-1 truncate">{convs[0].project}</span>
                <span className="font-mono normal-case text-muted-foreground">{projectOf(folder)!.progress}%</span>
              </button>
            ) : (
              <p className="flex items-center gap-1.5 px-3 pb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground" title={folder}>
                <FolderGit2 className="size-3.5" /> <span className="truncate">{convs[0].project}</span>
              </p>
            )}
            {convs.map((c) => (
              <button key={c.id} onClick={() => onOpen(c.id)} title={c.title}
                className={cn("flex w-full items-start gap-2 px-3 py-1.5 text-left text-sm", c.id === current ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground")}>
                <MessageSquare className="mt-0.5 size-3.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{c.title}</span>
                {c.running && <span className="mt-1.5 size-2 shrink-0 animate-pulse rounded-full bg-[var(--state-working)]" title="Alfred está trabajando aquí" />}
                {c.pending > 0 && <span className="rounded-sm bg-state-blocked px-1.5 text-xs font-bold text-background" title={`${c.pending} decisión(es) esperan tu respuesta`}>{c.pending}</span>}
              </button>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
