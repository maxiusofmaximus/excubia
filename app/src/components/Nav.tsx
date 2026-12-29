import { Bell, FolderLock, House, MessageSquare, Plug, Settings as SettingsIcon, ShieldCheck, Smartphone } from "lucide-react";
import { cn } from "@/lib/utils";
import { Conversations } from "@/components/Projects";

export type Screen = "home" | "chat" | "project" | "folders" | "phone" | "integrations" | "security" | "settings";

const ITEMS: Array<{ id: Screen; label: string; icon: typeof Bell }> = [
  { id: "home", label: "Inicio", icon: House },
  { id: "chat", label: "Conversación", icon: MessageSquare },
  { id: "folders", label: "Carpetas", icon: FolderLock },
  { id: "phone", label: "Móvil", icon: Smartphone },
  { id: "integrations", label: "Integraciones", icon: Plug },
  { id: "security", label: "Seguridad", icon: ShieldCheck },
  { id: "settings", label: "Ajustes", icon: SettingsIcon },
];

export function Nav({ screen, onSelect, counts, version, current, onOpen, onNew, onProject, projectOf }: { screen: Screen; onSelect: (s: Screen) => void; counts: Partial<Record<Screen, number>>; version: number; current?: string; onOpen: (id: string) => void; onNew: () => void; onProject: (folder: string) => void; projectOf: (folder?: string) => { progress: number } | undefined }) {
  return (
    <nav className="comic-halftone flex w-56 shrink-0 flex-col gap-2 bg-card p-4">
      <div className="comic-slab mb-6 w-max px-5 py-2 text-on-pale" style={{ "--slab-bg": "var(--pale)" } as React.CSSProperties}>
        <span className="comic-title text-xl">Excubia</span>
      </div>
      {ITEMS.map(({ id, label, icon: Icon }) => {
        const active = id === screen;
        return (
          <button
            key={id}
            onClick={() => onSelect(id)}
            className={cn(
              "relative flex items-center gap-3 px-3 py-2 text-left text-sm font-medium transition-colors",
              active ? "comic-slab text-primary-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Icon className="size-4" />
            <span className="flex-1">{label}</span>
            {counts[id] ? <span className="rounded-sm bg-state-blocked px-1.5 text-xs font-bold text-background">{counts[id]}</span> : null}
          </button>
        );
      })}
      <Conversations version={version} current={current} onOpen={(id) => { onOpen(id); onSelect("chat"); }} onNew={() => { onNew(); onSelect("chat"); }} onProject={onProject} projectOf={projectOf} />
    </nav>
  );
}
