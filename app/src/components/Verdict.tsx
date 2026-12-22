import { Scale } from "lucide-react";
import { Md } from "@/components/Markdown";
import type { Area, Hallazgo, ThreadEntry, Veredicto } from "@/lib/session";

type VerdictEntry = Extract<ThreadEntry, { kind: "verdict" }>;

const AREAS: Array<{ id: Area; name: string }> = [{ id: "correccion", name: "Corrección" }, { id: "seguridad", name: "Seguridad" }, { id: "privacidad", name: "Privacidad" }];
const MARK: Record<Veredicto, { icon: string; color: string }> = {
  bien: { icon: "✓", color: "var(--state-done)" },
  revisar: { icon: "!", color: "var(--primary)" },
  mal: { icon: "✕", color: "var(--destructive)" },
};

/** El sello: qué pasa ahora con el trabajo, no solo la nota del juez. */
export function verdictSeal(v: VerdictEntry): { label: string; color: string } {
  if (v.error) return { label: "Sin revisar", color: "var(--state-idle)" };
  if (v.arregla) return { label: "Devuelto a Alfred", color: "var(--primary)" };
  if (v.veredicto === "bien") return { label: "Aprobado", color: MARK.bien.color };
  if (v.veredicto === "revisar") return { label: "Con notas", color: MARK.revisar.color };
  return { label: "Te necesita", color: MARK.mal.color };
}

/** Los veredictos antiguos llevaban los comandos bloqueados dentro del resumen: se apartan a los detalles. */
export function splitOld(resumen: string): { text: string; blocked?: string } {
  const at = resumen.indexOf("_(Al juez se le negó");
  if (at < 0) return { text: resumen };
  return { text: resumen.slice(0, at).trim(), blocked: resumen.slice(at).replace(/^_\(Al juez se le negó, por ser solo lectura: /, "").replace(/\)_\s*$/, "") };
}

export function fixRequest(v: VerdictEntry): string {
  const list = (v.hallazgos ?? []).filter((h) => h.que !== v.resumen).map((h) => `- ${h.archivo ? h.archivo + ": " : ""}${h.que}${h.arreglo ? ` (${h.arreglo})` : ""}`);
  return `El juez (${v.juez}) revisó tu último trabajo y dice:\n\n«${splitOld(v.resumen).text}»${list.length ? "\n\n" + list.join("\n") : ""}\n\nCompruébalo. Si tiene razón, arréglalo; si no, explícame por qué.`;
}

function Finding({ h, onOpenFile }: { h: Hallazgo; onOpenFile?: (path: string) => void }) {
  const grave = h.nivel === "grave";
  return (
    <li className="flex gap-3 border-t border-border py-2.5 first:border-t-0">
      <span className="mt-0.5 h-fit w-14 shrink-0 text-center font-mono text-[11px] font-semibold uppercase" style={{ color: grave ? "var(--destructive)" : "var(--primary)" }}>{h.nivel}</span>
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="font-medium"><Md text={h.que} onOpenFile={onOpenFile} inline /></div>
        {h.arreglo && <div className="text-muted-foreground"><Md text={h.arreglo} onOpenFile={onOpenFile} inline /></div>}
        <p className="break-all font-mono text-xs text-muted-foreground">{AREAS.find((a) => a.id === h.area)?.name}{h.archivo ? ` · ${h.archivo}` : ""}</p>
      </div>
    </li>
  );
}

// La revisión de otro motor, como un paso más del trabajo: el sello dice en qué quedó, las tres partes se ven de un
// vistazo y cada problema es concreto. Lo técnico (qué no pudo comprobar, comandos bloqueados) se despliega aparte.
export function Verdict({ v, onFix, onOpenFile }: { v: VerdictEntry; onFix?: (text: string) => void; onOpenFile?: (path: string) => void }) {
  const seal = verdictSeal(v);
  const old = splitOld(v.resumen);
  const blocked = v.bloqueos?.join("\n\n") ?? old.blocked;
  const findings = (v.hallazgos ?? []).filter((h) => h.arreglo || h.archivo || h.que !== v.resumen);
  return (
    <section aria-label={`Revisión del juez: ${seal.label}`} className="msg-new ml-[52px] border-2 border-border bg-card text-sm">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 pt-3">
        <Scale className="size-4 shrink-0" style={{ color: seal.color }} />
        <span className="font-semibold">Revisión</span>
        {!v.error && <span className="font-mono text-xs text-muted-foreground">{v.juez}{v.ronda ? ` · tras la corrección ${v.ronda}` : ""}</span>}
        <span className="comic-slab comic-title ml-auto shrink-0 px-3 py-1 text-xs text-background" style={{ "--slab-bg": seal.color } as React.CSSProperties}>{seal.label}</span>
      </header>
      <div className="space-y-2 px-4 pt-2 pb-3">
        <Md text={old.text} onOpenFile={onOpenFile} />
        {v.areas && (
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
            {AREAS.map((a) => {
              const r = v.areas?.[a.id];
              return <li key={a.id} className={r ? "" : "text-muted-foreground"}><span className="font-semibold" style={r ? { color: MARK[r].color } : undefined}>{r ? MARK[r].icon : "–"}</span> {a.name}</li>;
            })}
          </ul>
        )}
        {findings.length > 0 && <ul className="border-t border-border">{findings.map((h, i) => <Finding key={i} h={h} onOpenFile={onOpenFile} />)}</ul>}
        {v.veredicto === "mal" && !v.arregla && v.ronda !== undefined && <p className="text-xs text-muted-foreground">Alfred ya intentó corregirlo {v.ronda === 1 ? "una vez" : `${v.ronda} veces`}. Decide tú cómo seguir.</p>}
        {!v.error && !v.arregla && v.veredicto !== "bien" && onFix && (
          <button onClick={() => onFix(fixRequest(v))} className="border px-3 py-1 text-xs font-semibold hover:bg-muted">Pedir a Alfred que lo arregle</button>
        )}
        {(v.sinComprobar || v.relevo || blocked) && (
          <details className="text-xs text-muted-foreground">
            <summary className="cursor-pointer hover:text-foreground">{v.sinComprobar || blocked ? "Qué no pudo comprobar" : "Detalles de la revisión"}</summary>
            <div className="mt-1 space-y-1.5">
              {v.sinComprobar && <p>{v.sinComprobar}</p>}
              {v.relevo && <p>Revisó {v.juez} porque {v.relevo}.</p>}
              {blocked && <><p>Comandos que no se le permitieron, porque el juez solo lee:</p><pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all border bg-background p-2 font-mono">{blocked}</pre></>}
            </div>
          </details>
        )}
      </div>
    </section>
  );
}
