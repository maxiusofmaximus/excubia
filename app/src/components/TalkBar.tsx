import type { useTalk } from "@/lib/talk";
import { cn } from "@/lib/utils";

const SAYS = {
  listening: "Te escucho. Habla cuando quieras.",
  hearing: "Te estoy oyendo…",
  understanding: "Entendiendo lo que dijiste…",
  thinking: "Alfred está en ello. Puedes seguir hablando: le llega cuando termine.",
  speaking: "Alfred está hablando. Habla tú para interrumpirle.",
};

/** Cómo va la conversación hablada, encima del cuadro de mensaje. */
export function TalkBar({ talk, onMicSettings }: { talk: ReturnType<typeof useTalk>; onMicSettings: () => void }) {
  const s = talk.state;
  if (s.kind === "off") return null;
  if (s.kind === "error")
    return (
      <p role="alert" className="mb-2 text-sm text-destructive">
        {s.message} {s.privacy && <button onClick={onMicSettings} className="underline">Abrir ajustes del micrófono</button>}{" "}
        <button onClick={() => talk.end()} className="underline">Cerrar</button>
      </p>
    );
  return (
    <p role="status" className="mb-2 flex items-center gap-2 text-sm text-muted-foreground">
      <span className={cn("size-2 rounded-full motion-reduce:animate-none", s.kind === "hearing" ? "animate-pulse bg-destructive" : s.kind === "speaking" ? "animate-pulse bg-primary" : "bg-muted-foreground")} />
      {s.kind === "installing" ? `Descargando ${s.what} (solo la primera vez)… ${s.percent} %` : SAYS[s.kind]}
      {s.kind !== "installing" && <button onClick={() => talk.end()} className="font-semibold text-foreground underline">Terminar</button>}
    </p>
  );
}
