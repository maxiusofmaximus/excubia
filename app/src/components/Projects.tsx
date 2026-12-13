import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { FolderGit2 } from "lucide-react";
import { cn } from "@/lib/utils";

export interface ProjectInfo { folder: string; name: string; current: boolean; running: boolean; pending: number; last?: string | null; updated: number }

// La lista de proyectos, como los chats de ChatGPT: cada carpeta concedida con su conversación y lo que
// espera tu decisión. `refresh` cambia cuando algo pudo moverla (fin de turno, decisión, otro proyecto).
export function Projects({ refresh, onOpen }: { refresh: number; onOpen: () => void }) {
  const [list, setList] = useState<ProjectInfo[]>([]);
  useEffect(() => {
    invoke<ProjectInfo[]>("projects_list").then(setList).catch(() => undefined);
  }, [refresh]);
  if (list.length === 0) return null;
  const open = (p: ProjectInfo) => {
    void invoke("project_select", { folder: p.folder }).then(() => {
      onOpen();
      return invoke<ProjectInfo[]>("projects_list").then(setList);
    }).catch(() => undefined);
  };
  return (
    <div className="mt-4 flex min-h-0 flex-1 flex-col">
      <p className="px-3 pb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Proyectos</p>
      <div className="min-h-0 flex-1 space-y-1 overflow-y-auto">
        {list.map((p) => (
          <button key={p.folder} onClick={() => open(p)} title={p.folder}
            className={cn("flex w-full items-start gap-2 px-3 py-2 text-left text-sm", p.current ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground")}>
            <FolderGit2 className="mt-0.5 size-4 shrink-0" />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1">
                <span className="truncate font-medium">{p.name}</span>
                {p.running && <span className="size-2 shrink-0 animate-pulse rounded-full bg-[var(--state-working)]" title="Alfred está trabajando aquí" />}
              </span>
              {p.last && <span className="line-clamp-1 text-xs opacity-70">{p.last}</span>}
            </span>
            {p.pending > 0 && (
              <span className="rounded-sm bg-state-blocked px-1.5 text-xs font-bold text-background" title={`${p.pending} decisión(es) esperan tu respuesta`}>{p.pending}</span>
            )}
          </button>
        ))}
      </div>
    </div>
  );
}
