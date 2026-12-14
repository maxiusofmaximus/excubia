import { useEffect, useState } from "react";
import { ArrowUp, FolderOpen, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Nav, type Screen } from "@/components/Nav";
import { Thread } from "@/components/Thread";
import { Waiting } from "@/components/Waiting";
import { ApprovalCard } from "@/components/ApprovalCard";
import { DecisionCard, SavedAnswers } from "@/components/DecisionCard";
import { invoke } from "@tauri-apps/api/core";
import { StatusBadge } from "@/components/StatusBadge";
import { EmptyState } from "@/components/EmptyState";
import { AlfredFace } from "@/components/Alfred";
import { Folders, pickFolder } from "@/components/Folders";
import { Mobile } from "@/components/Mobile";
import { ModelSwitch } from "@/components/ModelSwitch";
import { Settings } from "@/components/Settings";
import { FileViewer } from "@/components/FileViewer";
import { ModeLabel } from "@/components/PermissionSwitch";
import { ConnectClaude } from "@/components/ConnectClaude";
import { useAgent } from "@/lib/useAgent";
import { useProjects } from "@/lib/useProjects";
import { useConversations } from "@/lib/useConversations";
import { Home } from "@/components/Home";
import { MakeProject, ProjectBoard } from "@/components/ProjectBoard";
import { DEMO_FOLDER } from "@/lib/demo";

const base = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

export default function App() {
  const { session, conversationId, listVersion, open, startNew, prompt, answer, stop, decide, dismiss, grant, revoke, addNever, removeNever } = useAgent();
  // Se abre en el inicio: lo que te necesita y cómo van los proyectos.
  const [screen, setScreen] = useState<Screen>("home");
  const [bump, setBump] = useState(0);
  const { projects, of: projectOf } = useProjects(listVersion + bump);
  const { list: conversations, needsYou } = useConversations(listVersion + bump);
  /** Carpeta del proyecto que se está mirando (pantalla «project»). */
  const [projectFolder, setProjectFolder] = useState<string | undefined>();
  const [converting, setConverting] = useState(false);
  /** Decisiones que la persona dejó para después (van al final de la cola). */
  const [later, setLater] = useState<string[]>([]);
  const [picked, setFolder] = useState(import.meta.env.DEV && location.search.includes("demo") ? DEMO_FOLDER : "");
  // Una conversación abierta trabaja en su carpeta; una nueva, en la elegida (por defecto, la última usada).
  const folder = conversationId ? session.folder || "" : picked;
  useEffect(() => {
    if (!picked) void invoke<string | null>("last_folder").then((f) => f && setFolder(f)).catch(() => undefined);
  }, [picked]);
  const [text, setText] = useState("");

  /** Archivo abierto en el visor (los que nombran Alfred o sus decisiones). */
  const [viewing, setViewing] = useState<string | undefined>();

  const choose = async () => {
    // La carpeta se elige al empezar; una conversación ya empezada sigue en la suya.
    const f = await pickFolder();
    if (f) {
      setFolder(f);
      startNew();
    }
  };

  const submit = () => {
    if (!text.trim() || !folder) return;
    void prompt(text.trim(), folder);
    setText("");
  };

  const busy = session.status === "working" || session.status === "blocked";
  const lastText = [...session.thread].reverse().find((e) => e.kind === "user")?.text;
  // Reintentar = volver a pedir lo último, en la misma carpeta.
  const retry = () => {
    if (lastText && folder) void prompt(lastText, folder);
  };
  const empty = session.thread.length === 0;
  const project = projectOf(folder);
  const viewed = projectOf(projectFolder);
  const openConversation = (id: string) => {
    void open(id);
    setConverting(false);
    setScreen("chat");
  };
  const firstMessage = session.thread.find((e) => e.kind === "user")?.text ?? "";

  return (
    <div className="flex h-screen bg-background text-foreground">
      <Nav screen={screen} onSelect={setScreen} counts={{ home: needsYou }} version={listVersion} current={conversationId} onOpen={(id) => { void open(id); setConverting(false); }} onNew={() => { startNew(); setConverting(false); }}
        onProject={(f) => { setProjectFolder(f); setScreen("project"); }} projectOf={projectOf} />
      <main className="flex min-w-0 flex-1 flex-col">
        <header className="mx-6 mt-4 flex items-center gap-3">
          <div className="comic-slab flex flex-1 items-center gap-3 px-6 py-2.5" style={{ "--slab-bg": "var(--secondary)" } as React.CSSProperties}>
            <AlfredFace status={session.status} size={44} />
            <div className="min-w-0 flex-1">
              <p className="comic-title text-base leading-tight">Alfred</p>
              {screen === "home" ? (
                <p className="font-mono text-xs text-muted-foreground">{needsYou > 0 ? `Inicio · ${needsYou} ${needsYou === 1 ? "cosa te necesita" : "cosas te necesitan"}` : "Inicio · nada pendiente"}</p>
              ) : screen === "project" && viewed ? (
                <p title={viewed.folder} className="flex items-center gap-1.5 truncate font-mono text-xs text-muted-foreground">
                  <FolderOpen className="size-3.5 shrink-0" /> Proyecto · {base(viewed.folder)}
                </p>
              ) : (
                <button onClick={() => void choose()} title={folder || "Elegir carpeta"}
                  className="flex max-w-full items-center gap-1.5 truncate font-mono text-xs text-muted-foreground hover:text-foreground">
                  <FolderOpen className="size-3.5 shrink-0" />
                  <span className="truncate">{folder ? base(folder) : "Sin carpeta: elige una"}</span>
                </button>
              )}
            </div>
            {screen === "chat" && conversationId && project?.plan && (
              <button disabled={busy} title={busy ? "Espera a que Alfred termine" : "Alfred deja de solo planificar y empieza por la primera tarea"}
                onClick={() => void invoke("project_approve_plan", { folder: project.folder, conversationId }).catch((err) => window.alert(String(err)))}
                className="bg-primary px-3 py-1 text-xs font-semibold text-primary-foreground disabled:opacity-50">Aprobar plan y empezar</button>
            )}
            {screen === "chat" && conversationId && (project ? (
              <button onClick={() => { setProjectFolder(project.folder); setScreen("project"); }} title="Ver el proyecto: objetivo y tablero"
                className="border px-3 py-1 text-xs font-semibold hover:bg-muted">{project.plan ? "Proyecto · en plan" : `Proyecto · ${project.progress}%`}</button>
            ) : (
              <button onClick={() => setConverting(true)} disabled={busy} title="Darle objetivo y tablero a este trabajo"
                className="border px-3 py-1 text-xs font-semibold hover:bg-muted disabled:opacity-50">Convertir en proyecto</button>
            ))}
            {screen === "chat" && <StatusBadge status={session.status} />}
          </div>

        </header>
        {screen === "chat" && converting && conversationId && (
          <MakeProject conversationId={conversationId} firstMessage={firstMessage} onCancel={() => setConverting(false)}
            onDone={() => { setConverting(false); setBump((b) => b + 1); }} />
        )}

        {screen === "home" ? (
          <Home conversations={conversations} projects={projects} onOpen={openConversation} onOpenFile={setViewing}
            onProject={(f) => { setProjectFolder(f); setScreen("project"); }}
            onNew={() => { startNew(); setScreen("chat"); }} onChanged={() => setBump((b) => b + 1)} />
        ) : screen === "project" && viewed ? (
          <ProjectBoard key={viewed.folder} project={viewed} onOpen={openConversation} onChanged={() => setBump((b) => b + 1)}
            onNew={() => { startNew(); setFolder(viewed.folder); setScreen("chat"); }} />
        ) : screen === "chat" ? (
          <>
            <section className="app-backdrop flex-1 overflow-y-auto px-6 py-6">
              <div className="mx-auto max-w-3xl space-y-5">
                {empty ? (
                  <EmptyState folder={folder} grants={session.grants} onPick={() => void choose()} onUseFolder={setFolder} onSuggest={setText} />
                ) : (
                  <Thread entries={session.thread} status={session.status} onOpenFile={setViewing} />
                )}
                {session.downloadPercent !== undefined && (
                  <div className="border bg-card px-4 py-3 text-sm">
                    <p>Preparando el motor de Claude (solo la primera vez)… {session.downloadPercent}%</p>
                    <div className="mt-2 h-2 bg-muted">
                      <div className="h-2 bg-primary transition-all" style={{ width: `${session.downloadPercent}%` }} />
                    </div>
                  </div>
                )}
                {session.status === "working" && session.downloadPercent === undefined && session.thread[session.thread.length - 1]?.kind === "user" && <Waiting />}
                {(() => {
                  // De una en una, como una conversación: la siguiente aparece al responder.
                  const queue = [...session.decisions.filter((d) => !later.includes(d.id)), ...session.decisions.filter((d) => later.includes(d.id))];
                  const d = queue[0];
                  if (!d) return null;
                  return (
                    <DecisionCard key={d.id} decision={d} position={1} total={queue.length} onOpenFile={setViewing}
                      onAnswer={(text) => void decide(d.id, text).catch((err) => window.alert(String(err)))}
                      onLater={() => setLater((l) => [...l.filter((x) => x !== d.id), d.id])}
                      onDismiss={() => void dismiss(d.id).catch((err) => window.alert(String(err)))} />
                  );
                })()}
                <SavedAnswers count={session.ready} left={session.decisions.length} working={session.status === "working" || session.status === "blocked"}
                  onSend={() => void invoke("decisions_send", { conversationId }).catch((err) => window.alert(String(err)))} />
                {session.approvals.map((a) => (
                  <ApprovalCard key={a.id} approval={a} onAnswer={(allow, always) => void answer(a.id, allow, always)} />
                ))}
                {session.problems.map((p, i) => (
                  <div key={i} className="border-l-4 border-state-blocked bg-card px-4 py-3 text-sm">
                    <p className="font-semibold">A Alfred le falta algo: {p.que}</p>
                    <p className="text-muted-foreground">{p.porque}</p>
                  </div>
                ))}
                {session.check && (
                  // Excubia ejecuta las pruebas del proyecto cuando Alfred cambió algo. Si pasan, una línea;
                  // si fallan, la salida a la vista.
                  <details open={!session.check.ok} className={session.check.ok ? "px-1 text-xs text-muted-foreground" : "border-l-4 border-destructive bg-card px-4 py-3"}>
                    <summary className={session.check.ok ? "cursor-pointer" : "cursor-pointer text-sm font-semibold"}>
                      {session.check.ok ? `✓ Las pruebas del proyecto pasan (${session.check.command}) · ver salida` : `Las pruebas del proyecto fallan (${session.check.command})`}
                    </summary>
                    <pre className="mt-1 max-h-40 overflow-auto font-mono text-xs text-muted-foreground">{session.check.output}</pre>
                  </details>
                )}
                {session.engineError && (
                  <div className="comic-slab px-6 py-3 text-primary-foreground" style={{ "--slab-bg": "var(--destructive)" } as React.CSSProperties}>
                    <p className="comic-title text-sm">{session.engineError.titulo}</p>
                    <p className="text-sm">{session.engineError.queHacer}</p>
                  </div>
                )}
                {session.engineError?.kind === "sin_sesion" && <ConnectClaude onConnected={retry} />}
                {session.engineError && lastText && (
                  <Button onClick={retry}>Reintentar</Button>
                )}
                {session.status === "done" && session.lastCostUsd !== undefined && (
                  <p className="font-mono text-xs text-muted-foreground">Coste: {session.lastCostUsd.toFixed(3)} US$</p>
                )}
              </div>
            </section>
            <footer className="bg-background px-6 pt-2 pb-3">
              <div className="mx-auto max-w-3xl">
              <div className="composer flex items-end gap-3 py-2.5 pr-4 pl-7">
                <textarea
                  rows={1}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      submit();
                    }
                  }}
                  placeholder={folder ? "Mensaje a Alfred" : "Primero elige la carpeta en la que puede trabajar"}
                  className="max-h-40 min-h-9 flex-1 py-1.5 text-sm"
                />
                {busy ? (
                  <button onClick={() => void stop()} aria-label="Parar" title="Parar"
                    className="comic-slab grid size-10 shrink-0 place-items-center text-primary-foreground"
                    style={{ "--slab-bg": "var(--destructive)" } as React.CSSProperties}>
                    <Square className="size-4" />
                  </button>
                ) : (
                  <button onClick={submit} disabled={!text.trim() || !folder} aria-label="Enviar" title="Enviar"
                    className="comic-slab grid size-10 shrink-0 place-items-center text-primary-foreground disabled:opacity-60">
                    <ArrowUp className="size-5" />
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2 px-2 pt-2">
                {conversationId ? (
                  <span title={folder} className="flex items-center gap-1 font-mono text-xs text-muted-foreground"><FolderOpen className="size-3.5" />{folder ? base(folder) : ""}</span>
                ) : (
                  <button onClick={() => void choose()} title={folder ? `Alfred trabajará en ${folder}. Pulsa para cambiarla.` : "Elegir carpeta"}
                    className="flex items-center gap-1 border border-dashed px-2 py-0.5 font-mono text-xs hover:bg-muted">
                    <FolderOpen className="size-3.5" />{folder ? `En ${base(folder)}` : "Elige carpeta"}
                  </button>
                )}
                <ModelSwitch models={session.models} />
                <button onClick={() => setScreen("settings")} title="Permisos de Alfred (Ajustes)"
                  className="ml-auto font-mono text-xs text-muted-foreground hover:text-foreground">
                  <ModeLabel />
                </button>
              </div>
              </div>
            </footer>
          </>
        ) : screen === "settings" ? (
          <Settings />
        ) : screen === "phone" ? (
          <Mobile />
        ) : screen === "folders" ? (
          <Folders grants={session.grants} onGrant={(f) => void grant(f)} onRevoke={(f) => void revoke(f)} onAddNever={(f, p) => void addNever(f, p)} onRemoveNever={(f, p) => void removeNever(f, p)} />
        ) : (
          <section className="flex flex-1 items-center justify-center">
            <p className="comic-title text-muted-foreground">Próximamente</p>
          </section>
        )}
      </main>
      {viewing && <FileViewer path={viewing} conversationId={conversationId} onClose={() => setViewing(undefined)} onOpenFile={setViewing} />}
    </div>
  );
}
