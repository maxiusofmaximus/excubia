import { useState } from "react";
import { Ban, FolderPlus, X } from "lucide-react";
import { open } from "@tauri-apps/plugin-dialog";
import { Button } from "@/components/ui/button";
import type { Grant } from "@/lib/session";

const RULE_LABEL: Record<string, string> = {
  "Bash:push": "subir cambios (git push)",
  "Bash:github": "cambios en GitHub",
  "Bash:desplegar": "desplegar",
  "Bash:remoto": "escribir en servicios remotos",
  "Bash:deshacer": "descartar trabajo de git",
  "Bash:irreversible": "acciones irreversibles",
  "Bash:publicar": "publicar paquetes",
  "Bash:instalar": "instalar programas",
  "Bash:descarga": "ejecutar código descargado",
  "Bash:sistema": "cambios del sistema",
};

export async function pickFolder(): Promise<string | undefined> {
  const picked = await open({ directory: true, multiple: false, title: "Carpeta en la que puede trabajar el agente" });
  return typeof picked === "string" ? picked : undefined;
}

function NeverRules({ grant, onAdd, onRemove }: { grant: Grant; onAdd: (p: string) => void; onRemove: (p: string) => void }) {
  const [text, setText] = useState("");
  const add = () => {
    if (text.trim()) onAdd(text.trim());
    setText("");
  };
  return (
    <div className="mt-2 space-y-1">
      {(grant.never ?? []).map((n) => (
        <div key={n} className="flex items-center gap-2 text-xs">
          <Ban className="size-3 text-[var(--state-blocked)]" />
          <span className="font-mono">Nunca: {n}</span>
          <button className="text-muted-foreground hover:text-foreground" aria-label={`Quitar regla ${n}`} onClick={() => onRemove(n)}>
            <X className="size-3" />
          </button>
        </div>
      ))}
      <div className="flex gap-2">
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && add()}
          placeholder="Nunca tocar… (ruta o patrón, p. ej. C:\Users\yo\Downloads\*.sql.gz)"
          className="min-w-0 flex-1 border bg-background px-2 py-1 font-mono text-xs"
        />
        <Button variant="secondary" size="sm" onClick={add}>Añadir</Button>
      </div>
    </div>
  );
}

export function Folders({ grants, onGrant, onRevoke, onAddNever, onRemoveNever }: { grants: Grant[]; onGrant: (f: string) => void; onRevoke: (f: string) => void; onAddNever: (f: string, p: string) => void; onRemoveNever: (f: string, p: string) => void }) {
  return (
    <section className="flex-1 space-y-4 overflow-y-auto px-6 py-5">
      <div className="flex items-center justify-between">
        <h2 className="comic-title text-lg">Carpetas concedidas</h2>
        <Button onClick={async () => { const f = await pickFolder(); if (f) onGrant(f); }}>
          <FolderPlus /> Conceder carpeta
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">
        Dentro de estas carpetas (y en la carpeta temporal) Alfred lee, edita, compila y prueba sin preguntar, y puede leer en cualquier sitio. Pide permiso para escribir fuera, leer claves o lo que sale de este PC. Las reglas «Nunca» se rechazan sin preguntar, en cualquier modo.
      </p>
      {grants.length === 0 && <p className="text-sm text-muted-foreground">Todavía no hay ninguna.</p>}
      {grants.map((g) => (
        <div key={g.folder} className="flex items-start gap-3 border bg-card px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="truncate font-mono text-sm">{g.folder}</p>
            <p className="text-xs text-muted-foreground">
              {g.rules.length ? `Permitido siempre: ${g.rules.map((r) => RULE_LABEL[r] ?? r).join(", ")}` : "Sin reglas permanentes"}
            </p>
            <NeverRules grant={g} onAdd={(p) => onAddNever(g.folder, p)} onRemove={(p) => onRemoveNever(g.folder, p)} />
          </div>
          <Button variant="ghost" size="icon" aria-label={`Retirar ${g.folder}`} onClick={() => onRevoke(g.folder)}>
            <X />
          </Button>
        </div>
      ))}
    </section>
  );
}
