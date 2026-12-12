import { FolderPlus, X } from "lucide-react";
import { open } from "@tauri-apps/plugin-dialog";
import { Button } from "@/components/ui/button";
import type { Grant } from "@/lib/session";

const RULE_LABEL: Record<string, string> = {
  "Bash:push": "subir cambios (git push)",
  "Bash:force": "operaciones forzadas",
  "Bash:borrado": "borrados en masa",
  "Bash:publicar": "publicar paquetes",
  "Bash:instalar": "instalar programas",
  "Bash:descarga": "ejecutar código descargado",
  "Bash:sistema": "cambios del sistema",
};

export async function pickFolder(): Promise<string | undefined> {
  const picked = await open({ directory: true, multiple: false, title: "Carpeta en la que puede trabajar el agente" });
  return typeof picked === "string" ? picked : undefined;
}

export function Folders({ grants, onGrant, onRevoke }: { grants: Grant[]; onGrant: (f: string) => void; onRevoke: (f: string) => void }) {
  return (
    <section className="flex-1 space-y-4 overflow-y-auto px-6 py-5">
      <div className="flex items-center justify-between">
        <h2 className="comic-title text-lg">Carpetas concedidas</h2>
        <Button onClick={async () => { const f = await pickFolder(); if (f) onGrant(f); }}>
          <FolderPlus /> Conceder carpeta
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">
        Dentro de estas carpetas el agente lee, edita, compila y prueba sin preguntar. Lo que sale fuera o no tiene vuelta atrás sigue pidiendo permiso, salvo lo que hayas permitido siempre.
      </p>
      {grants.length === 0 && <p className="text-sm text-muted-foreground">Todavía no hay ninguna.</p>}
      {grants.map((g) => (
        <div key={g.folder} className="flex items-start gap-3 border bg-card px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="truncate font-mono text-sm">{g.folder}</p>
            <p className="text-xs text-muted-foreground">
              {g.rules.length ? `Permitido siempre: ${g.rules.map((r) => RULE_LABEL[r] ?? r).join(", ")}` : "Sin reglas permanentes"}
            </p>
          </div>
          <Button variant="ghost" size="icon" aria-label={`Retirar ${g.folder}`} onClick={() => onRevoke(g.folder)}>
            <X />
          </Button>
        </div>
      ))}
    </section>
  );
}
