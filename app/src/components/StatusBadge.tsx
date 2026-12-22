import type { Status } from "@/lib/session";

const LABEL: Record<Status, string> = {
  idle: "Listo",
  working: "Trabajando",
  blocked: "Te necesita",
  done: "Terminado",
  failed: "Falló",
};
const COLOR: Record<Status, string> = {
  idle: "var(--state-idle)",
  working: "var(--state-working)",
  blocked: "var(--state-blocked)",
  done: "var(--state-done)",
  failed: "var(--destructive)",
};

export function StatusBadge({ status, judging }: { status: Status; judging?: boolean }) {
  // Hasta que el juez no opina, el trabajo no está «terminado».
  if (judging && status === "done") return <span className="shrink-0 px-2 py-1 text-xs font-medium" style={{ color: COLOR.working }}><span className="agent-shimmer">En revisión…</span></span>;
  const loud = status === "blocked" || status === "done" || status === "failed";
  return (
    <span
      className={loud ? "comic-slab comic-title shrink-0 px-3 py-1 text-xs text-background" : "shrink-0 px-2 py-1 text-xs font-medium"}
      style={loud ? ({ "--slab-bg": COLOR[status] } as React.CSSProperties) : { color: COLOR[status] }}
    >
      {status === "working" ? <span className="agent-shimmer">{LABEL[status]}…</span> : LABEL[status]}
    </span>
  );
}
