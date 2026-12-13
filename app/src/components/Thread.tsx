import type { Status, ThreadEntry } from "@/lib/session";
import { Md } from "@/components/Markdown";
import { AlfredFace } from "@/components/Alfred";

// Burbujas Comic para lo que se dice; líneas sobrias en monoespaciada para lo que hace.
export function Thread({ entries, status, onOpenFile }: { entries: ThreadEntry[]; status: Status; onOpenFile?: (path: string) => void }) {
  let firstOfRun = true;
  return (
    <div className="space-y-4">
      {entries.map((e, i) => {
        if (e.kind === "user") {
          firstOfRun = true;
          return (
            <div key={i} className="msg-user msg-new ml-auto flex w-fit max-w-[80%] flex-col">
              <span className="msg-author">Tú</span>
              <div className="msg-bubble"><Md text={e.text} onOpenFile={onOpenFile} /></div>
            </div>
          );
        }
        if (e.kind === "tool") {
          return (
            <div key={i} className="msg-new ml-[52px] flex items-baseline gap-2 font-mono text-xs text-muted-foreground">
              <span className="text-accent-text">{e.name}</span>
              <span className="truncate">{e.summary}</span>
            </div>
          );
        }
        const first = firstOfRun;
        firstOfRun = false;
        const isLast = !entries.slice(i + 1).some((n) => n.kind === "agent");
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
    </div>
  );
}
