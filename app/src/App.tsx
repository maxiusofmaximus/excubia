import { useState } from "react";
import { FolderOpen, Moon, Sun } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Nav, type Screen } from "@/components/Nav";
import { Thread } from "@/components/Thread";
import { ApprovalCard } from "@/components/ApprovalCard";
import { StatusBadge } from "@/components/StatusBadge";
import { useAgent } from "@/lib/useAgent";
import { Folders, pickFolder } from "@/components/Folders";

export default function App() {
  const { session, prompt, answer, stop, grant, revoke } = useAgent();
  const [screen, setScreen] = useState<Screen>("chat");
  const [folder, setFolder] = useState("");
  const [text, setText] = useState("");
  const [palette, setPalette] = useState(document.documentElement.dataset.palette ?? "telon");

  const togglePalette = () => {
    const next = palette === "telon" ? "telon-claro" : "telon";
    document.documentElement.dataset.palette = next;
    document.documentElement.classList.toggle("dark", next === "telon");
    setPalette(next);
  };

  const submit = () => {
    if (!text.trim() || !folder.trim()) return;
    void prompt(text.trim(), folder.trim());
    setText("");
  };

  const busy = session.status === "working" || session.status === "blocked";

  return (
    <div className="app-backdrop flex h-screen text-foreground">
      <Nav screen={screen} onSelect={setScreen} counts={{ approvals: session.approvals.length, alerts: session.problems.length }} />
      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center gap-3 border-b px-6 py-3">
          <input
            value={folder}
            onChange={(e) => setFolder(e.target.value)}
            placeholder="Carpeta concedida, p. ej. D:\Documentos\Projects\mi-repo"
            className="flex-1 bg-transparent font-mono text-sm outline-none placeholder:text-muted-foreground"
          />
          <Button variant="ghost" size="icon" aria-label="Elegir carpeta" onClick={async () => { const f = await pickFolder(); if (f) setFolder(f); }}>
            <FolderOpen />
          </Button>
          <StatusBadge status={session.status} />
          <Button variant="ghost" size="icon" onClick={togglePalette} aria-label="Cambiar paleta">
            {palette === "telon" ? <Sun /> : <Moon />}
          </Button>
        </header>

        {screen === "chat" ? (
          <>
            <section className="flex-1 space-y-4 overflow-y-auto px-6 py-5">
              <Thread entries={session.thread} />
              {session.approvals.map((a) => (
                <ApprovalCard key={a.id} approval={a} onAnswer={(allow, always) => void answer(a.id, allow, always)} />
              ))}
              {session.problems.map((p, i) => (
                <div key={i} className="border-l-4 border-state-blocked bg-card px-4 py-3 text-sm">
                  <p className="font-semibold">Al agente le falta algo: {p.que}</p>
                  <p className="text-muted-foreground">{p.porque}</p>
                </div>
              ))}
              {session.engineError && (
                <div className="comic-slab px-5 py-3 text-primary-foreground" style={{ "--slab-bg": "var(--destructive)" } as React.CSSProperties}>
                  <p className="comic-title text-sm">{session.engineError.titulo}</p>
                  <p className="text-sm">{session.engineError.queHacer}</p>
                </div>
              )}
              {session.check && (
                <div className={session.check.ok ? "border-l-4 border-state-done bg-card px-4 py-3" : "border-l-4 border-destructive bg-card px-4 py-3"}>
                  <p className="text-sm font-semibold">
                    {session.check.ok ? "Comprobación final: las pruebas pasan" : "Comprobación final: las pruebas fallan"}
                  </p>
                  <pre className="mt-1 max-h-40 overflow-auto font-mono text-xs text-muted-foreground">{session.check.command}{"\n"}{session.check.output}</pre>
                </div>
              )}
              {session.status === "done" && session.lastCostUsd !== undefined && (
                <p className="font-mono text-xs text-muted-foreground">Coste: {session.lastCostUsd.toFixed(3)} US$</p>
              )}
            </section>
            <footer className="border-t px-6 py-4">
              <div className="flex gap-3">
                <Textarea
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      submit();
                    }
                  }}
                  placeholder={folder ? "¿Qué hago?" : "Primero escribe la carpeta en la que puedo trabajar"}
                  className="min-h-12 resize-none"
                />
                {busy ? (
                  <Button variant="secondary" onClick={() => void stop()}>Parar</Button>
                ) : (
                  <Button onClick={submit} disabled={!text.trim() || !folder.trim()}>Enviar</Button>
                )}
              </div>
            </footer>
          </>
        ) : screen === "folders" ? (
          <Folders grants={session.grants} onGrant={(f) => void grant(f)} onRevoke={(f) => void revoke(f)} />
        ) : (
          <section className="flex flex-1 items-center justify-center">
            <p className="comic-title text-muted-foreground">Próximamente</p>
          </section>
        )}
      </main>
    </div>
  );
}
