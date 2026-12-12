import { FolderOpen } from "lucide-react";
import { AlfredFace } from "@/components/Alfred";
import type { Grant } from "@/lib/session";

const SUGGESTIONS = [
  "Revisa este proyecto y dime qué ves",
  "Las pruebas fallan: encuentra el fallo y arréglalo",
  "Escribe un README con cómo instalarlo y ejecutarlo",
];

const base = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

export function EmptyState({ folder, grants, onPick, onUseFolder, onSuggest }: {
  folder: string;
  grants: Grant[];
  onPick: () => void;
  onUseFolder: (f: string) => void;
  onSuggest: (t: string) => void;
}) {
  return (
    <div className="mx-auto flex max-w-xl flex-col items-center gap-6 pt-10 text-center">
      <AlfredFace status="idle" size={132} large />
      <div className="space-y-1">
        <h1 className="comic-title text-2xl">Hola, soy Alfred</h1>
        <p className="text-sm text-muted-foreground">
          {folder ? `Trabajaré en ${base(folder)}. ¿Qué hago?` : "Dime en qué carpeta trabajo y qué necesitas. Dentro de ella lo hago yo; si algo sale fuera, te pregunto."}
        </p>
      </div>
      {!folder && (
        <button onClick={onPick} className="comic-slab comic-title flex items-center gap-2 px-6 py-3 text-primary-foreground">
          <FolderOpen className="size-5" /> Elegir carpeta
        </button>
      )}
      {!folder && grants.length > 0 && (
        <div className="flex flex-wrap justify-center gap-2">
          {grants.slice(0, 4).map((g) => (
            <button key={g.folder} title={g.folder} onClick={() => onUseFolder(g.folder)}
              className="border bg-card px-3 py-1.5 font-mono text-xs hover:border-primary">
              {base(g.folder)}
            </button>
          ))}
        </div>
      )}
      {folder && (
        <div className="flex w-full flex-col gap-2">
          {SUGGESTIONS.map((s) => (
            <button key={s} onClick={() => onSuggest(s)} className="border bg-card px-4 py-2.5 text-left text-sm hover:border-primary">
              {s}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
