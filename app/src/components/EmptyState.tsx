import { FolderOpen } from "lucide-react";
import { AlfredFace } from "@/components/Alfred";
import { Engines } from "@/components/Engines";
import type { Grant } from "@/lib/session";

const GENERAL_SUGGESTIONS = [
  "Revisa mi correo y dime si hay algo importante o sospechoso",
  "Recuérdame mañana a las 9 enviar la bitácora",
  "Hazme un documento Word con…",
];

const SUGGESTIONS = [
  "Revisa este proyecto y dime qué ves",
  "Las pruebas fallan: encuentra el fallo y arréglalo",
  "Escribe un README con cómo instalarlo y ejecutarlo",
];

const base = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

export function EmptyState({ folder, general, noEngine, onEngineReady, grants, onPick, onUseFolder, onSuggest }: {
  /** Ningún motor tiene la cuenta conectada: primero eso. */
  noEngine?: boolean;
  onEngineReady?: () => void;
  folder: string;
  /** Conversación sin carpeta: lo normal al empezar una nueva. */
  general: boolean;
  grants: Grant[];
  onPick: () => void;
  onUseFolder: (f: string) => void;
  onSuggest: (t: string) => void;
}) {
  if (noEngine) {
    return (
      <div className="mx-auto flex max-w-3xl flex-col items-center gap-6 pt-10 text-center [@media(max-height:820px)]:gap-4 [@media(max-height:820px)]:pt-0 [@media(max-height:640px)]:gap-2">
        <div className="[@media(max-height:820px)]:[zoom:0.65] [@media(max-height:640px)]:hidden"><AlfredFace status="idle" size={132} large /></div>
        <div className="space-y-1">
          <h1 className="comic-title text-2xl">Hola, soy Alfred</h1>
          <p className="text-sm text-muted-foreground">
            Antes de empezar, conecta el motor con el que trabajo: tu cuenta de Claude o de ChatGPT, tu cuenta de Google
            (Antigravity), o Opencode con la clave de un proveedor. Basta con uno.
          </p>
        </div>
        <div className="w-full text-left">
          <Engines onReady={onEngineReady} />
        </div>
      </div>
    );
  }
  if (general) {
    return (
      <div className="mx-auto flex max-w-xl flex-col items-center gap-6 pt-10 text-center [@media(max-height:820px)]:gap-4 [@media(max-height:820px)]:pt-0 [@media(max-height:640px)]:gap-2">
        <div className="[@media(max-height:820px)]:[zoom:0.65] [@media(max-height:640px)]:hidden"><AlfredFace status="idle" size={132} large /></div>
        <div className="space-y-1">
          <h1 className="comic-title text-2xl">Hola, soy Alfred</h1>
          <p className="text-sm text-muted-foreground">
            Conversación sin carpeta: para hablar, tu correo, documentos o recordatorios. Si es sobre un proyecto, elige su carpeta.
          </p>
        </div>
        <div className="flex w-full flex-col gap-2">
          {GENERAL_SUGGESTIONS.map((s) => (
            <button key={s} onClick={() => onSuggest(s.replace(/…$/, ""))} className="border bg-card px-4 py-2.5 text-left text-sm [@media(max-height:640px)]:py-1.5 hover:border-primary">
              {s}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <button onClick={onPick} className="flex items-center gap-1.5 border border-dashed px-3 py-1.5 text-xs hover:border-primary">
            <FolderOpen className="size-4" /> Trabajar en una carpeta
          </button>
          {grants.slice(0, 4).map((g) => (
            <button key={g.folder} title={g.folder} onClick={() => onUseFolder(g.folder)}
              className="border bg-card px-3 py-1.5 font-mono text-xs hover:border-primary">
              {base(g.folder)}
            </button>
          ))}
        </div>
      </div>
    );
  }
  return (
    <div className="mx-auto flex max-w-xl flex-col items-center gap-6 pt-10 text-center [@media(max-height:820px)]:gap-4 [@media(max-height:820px)]:pt-0 [@media(max-height:640px)]:gap-2">
      <div className="[@media(max-height:820px)]:[zoom:0.65] [@media(max-height:640px)]:hidden"><AlfredFace status="idle" size={132} large /></div>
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
            <button key={s} onClick={() => onSuggest(s)} className="border bg-card px-4 py-2.5 text-left text-sm [@media(max-height:640px)]:py-1.5 hover:border-primary">
              {s}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
