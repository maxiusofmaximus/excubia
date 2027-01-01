import { Square, Volume2 } from "lucide-react";
import { useSpeaker } from "@/lib/speech";
import type { ChangesInfo, Status, ThreadEntry } from "@/lib/session";
import { Md, userText } from "@/components/Markdown";
import { AttachmentChips } from "@/components/Attachments";
import { parseAttachments } from "@/lib/attachments";
import { AlfredFace } from "@/components/Alfred";
import { Changes } from "@/components/Changes";
import { Photos } from "@/components/Photos";
import { JobProgress } from "@/components/JobProgress";
import { Verdict } from "@/components/Verdict";

type ToolEntry = Extract<ThreadEntry, { kind: "tool" }>;

// Herramientas internas del motor que no dicen nada a la persona.
const HIDDEN = new Set(["ToolSearch", "TodoWrite"]);
const VERB: Record<string, string> = {
  Read: "leyó", LS: "buscó", Glob: "buscó", Grep: "buscó",
  Bash: "ejecutó", PowerShell: "ejecutó",
  Edit: "editó", MultiEdit: "editó", Write: "editó", NotebookEdit: "editó",
  WebFetch: "consultó la web", WebSearch: "consultó la web",
  Task: "lanzó", Agent: "lanzó",
};
const NOUN: Record<string, [string, string]> = {
  leyó: ["archivo", "archivos"], buscó: ["vez", "veces"], ejecutó: ["comando", "comandos"], editó: ["archivo", "archivos"],
  "consultó la web": ["vez", "veces"], lanzó: ["subagente", "subagentes"], usó: ["herramienta", "herramientas"],
};

/** «leyó 3 archivos · buscó 2 veces · ejecutó 1 comando» */
export function toolSummary(tools: ToolEntry[]): string {
  const counts = new Map<string, number>();
  for (const t of tools) {
    const v = VERB[t.name] ?? "usó";
    counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  return [...counts].map(([v, n]) => `${v} ${n} ${NOUN[v][n === 1 ? 0 : 1]}`).join(" · ");
}

function ToolLine({ t }: { t: ToolEntry }) {
  return (
    <div className="flex items-baseline gap-2 font-mono text-xs text-muted-foreground">
      <span className={t.name === "Bloqueado" ? "text-state-blocked" : "text-accent-text"}>{t.name}</span>
      <span className="truncate" title={t.summary}>{t.summary}</span>
    </div>
  );
}

// Burbujas Comic para lo que se dice; lo que hace va en una línea sobria que se despliega.
/** Escuchar una respuesta de Alfred (con ElevenLabs o con la voz de este PC). */
function Listen({ on, installing, error, onClick }: { on: boolean; installing?: number; error?: string; onClick: () => void }) {
  return (
    <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
      <button onClick={onClick} className="flex items-center gap-1 hover:text-foreground">
        {on ? <Square className="size-3" /> : <Volume2 className="size-3.5" />} {on ? "Parar" : "Escuchar"}
      </button>
      {on && installing !== undefined && <span role="status">Descargando la voz… {installing} %</span>}
      {error && <span role="alert" className="text-destructive">{error}</span>}
    </div>
  );
}

export function Thread({ entries, status, onOpenFile, onFix, onUndo, judging }: { entries: ThreadEntry[]; status: Status; onOpenFile?: (path: string) => void; onFix?: (text: string) => void; onUndo?: (c: ChangesInfo) => Promise<unknown>; judging?: string }) {
  // Las herramientas seguidas se juntan en un grupo; lo bloqueado se ve siempre aparte.
  const items: Array<{ i: number; e: ThreadEntry } | { i: number; tools: ToolEntry[] }> = [];
  entries.forEach((e, i) => {
    if (e.kind !== "tool" || e.name === "Bloqueado") return void items.push({ i, e });
    if (HIDDEN.has(e.name)) return;
    const prev = items[items.length - 1];
    if (prev && "tools" in prev) prev.tools.push(e);
    else items.push({ i, tools: [e] });
  });
  const voice = useSpeaker();
  const lastAgent = entries.reduce((at, e, i) => (e.kind === "agent" ? i : at), -1);
  let firstOfRun = true;
  return (
    <div className="space-y-4">
      {items.map((it, n) => {
        if ("tools" in it) {
          const working = n === items.length - 1 && status === "working";
          return (
            <details key={it.i} className="msg-new ml-[52px]" open={working && it.tools.length <= 3}>
              <summary className="cursor-pointer font-mono text-xs text-muted-foreground hover:text-foreground">
                Alfred {toolSummary(it.tools)}
              </summary>
              <div className="mt-1 space-y-0.5 border-l pl-3">
                {it.tools.map((t, k) => <ToolLine key={k} t={t} />)}
              </div>
            </details>
          );
        }
        const { e, i } = it;
        if (e.kind === "tool") return <div key={i} className="msg-new ml-[52px]"><ToolLine t={e} /></div>;
        if (e.kind === "photos") return <Photos key={i} fotos={e.fotos} />;
        if (e.kind === "progress") return <JobProgress key={i} job={e.job} onOpenFile={onOpenFile} />;
        if (e.kind === "changes") return <Changes key={i} c={e} onUndo={onUndo} onOpenFile={onOpenFile} busy={status === "working" || status === "blocked"} />;
        if (e.kind === "verdict") return <Verdict key={i} v={e} onOpenFile={onOpenFile} onFix={n === items.length - 1 ? onFix : undefined} />;
        if (e.kind === "user") {
          firstOfRun = true;
          // La vuelta a Alfred tras el juez no la escribió la persona: una línea, no una burbuja suya.
          if (e.auto) return <p key={i} className="msg-new ml-[52px] text-xs text-muted-foreground">↳ {e.text}</p>;
          return (
            <div key={i} className="msg-user msg-new ml-auto flex w-fit max-w-[80%] flex-col">
              <span className="msg-author">Tú</span>
              <UserBubble text={e.text} onOpenFile={onOpenFile} />
            </div>
          );
        }
        const first = firstOfRun;
        firstOfRun = false;
        const isLast = i === lastAgent;
        return (
          <div key={i} className={`msg-new flex max-w-[88%] gap-3 ${first ? "msg-agent-first" : ""}`}>
            {first ? <AlfredFace status={isLast ? status : "idle"} /> : <div className="w-10 shrink-0" />}
            <div className="msg-column min-w-0">
              {first && <span className="msg-author">Alfred</span>}
              <div className="msg-bubble"><Md text={e.text} onOpenFile={onOpenFile} /></div>
              {!(isLast && status === "working") && (
                <Listen on={voice.speaking === e.text} installing={voice.installing} error={voice.error?.text === e.text ? voice.error.why : undefined} onClick={() => void voice.toggle(e.text)} />
              )}
            </div>
          </div>
        );
      })}
      {judging && <p className="ml-[52px] animate-pulse font-mono text-xs text-muted-foreground">Revisando el trabajo: corrección, seguridad y privacidad ({judging})…</p>}
    </div>
  );
}

/** El mensaje de la persona: su texto y, si adjuntó archivos, sus fichas (no las rutas). */
function UserBubble({ text, onOpenFile }: { text: string; onOpenFile?: (path: string) => void }) {
  const { body, files } = parseAttachments(text);
  return (
    <div className="msg-bubble">
      {body.trim() && <Md text={userText(body)} onOpenFile={onOpenFile} />}
      <AttachmentChips files={files} className={body.trim() ? "mt-2" : ""} />
    </div>
  );
}
