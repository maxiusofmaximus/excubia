import type { Status, ThreadEntry } from "@/lib/session";
import { Md, userText } from "@/components/Markdown";
import { AttachmentChips } from "@/components/Attachments";
import { parseAttachments } from "@/lib/attachments";
import { AlfredFace } from "@/components/Alfred";

type VerdictEntry = Extract<ThreadEntry, { kind: "verdict" }>;
const LOOK: Record<VerdictEntry["veredicto"], { icon: string; label: string; border: string }> = {
  bien: { icon: "✓", label: "Bien", border: "border-[var(--state-done,#4ade80)]" },
  revisar: { icon: "!", label: "Revisar", border: "border-state-blocked" },
  mal: { icon: "✕", label: "Mal", border: "border-destructive" },
};

// La segunda opinión de otro motor sobre el turno. Si ve algo, un botón se lo pide a Alfred.
function Verdict({ v, onFix }: { v: VerdictEntry; onFix?: (text: string) => void }) {
  const look = LOOK[v.veredicto];
  return (
    <div className={`msg-new ml-[52px] border-l-4 ${v.error ? "border-muted" : look.border} bg-card px-4 py-3 text-sm`}>
      <p className="mb-1 font-mono text-xs text-muted-foreground">
        Juez · {v.juez}{v.error ? "" : <> · <span className="font-semibold text-foreground">{look.icon} {look.label}</span></>}
      </p>
      <Md text={v.resumen} />
      {!v.error && v.veredicto !== "bien" && onFix && (
        <button onClick={() => onFix(`El juez (${v.juez}) revisó tu último trabajo y dice:\n\n«${v.resumen}»\n\nCompruébalo. Si tiene razón, arréglalo; si no, explícame por qué.`)}
          className="mt-2 border px-3 py-1 text-xs font-semibold hover:bg-muted">Pedir a Alfred que lo arregle</button>
      )}
    </div>
  );
}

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
export function Thread({ entries, status, onOpenFile, onFix, judging }: { entries: ThreadEntry[]; status: Status; onOpenFile?: (path: string) => void; onFix?: (text: string) => void; judging?: string }) {
  // Las herramientas seguidas se juntan en un grupo; lo bloqueado se ve siempre aparte.
  const items: Array<{ i: number; e: ThreadEntry } | { i: number; tools: ToolEntry[] }> = [];
  entries.forEach((e, i) => {
    if (e.kind !== "tool" || e.name === "Bloqueado") return void items.push({ i, e });
    if (HIDDEN.has(e.name)) return;
    const prev = items[items.length - 1];
    if (prev && "tools" in prev) prev.tools.push(e);
    else items.push({ i, tools: [e] });
  });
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
        if (e.kind === "verdict") return <Verdict key={i} v={e} onFix={n === items.length - 1 ? onFix : undefined} />;
        if (e.kind === "user") {
          firstOfRun = true;
          return (
            <div key={i} className="msg-user msg-new ml-auto flex w-fit max-w-[80%] flex-col">
              <span className="msg-author">Tú</span>
              <UserBubble text={e.text} onOpenFile={onOpenFile} />
            </div>
          );
        }
        const first = firstOfRun;
        firstOfRun = false;
        const isLast = !entries.slice(i + 1).some((x) => x.kind === "agent");
        return (
          <div key={i} className={`msg-new flex max-w-[88%] gap-3 ${first ? "msg-agent-first" : ""}`}>
            {first ? <AlfredFace status={isLast ? status : "idle"} /> : <div className="w-10 shrink-0" />}
            <div className="msg-column min-w-0">
              {first && <span className="msg-author">Alfred</span>}
              <div className="msg-bubble"><Md text={e.text} onOpenFile={onOpenFile} /></div>
            </div>
          </div>
        );
      })}
      {judging && <p className="ml-[52px] animate-pulse font-mono text-xs text-muted-foreground">El juez ({judging}) está revisando el trabajo…</p>}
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
