import { useCallback, useEffect, useRef, useState } from "react";
import { Archive, ArrowDown, ArrowUp, FolderOpen, Loader2, MessageCircle, AudioLines, Mic, Paperclip, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Nav, type Screen } from "@/components/Nav";
import { Thread } from "@/components/Thread";
import { QuotaWaiting, Waiting } from "@/components/Waiting";
import { ApprovalBubble } from "@/components/ApprovalCard";
import { CostLine } from "@/components/CostLine";
import { ContextMeter } from "@/components/ContextMeter";
import { NetworkWarning } from "@/components/NetworkWarning";
import { askYesNo } from "@/lib/confirm";
import { DecisionCard, SavedAnswers } from "@/components/DecisionCard";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { StatusBadge } from "@/components/StatusBadge";
import { EmptyState } from "@/components/EmptyState";
import { AlfredFace } from "@/components/Alfred";
import { Folders, pickFolder } from "@/components/Folders";
import { Mobile } from "@/components/Mobile";
import { Integrations, loadIntegrations } from "@/components/Integrations";
import { ModelSwitch } from "@/components/ModelSwitch";
import { loadSecurity, type Report, Security, unseen } from "@/components/Security";
import { Settings } from "@/components/Settings";
import { FileViewer } from "@/components/FileViewer";
import { ModeLabel } from "@/components/PermissionSwitch";
import { Engines } from "@/components/Engines";
import { useAgent } from "@/lib/useAgent";
import { useProjects } from "@/lib/useProjects";
import { useConversations } from "@/lib/useConversations";
import { Home } from "@/components/Home";
import { MakeProject, ProjectBoard } from "@/components/ProjectBoard";
import { DEMO_FOLDER } from "@/lib/demo";
import { checkMissingText, retryText, needsReview, reviewWarning } from "@/lib/session";
import { useAttachments, withAttachments } from "@/lib/attachments";
import { TalkBar } from "@/components/TalkBar";
import { useAloud } from "@/lib/aloud";
import { useTalk } from "@/lib/talk";
import { useDictation } from "@/lib/voice";
import { AttachmentChips } from "@/components/Attachments";

const base = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

/** «hace 5 min», «hace 2 h», «ayer»… a partir de segundos Unix. */
function ago(secs: number): string {
  const d = Math.max(0, Date.now() / 1000 - secs);
  if (d < 60) return "hace un momento";
  if (d < 3600) return `hace ${Math.floor(d / 60)} min`;
  if (d < 86400) return `hace ${Math.floor(d / 3600)} h`;
  return d < 172800 ? "ayer" : `hace ${Math.floor(d / 86400)} días`;
}

export default function App() {
  const { session, conversationId, listVersion, open, startNew, prompt, answer, stop, decide, dismiss, clearQueue, undo, grant, revoke, addNever, removeNever, removeRule } = useAgent();
  // Se abre en el inicio: lo que te necesita y cómo van los proyectos.
  // En las demos de desarrollo (?demo=…) se abre directo la conversación.
  const [screen, setScreen] = useState<Screen>(import.meta.env.DEV && new URLSearchParams(location.search).has("demo") ? "chat" : "home");
  const [bump, setBump] = useState(0);
  const { projects, of: projectOf } = useProjects(listVersion + bump);
  const { list: conversations, needsYou } = useConversations(listVersion + bump);
  /** Carpeta del proyecto que se está mirando (pantalla «project»). */
  const [projectFolder, setProjectFolder] = useState<string | undefined>();
  const [converting, setConverting] = useState(false);
  /** Decisiones que la persona dejó para después (van al final de la cola). */
  const [later, setLater] = useState<string[]>([]);
  /** Mientras Alfred trabaja, las decisiones pendientes se pliegan en una barra; con esto se despliegan. */
  const [showDecisions, setShowDecisions] = useState(false);
  /** Conversación nueva sin carpeta: para hablar, el correo, documentos… Es lo que empieza «Nueva conversación»;
   *  trabaja en una carpeta solo si la eliges o si la abres desde un proyecto (nunca la última usada sin decírtelo). */
  const [general, setGeneral] = useState(true);
  const [picked, setFolder] = useState(import.meta.env.DEV && location.search.includes("demo") ? DEMO_FOLDER : "");
  // Una conversación abierta trabaja en su carpeta; una nueva, en la elegida (por defecto, la última usada).
  const folder = conversationId ? session.folder || "" : picked;
  useEffect(() => {
    if (!picked) void invoke<string | null>("last_folder").then((f) => f && setFolder(f)).catch(() => undefined);
  }, [picked]);
  const [text, setText] = useState("");
  const att = useAttachments();
  // Lo dictado va detrás de lo que ya estaba escrito; en vivo se reescribe hasta terminar.
  const written = useRef<string | undefined>(undefined);
  const dictated = (said: string) =>
    setText((t) => {
      const before = (written.current ??= t);
      return before.trim() ? `${before.trimEnd()} ${said}` : said;
    });
  const dictation = useDictation(dictated, dictated);
  const dict = dictation.state;
  useEffect(() => {
    if (dict.kind === "idle" || dict.kind === "error") written.current = undefined;
  }, [dict.kind]);
  // «Hoy» y las fechas del registro, en tu hora local.
  // La lista de integraciones se pide ya, para que su pantalla salga llena a la primera.
  useEffect(() => void loadIntegrations().catch(() => undefined), []);
  const [security, setSecurity] = useState<Report>();
  useEffect(() => {
    const load = () => void loadSecurity().then(setSecurity).catch(() => undefined);
    load();
    const off = listen("security", load);
    return () => void off.then((f) => f());
  }, []);
  useEffect(() => void invoke("set_utc_offset", { secs: -new Date().getTimezoneOffset() * 60 }).catch(() => undefined), []);

  /** Archivo abierto en el visor (los que nombran Alfred o sus decisiones). */
  const [viewing, setViewing] = useState<{ path: string; conversationId?: string } | undefined>();
  // Una ruta relativa se busca en la conversación que la nombra, que en Inicio no es la que está abierta.
  const openFile = (path: string, from = conversationId) => setViewing({ path, conversationId: from });

  const choose = async () => {
    // La carpeta se elige al empezar; una conversación ya empezada sigue en la suya.
    const f = await pickFolder();
    if (f) {
      // Elegirla en el selector de Windows ya es el permiso para esa carpeta: no se pregunta otra vez. Si fallara, sale la tarjeta.
      void grant(f);
      setFolder(f);
      setGeneral(false);
      startNew();
    }
  };

  /** Una conversación sin carpeta sigue en la que elija la persona (elegirla ya es el permiso, como al empezar). */
  const continueInFolder = async (then?: string) => {
    const f = await pickFolder();
    if (!f || !conversationId) return;
    try {
      await invoke("conversation_continue_in", { conversationId, folder: f });
      void grant(f);
      setBump((b) => b + 1);
      if (then) void prompt(then, f);
    } catch (err) {
      window.alert(String(err));
    }
  };

  /** Manda un mensaje. false si no se pudo: falta carpeta o motor, o la persona prefirió no hacerlo. */
  const sendText = async (message: string): Promise<boolean> => {
    if (needsEngine || (!folder && !(general && !conversationId))) return false;
    // Dos conversaciones cambiando la misma carpeta a la vez pueden pisarse los archivos. Sin carpeta no hay qué pisar.
    const same = (a: string, b: string) => a.replace(/[\\/]+$/, "").toLowerCase() === b.replace(/[\\/]+$/, "").toLowerCase();
    const other = isGeneral ? undefined : conversations.find((c) => c.running && c.id !== conversationId && same(c.folder, folder));
    // En un repositorio git no hace falta avisar: la segunda conversación trabaja en su propia copia.
    const git = other ? await invoke<boolean>("folder_is_git", { folder }).catch(() => false) : false;
    if (other && !git && !(await askYesNo(`Alfred ya está trabajando en esta carpeta en «${other.title}». Si las dos conversaciones cambian los mismos archivos, una puede pisar el trabajo de la otra.\n\n¿Enviar igualmente?`))) return false;
    void prompt(message, general && !conversationId ? "" : folder);
    return true;
  };
  const submit = async () => {
    if (!text.trim() && att.items.length === 0) return;
    if (!(await sendText(withAttachments(text.trim() || "Te adjunto esto.", att.items.map((a) => a.path))))) return;
    setText("");
    att.clear();
  };

  const busy = session.status === "working" || session.status === "blocked";
  const talk = useTalk({ thread: session.thread, approvals: session.approvals.length, busy, failed: session.status === "failed", send: sendText });
  const aloud = useAloud(talk.on);
  // Al salir de la conversación se cuelga: el micrófono no se queda abierto donde no lo ves.
  const talkingIn = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (talk.on && (screen !== "chat" || (talkingIn.current && talkingIn.current !== conversationId))) talk.end();
    talkingIn.current = conversationId;
  }, [screen, conversationId, talk.on, talk.end]);
  const lastText = retryText(session.thread);
  // Reintentar = volver a pedir lo que quedó sin respuesta, en la misma carpeta.
  const retry = () => {
    if (lastText && folder) void prompt(lastText, folder);
  };
  const empty = session.thread.length === 0;
  // ¿Hay algún motor con la cuenta conectada? Sin ninguno, la conversación nueva pide conectar uno antes de escribir
  // (si no, el primer mensaje fallaba con el aviso del motor en inglés).
  const [engineReady, setEngineReady] = useState<boolean | undefined>(undefined);
  const needsEngine = empty && engineReady === false;
  const checkEngines = useCallback(() => {
    void invoke<Array<{ connected: boolean }>>("engines_status").then((l) => setEngineReady(l.some((e) => e.connected)), () => setEngineReady(undefined));
  }, []);
  useEffect(() => {
    if (screen === "chat" && empty) checkEngines();
  }, [screen, empty, checkEngines]);
  const project = projectOf(folder);
  const viewed = projectOf(projectFolder);
  const openConversation = (id: string) => {
    void open(id);
    setConverting(false);
    setScreen("chat");
  };
  const firstMessage = session.thread.find((e) => e.kind === "user")?.text ?? "";
  const current = conversations.find((c) => c.id === conversationId);
  /** La conversación abierta es «Sin carpeta», o la nueva se empezará así. */
  const isGeneral = conversationId ? current?.general === true : general;

  // El hilo baja solo mientras estás al final; si subes a leer, no te mueve y aparece «Ir al final».
  const scroller = useRef<HTMLElement>(null);
  const [atBottom, setAtBottom] = useState(true);
  const toBottom = () => scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" });
  const lastEntry = session.thread[session.thread.length - 1];
  useEffect(() => {
    if (atBottom && !empty) scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastEntry, session.thread.length, session.decisions.length, session.ready, session.status, session.check]);
  useEffect(() => {
    setShowDecisions(false);
    setAtBottom(true);
    // La bienvenida se lee desde arriba; una conversación, desde lo último.
    requestAnimationFrame(() => scroller.current?.scrollTo({ top: empty ? 0 : scroller.current.scrollHeight }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId, screen]);

  return (
    <div className="flex h-screen bg-background text-foreground">
      <Nav screen={screen} onSelect={setScreen} counts={{ home: needsYou, security: unseen(security) }} version={listVersion} current={conversationId} onOpen={(id) => { void open(id); setConverting(false); }} onNew={() => { startNew(); setGeneral(true); setConverting(false); }}
        onProject={(f) => { setProjectFolder(f); setScreen("project"); }} projectOf={projectOf} />
      <main className="flex min-w-0 flex-1 flex-col">
        <NetworkWarning />
        {aloud.error && (
          <p role="alert" className="mx-6 mt-3 text-xs text-destructive">
            {aloud.error} <button onClick={aloud.clear} className="underline">Cerrar</button>
          </p>
        )}
        <header className="mx-6 mt-4 flex min-w-0 items-center gap-3">
          <div className="comic-slab flex min-w-0 flex-1 items-center gap-3 px-6 py-2.5" style={{ "--slab-bg": "var(--secondary)" } as React.CSSProperties}>
            <AlfredFace status={session.status} size={44} />
            <div className="min-w-0 flex-1">
              <p className="comic-title truncate text-base leading-tight" title={screen === "chat" ? current?.title : undefined}>{screen === "chat" && current ? current.title : "Alfred"}</p>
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
                  <span className="truncate">{isGeneral ? "Sin carpeta" : folder ? base(folder) : "Sin carpeta: elige una"}</span>
                  {screen === "chat" && current && !busy && <span className="shrink-0">· {session.status === "done" ? "terminó" : "última vez"} {ago(current.updated)}</span>}
                </button>
              )}
            </div>
            {screen === "chat" && conversationId && project?.plan && (
              <button disabled={busy} title={busy ? "Espera a que Alfred termine" : "Alfred deja de solo planificar y empieza por la primera tarea"}
                onClick={() => void invoke("project_approve_plan", { folder: project.folder, conversationId }).catch((err) => window.alert(String(err)))}
                className="shrink-0 bg-primary px-3 py-1 text-xs font-semibold text-primary-foreground disabled:opacity-50">Aprobar plan y empezar</button>
            )}
            {screen === "chat" && conversationId && !isGeneral && (project ? (
              <button onClick={() => { setProjectFolder(project.folder); setScreen("project"); }} title="Ver el proyecto: objetivo y tablero"
                className="shrink-0 border px-3 py-1 text-xs font-semibold hover:bg-muted">{project.plan ? "Proyecto · en plan" : `Proyecto · ${project.progress}%`}</button>
            ) : (
              <button onClick={() => setConverting(true)} disabled={busy} title="Darle objetivo y tablero a este trabajo"
                className="shrink-0 border px-3 py-1 text-xs font-semibold hover:bg-muted disabled:opacity-50">Convertir en proyecto</button>
            ))}
            {screen === "chat" && <StatusBadge status={session.status === "done" && needsReview(session) ? "blocked" : session.status} judging={session.judging !== undefined} />}
            {screen === "chat" && conversationId && !busy && !isGeneral && !project && (
              <button title="Pasar a «Sin carpeta»: para hablar; Alfred ya no cambiará archivos aquí" aria-label="Pasar a Sin carpeta"
                onClick={async () => {
                  if (!(await askYesNo("¿Pasar esta conversación a «Sin carpeta»? Queda para hablar: Alfred podrá leer y buscar, pero ya no cambiará archivos en ella."))) return;
                  void invoke("conversation_general", { conversationId }).then(() => setBump((b) => b + 1), (err) => window.alert(String(err)));
                }}
                className="shrink-0 p-1 text-muted-foreground hover:text-foreground"><MessageCircle className="size-4" /></button>
            )}
            {screen === "chat" && conversationId && !busy && (
              <button title="Archivar conversación (sale de la lista; no se borra)" aria-label="Archivar conversación"
                onClick={async () => {
                  if (!(await askYesNo("¿Archivar esta conversación? Sale de la lista y de «Te necesita». No se borra nada."))) return;
                  void invoke("conversation_archive", { conversationId }).then(() => { startNew(); setScreen("home"); setBump((b) => b + 1); }, (err) => window.alert(String(err)));
                }}
                className="shrink-0 p-1 text-muted-foreground hover:text-foreground"><Archive className="size-4" /></button>
            )}
          </div>

        </header>
        {screen === "chat" && converting && conversationId && (
          <MakeProject conversationId={conversationId} firstMessage={firstMessage} onCancel={() => setConverting(false)}
            onDone={() => { setConverting(false); setBump((b) => b + 1); }} />
        )}

        {screen === "home" ? (
          <Home conversations={conversations} projects={projects} onOpen={openConversation} onOpenFile={openFile}
            onProject={(f) => { setProjectFolder(f); setScreen("project"); }}
            onNew={() => { startNew(); setGeneral(true); setScreen("chat"); }} onChanged={() => setBump((b) => b + 1)} />
        ) : screen === "project" && viewed ? (
          <ProjectBoard key={viewed.folder} project={viewed} onOpen={openConversation} onChanged={() => setBump((b) => b + 1)}
            onRemoved={() => { startNew(); setScreen("home"); setBump((b) => b + 1); }}
            onNew={() => { startNew(); setGeneral(false); setFolder(viewed.folder); setScreen("chat"); }} />
        ) : screen === "chat" ? (
          <>
            <section ref={scroller} onScroll={(e) => { const el = e.currentTarget; setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 120); }}
              className={`app-backdrop flex-1 overflow-y-auto px-6 pt-6 ${empty ? "pb-4" : "pb-10"}`}>
              <div className="mx-auto max-w-3xl space-y-5">
                {empty ? (
                  <EmptyState folder={folder} general={general && !conversationId} noEngine={engineReady === false} onEngineReady={checkEngines} grants={session.grants} onPick={() => void choose()}
                    onUseFolder={(f) => { setFolder(f); setGeneral(false); }} onSuggest={setText} />
                ) : (
                  <Thread entries={session.thread} status={session.status} onOpenFile={(p) => openFile(p)} judging={session.judging} onUndo={undo}
                    onFix={busy ? undefined : (t) => { if (folder) void prompt(t, folder); }} />
                )}
                {session.needsFolder && isGeneral && !busy && (
                  <div className="space-y-2 border-2 border-foreground bg-card px-4 py-3 text-sm">
                    <p>Para cambiar este archivo, Alfred necesita que elijas su carpeta:</p>
                    <p className="break-all font-mono text-xs text-muted-foreground">{session.needsFolder}</p>
                    <button onClick={() => void continueInFolder("Ya elegí la carpeta. Sigue con lo que quedó pendiente.")}
                      className="flex items-center gap-1.5 border-2 border-foreground bg-primary px-3 py-1 font-semibold text-primary-foreground">
                      <FolderOpen className="size-4" />Elegir carpeta y seguir
                    </button>
                  </div>
                )}
                {session.downloadPercent !== undefined && (
                  <div className="border bg-card px-4 py-3 text-sm">
                    <p>Preparando el motor de Claude (solo la primera vez)… {session.downloadPercent}%</p>
                    <div className="mt-2 h-2 bg-muted">
                      <div className="h-2 bg-primary transition-all" style={{ width: `${session.downloadPercent}%` }} />
                    </div>
                  </div>
                )}
                {session.waiting ? <QuotaWaiting wait={session.waiting} onAccounts={() => setScreen("settings")} /> : session.status === "working" && session.downloadPercent === undefined && session.thread[session.thread.length - 1]?.kind === "user" && <Waiting started={session.started === true} />}
                {(() => {
                  // De una en una, como una conversación: la siguiente aparece al responder.
                  const queue = [...session.decisions.filter((d) => !later.includes(d.id)), ...session.decisions.filter((d) => later.includes(d.id))];
                  const d = queue[0];
                  if (!d) return null;
                  if (busy && !showDecisions)
                    return (
                      <button onClick={() => setShowDecisions(true)} className="flex w-full items-center gap-3 border-l-4 border-state-blocked bg-card px-4 py-2.5 text-left text-sm hover:bg-muted">
                        <span className="flex-1"><span className="font-semibold">{queue.length === 1 ? "1 decisión te espera" : `${queue.length} decisiones te esperan`}</span> <span className="text-muted-foreground">· puedes contestarlas mientras Alfred trabaja</span></span>
                        <span className="text-xs font-semibold">Ver</span>
                      </button>
                    );
                  return (
                    <DecisionCard key={d.id} decision={d} warning={reviewWarning(session)} position={1} total={queue.length} onOpenFile={(p) => openFile(p)}
                      onAnswer={(text) => void decide(d.id, text).catch((err) => window.alert(String(err)))}
                      onLater={() => setLater((l) => [...l.filter((x) => x !== d.id), d.id])}
                      onDismiss={() => void dismiss(d.id).catch((err) => window.alert(String(err)))} />
                  );
                })()}
                <SavedAnswers count={session.ready} left={session.decisions.length} working={session.status === "working" || session.status === "blocked"}
                  onSend={() => void invoke("decisions_send", { conversationId }).catch((err) => window.alert(String(err)))} />
                {session.problems.map((p, i) => (
                  <div key={i} className={`border-l-4 bg-card px-4 py-3 text-sm ${p.stall ? "border-border" : "border-state-blocked"}`}>
                    <p className="font-semibold">{p.stall ? p.que : `A Alfred le falta algo: ${p.que}`}</p>
                    <p className="text-muted-foreground">{p.porque}</p>
                  </div>
                ))}
                {session.check?.missing ? (
                  <p className="px-1 text-xs text-muted-foreground">{checkMissingText(session.check)}</p>
                ) : session.check && (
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
                {/* Sin sesión o sin instalar: la tarjeta del motor elegido, para arreglarlo aquí mismo (no solo Claude). */}
                {(session.engineError?.kind === "sin_sesion" || /no está instalado/.test(session.engineError?.titulo ?? "")) && <Engines onReady={retry} />}
                {session.engineError && lastText && (
                  <Button onClick={retry}>Reintentar</Button>
                )}
                {session.copy && (
                  // Trabaja en una copia separada: la carpeta de la persona no cambia hasta que trae los cambios.
                  <div className="border-l-4 border-[var(--accent-text)] bg-card px-4 py-3 text-sm">
                    <p>
                      Alfred trabaja en <span className="font-semibold">una copia separada</span> (rama <span className="font-mono text-xs">{session.copy.branch}</span>) porque otra conversación estaba cambiando la misma carpeta. Tu carpeta no cambia hasta que traigas los cambios.
                    </p>
                    <button disabled={busy} title={busy ? "Espera a que Alfred termine" : "Junta la rama con la rama actual de tu carpeta. No hace push."}
                      onClick={() => void invoke<boolean>("conversation_bring_copy", { conversationId })
                        .then((merged) => { if (!merged) window.alert("Los cambios chocan con los de tu carpeta. No se tocó nada: Alfred los resuelve en su copia y luego vuelves a intentarlo."); })
                        .catch((err) => window.alert(String(err)))}
                      className="mt-2 border-2 border-foreground px-3 py-1 text-xs font-semibold hover:bg-muted disabled:opacity-50">
                      Traer los cambios a tu carpeta
                    </button>
                  </div>
                )}
                {session.copyBrought && <p className="px-1 text-xs text-muted-foreground">✓ Cambios traídos a tu carpeta; la copia se quitó.</p>}
                {session.queued.length > 0 && (
                  // Lo escrito mientras Alfred trabaja: le llega todo junto cuando termine el turno.
                  <div className="ml-auto flex w-fit max-w-[80%] flex-col items-end gap-1">
                    {session.queued.map((q, i) => (
                      <div key={i} className="border-2 border-dashed border-foreground/40 bg-card px-4 py-2 text-sm text-muted-foreground whitespace-pre-wrap">{q}</div>
                    ))}
                    <p className="text-xs text-muted-foreground">
                      {busy ? "En cola: le llega cuando Alfred termine" : "En cola: le llega cuando contestes lo que falta"} ·{" "}
                      <button onClick={() => void clearQueue().catch((err) => window.alert(String(err)))} className="font-semibold underline">Retirar</button>
                    </p>
                  </div>
                )}
                {!busy && (
                  <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1">
                    <CostLine conversationId={conversationId} version={listVersion} />
                    <ContextMeter pct={session.contextPct} />
                  </div>
                )}
              </div>
            </section>
            <footer className="bg-background px-6 pt-2 pb-3">
              <div className="relative mx-auto max-w-3xl">
                <ApprovalBubble approvals={session.approvals} onAnswer={(id, allow, always, edit) => void answer(id, allow, always, edit)} />
                {!atBottom && session.approvals.length === 0 && (
                  <button onClick={toBottom} className="absolute right-0 bottom-full mb-2 flex items-center gap-1 border-2 border-foreground bg-card px-3 py-1 text-xs font-semibold shadow-[var(--comic-shadow)] hover:bg-muted">
                    <ArrowDown className="size-3.5" /> Ir al final
                  </button>
                )}
              <TalkBar talk={talk} onMicSettings={dictation.openSettings} />
              {dict.kind !== "idle" && (
                <p role="status" className={`mb-2 flex items-center gap-2 text-sm ${dict.kind === "error" ? "text-destructive" : "text-muted-foreground"}`}>
                  {dict.kind === "installing" && <>Descargando el dictado (solo la primera vez)… {dict.percent}%</>}
                  {dict.kind === "recording" && <><span className="size-2 animate-pulse rounded-full bg-destructive motion-reduce:animate-none" />Escuchando… {Math.floor(dict.seconds / 60)}:{String(dict.seconds % 60).padStart(2, "0")} · pulsa el micrófono para terminar</>}
                  {dict.kind === "transcribing" && <><Loader2 className="size-4 animate-spin motion-reduce:animate-none" />Pasando tu voz a texto…</>}
                  {dict.kind === "error" && <>{dict.message} {dict.privacy && <button onClick={dictation.openSettings} className="underline">Abrir ajustes del micrófono</button>} <button onClick={dictation.dismiss} className="underline">Cerrar</button></>}
                </p>
              )}
              {(att.items.length > 0 || att.error || att.dragging) && (
                <div className="mb-2 space-y-1">
                  {att.dragging && <p className="border-2 border-dashed border-primary px-3 py-2 text-sm text-primary">Suelta aquí para adjuntar los archivos</p>}
                  <AttachmentChips files={att.items} onRemove={att.remove} />
                  {att.error && <p role="alert" className="text-xs text-destructive">{att.error}</p>}
                </div>
              )}
              <div className="composer flex items-end gap-3 py-2.5 pr-4 pl-7">
                <button onClick={() => void att.pick()} aria-label="Adjuntar archivos" title="Adjuntar archivos (también puedes pegarlos o arrastrarlos)"
                  className="mb-1 shrink-0 text-muted-foreground hover:text-[var(--on-pale)]">
                  <Paperclip className="size-5" />
                </button>
                <button onClick={() => void dictation.toggle()} disabled={talk.on || dict.kind === "installing" || dict.kind === "transcribing"}
                  aria-label={dict.kind === "recording" ? "Terminar de dictar" : "Dictar"} aria-pressed={dict.kind === "recording"}
                  title={dict.kind === "recording" ? "Terminar de dictar" : "Dictar"}
                  className={`mb-1 shrink-0 disabled:opacity-50 ${dict.kind === "recording" ? "text-destructive" : "text-muted-foreground hover:text-[var(--on-pale)]"}`}>
                  <Mic className="size-5" />
                </button>
                <button onClick={() => (talk.on ? talk.end() : void talk.start())} disabled={dict.kind !== "idle" && dict.kind !== "error"}
                  aria-label={talk.on ? "Terminar la conversación hablada" : "Hablar con Alfred"} aria-pressed={talk.on}
                  title={talk.on ? "Terminar la conversación hablada" : "Hablar con Alfred: te escucha y te contesta en voz alta"}
                  className={`mb-1 shrink-0 disabled:opacity-50 ${talk.on ? "text-destructive" : "text-muted-foreground hover:text-[var(--on-pale)]"}`}>
                  <AudioLines className="size-5" />
                </button>
                <textarea
                  onPaste={att.onPaste}
                  rows={1}
                  value={text}
                  readOnly={dict.kind === "transcribing" || (dict.kind === "recording" && dict.live)}
                  onChange={(e) => setText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      submit();
                    }
                  }}
                  placeholder={busy ? "Escribe: le llega cuando Alfred termine" : needsEngine ? "Primero conecta un motor (arriba); puedes ir escribiendo" : folder || isGeneral ? "Mensaje a Alfred" : "Primero elige la carpeta en la que puede trabajar"}
                  className="max-h-40 min-h-9 flex-1 py-1.5 text-sm"
                />
                {busy && text.trim() && (
                  <button onClick={submit} aria-label="Poner en cola" title="Le llega cuando Alfred termine este turno"
                    className="comic-slab grid size-10 shrink-0 place-items-center text-primary-foreground">
                    <ArrowUp className="size-5" />
                  </button>
                )}
                {busy ? (
                  <button onClick={() => void stop()} aria-label="Parar" title="Parar"
                    className="comic-slab grid size-10 shrink-0 place-items-center text-primary-foreground"
                    style={{ "--slab-bg": "var(--destructive)" } as React.CSSProperties}>
                    <Square className="size-4" />
                  </button>
                ) : (
                  <button onClick={submit} disabled={(!text.trim() && att.items.length === 0) || (!folder && !isGeneral) || needsEngine} aria-label="Enviar" title={needsEngine ? "Primero conecta un motor (arriba)" : "Enviar"}
                    className="comic-slab grid size-10 shrink-0 place-items-center text-primary-foreground disabled:opacity-60">
                    <ArrowUp className="size-5" />
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2 px-2 pt-2">
                {conversationId && isGeneral ? (
                  <button onClick={() => void continueInFolder()} disabled={busy} title="Elige una carpeta y esta misma conversación sigue allí: Alfred ya podrá crear y cambiar archivos en ella"
                    className="flex items-center gap-1 border border-dashed px-2 py-0.5 font-mono text-xs hover:bg-muted disabled:opacity-50">
                    <FolderOpen className="size-3.5" />Seguir en una carpeta
                  </button>
                ) : conversationId ? (
                  <span title={isGeneral ? "Conversación sin carpeta: Alfred conversa y busca, pero no cambia archivos" : folder} className="flex items-center gap-1 font-mono text-xs text-muted-foreground">
                    {isGeneral ? <MessageCircle className="size-3.5" /> : <FolderOpen className="size-3.5" />}{isGeneral ? "Sin carpeta" : folder ? base(folder) : ""}
                  </span>
                ) : (
                  <>
                    <button onClick={() => { setGeneral(false); void choose(); }} title={folder ? `Alfred trabajará en ${folder}. Pulsa para cambiarla.` : "Elegir carpeta"}
                      className={`flex items-center gap-1 border px-2 py-0.5 font-mono text-xs hover:bg-muted ${general ? "border-dashed opacity-60" : "border-dashed"}`}>
                      <FolderOpen className="size-3.5" />{folder ? `En ${base(folder)}` : "Elige carpeta"}
                    </button>
                    <button onClick={() => setGeneral((g) => !g)} aria-pressed={general}
                      title="Para hablar o preguntar, sin trabajar en ninguna carpeta: Alfred conversa y busca, pero no cambia archivos"
                      className={`flex items-center gap-1 border px-2 py-0.5 font-mono text-xs hover:bg-muted ${general ? "border-[var(--accent-text)] text-[var(--accent-text)]" : "border-dashed text-muted-foreground"}`}>
                      <MessageCircle className="size-3.5" />Sin carpeta
                    </button>
                  </>
                )}
                <ModelSwitch models={session.models} conversationId={conversationId} />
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
        ) : screen === "integrations" ? (
          <Integrations />
        ) : screen === "security" ? (
          <Security onReport={setSecurity} onAsk={(text) => {
            void invoke<string>("conversation_send", { text, conversationId: null, folder: "" }).then((id) => { void open(id); setConverting(false); setScreen("chat"); }, (e) => window.alert(String(e)));
          }} />
        ) : screen === "folders" ? (
          <Folders grants={session.grants} onGrant={(f) => void grant(f)} onRevoke={(f) => void revoke(f)} onAddNever={(f, p) => void addNever(f, p)} onRemoveNever={(f, p) => void removeNever(f, p)} generalRules={session.generalRules} onRemoveRule={(f, r) => void removeRule(f, r)} />
        ) : (
          <section className="flex flex-1 items-center justify-center">
            <p className="comic-title text-muted-foreground">Próximamente</p>
          </section>
        )}
      </main>
      {viewing && <FileViewer path={viewing.path} conversationId={viewing.conversationId} onClose={() => setViewing(undefined)} onOpenFile={(p) => openFile(p, viewing.conversationId)} />}
    </div>
  );
}
