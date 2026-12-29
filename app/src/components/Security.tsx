import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { ChevronRight, Search, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface Program {
  id: string;
  nombre: string;
  ruta: string;
  descripcion: string;
  empresa: string;
  firma: string;
  firmante: string;
  desde: number;
  en_marcha: number;
  lo_abrio: string[];
  arranca: { tipo: string; nombre: string; orden: string }[];
  conexiones: string[];
  windows: boolean;
  nivel: "atencion" | "revisar" | "normal";
  motivos: string[];
  solo_admin?: boolean;
  lanzador?: boolean;
  conocido?: boolean;
}
export interface News { cuando: number; titulo: string; detalle: string; programa: string; vista: boolean }
export interface Report { revisado: number; completa?: number; ocultos?: number; procesos?: number; programas: Program[]; vigilar: boolean; novedades: News[] }

export const loadSecurity = () => invoke<Report>("security_state");
/** Lo nuevo que la persona aún no ha visto (para el número del menú). */
export const unseen = (r?: Report) => r?.novedades.filter((n) => !n.vista).length ?? 0;

export type Filter = "arrancan" | "marcha" | "internet" | "windows";
const FILTERS: Array<[Filter, string]> = [["arrancan", "Arrancan solos"], ["marcha", "Abiertos ahora"], ["internet", "Usan internet"], ["windows", "De Windows"]];

/** Lo que pide una mirada va aparte; el resto se filtra. Al buscar se mira en todo, también en lo de Windows. */
export function arrange(programs: Program[], filter: Filter, query: string): { look: Program[]; rest: Program[] } {
  const q = query.trim().toLowerCase();
  const hit = (p: Program) => !q || [p.nombre, p.ruta, p.descripcion, p.empresa, p.firmante, ...p.arranca.map((a) => a.nombre)].some((t) => t.toLowerCase().includes(q));
  const attention = (p: Program) => p.nivel !== "normal" && !p.conocido;
  const shown = programs.filter(hit);
  return {
    look: shown.filter(attention),
    rest: shown.filter((p) => !attention(p) && (q ? true : filter === "windows" ? p.windows : !p.windows && (filter === "arrancan" ? p.arranca.length > 0 : filter === "marcha" ? p.en_marcha > 0 : p.conexiones.length > 0))),
  };
}

/** La descripción la escribe el propio programa: solo se enseña como nombre si va firmada y no hay nada que mirar. */
export const title = (p: Pick<Program, "nombre" | "descripcion" | "firma" | "nivel" | "lanzador">) => (p.descripcion && p.firma === "Valid" && p.nivel === "normal" && !p.lanzador ? p.descripcion : p.nombre);

/** Quién lo firma, sin dar a entender que una firma lo hace bueno. */
export function signature(p: Pick<Program, "firma" | "firmante" | "lanzador" | "ruta">): string {
  if (p.lanzador) return `Orden que lanza ${p.ruta.split("\\").pop()}: la firma de ese programa no dice nada de la orden`;
  if (p.firma === "Valid") return `Firmado por ${p.firmante || "alguien sin nombre"}`;
  if (p.firma === "NotSigned") return "Sin firma";
  if (p.firma === "NoExiste") return "El archivo ya no existe: resto de algo desinstalado";
  if (p.firma === "NoSeSabe") return "No se pudo leer el archivo";
  return "Firma no válida";
}

/** Lo que se le pide a Alfred: el nombre lo eligió el programa, así que va entre comillas, y él busca los datos con su herramienta. */
export const question = (p: Pick<Program, "nombre" | "ruta">) =>
  `Mira en Seguridad el programa «${p.nombre}» (${p.ruta}). Explícame en palabras sencillas qué es, quién lo hace, por qué está en mi PC y si debería preocuparme. Si hace falta, busca en internet. No cambies nada.`;

const START: Record<string, string> = { servicio: "Servicio", controlador: "Controlador", tarea: "Tarea programada", inicio: "Al iniciar sesión", wmi: "WMI" };
const date = (s: number) => new Date(s * 1000).toLocaleString("es", { dateStyle: "medium", timeStyle: "short" });
const PAGE = 60;

function Row({ p, onAsk, onKnown }: { p: Program; onAsk: (p: Program) => void; onKnown: (p: Program) => void }) {
  const [open, setOpen] = useState(false);
  const flagged = p.nivel !== "normal" && !p.conocido;
  return (
    <li>
      <button onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-muted">
        <ChevronRight className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold">{title(p)}</span>
          <span className="block truncate text-xs text-muted-foreground">{flagged ? p.motivos[0] : [title(p) !== p.nombre && p.nombre, signature(p)].filter(Boolean).join(" · ")}</span>
        </span>
        {p.nivel === "atencion" && !p.conocido && <span className="shrink-0 bg-destructive px-1.5 py-0.5 text-xs font-bold text-white">Atención</span>}
        {p.conocido && <span className="shrink-0 text-xs text-muted-foreground">Lo conoces</span>}
      </button>
      {open && (
        <div className="space-y-3 px-10 pb-4 text-sm">
          {p.motivos.length > 0 && <ul className="list-disc space-y-1 pl-4">{p.motivos.map((m) => <li key={m}>{m}</li>)}</ul>}
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
            <dt className="text-muted-foreground">Archivo</dt><dd className="font-mono break-all">{p.ruta}</dd>
            <dt className="text-muted-foreground">Firma</dt><dd>{signature(p)}</dd>
            {p.descripcion && !p.lanzador && <><dt className="text-muted-foreground">Dice ser</dt><dd>{p.descripcion}</dd></>}
            {p.desde > 0 && <><dt className="text-muted-foreground">En tu PC desde</dt><dd>{date(p.desde)}</dd></>}
            <dt className="text-muted-foreground">Ahora</dt><dd>{p.en_marcha > 0 ? `Abierto${p.lo_abrio.length ? `, lo abrió ${p.lo_abrio.join(", ")}` : ""}` : "Cerrado"}</dd>
            {p.arranca.map((a, k) => <div key={k} className="contents"><dt className="text-muted-foreground">{START[a.tipo] ?? a.tipo}</dt><dd className="break-all">{a.nombre}<span className="block font-mono text-muted-foreground">{a.orden}</span></dd></div>)}
            {p.conexiones.length > 0 && <><dt className="text-muted-foreground">Conectado a</dt><dd className="font-mono break-all">{p.conexiones.join(", ")}</dd></>}
          </dl>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => onAsk(p)}>Preguntar a Alfred</Button>
            {p.nivel !== "normal" && <Button variant="outline" onClick={() => onKnown(p)}>{p.conocido ? "Volver a señalarlo" : "Lo conozco"}</Button>}
          </div>
        </div>
      )}
    </li>
  );
}

const List = ({ items, limit, ...on }: { items: Program[]; limit: number; onAsk: (p: Program) => void; onKnown: (p: Program) => void }) => (
  <ul className="divide-y border bg-card">{items.slice(0, limit).map((p) => <Row key={p.id} p={p} {...on} />)}</ul>
);

// Qué se ejecuta en el PC, qué arranca solo y qué hay nuevo. Solo mira: nada de aquí cambia el PC.
export function Security({ onAsk, onReport }: { onAsk: (text: string) => void; onReport: (r: Report) => void }) {
  const [report, setReport] = useState<Report>();
  const [busy, setBusy] = useState<"normal" | "admin">();
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<Filter>("arrancan");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE);
  // Las novedades de esta visita siguen a la vista aunque ya cuenten como vistas en el menú.
  const [fresh, setFresh] = useState<News[]>([]);

  const show = useCallback((r: Report) => {
    setReport(r);
    const n = r.novedades.filter((x) => !x.vista);
    if (n.length === 0) return onReport(r);
    setFresh((old) => [...n, ...old]);
    invoke<Report>("security_seen").then((s) => { setReport(s); onReport(s); }).catch(() => undefined);
  }, [onReport]);
  const run = (p: Promise<Report>) => p.then((r) => { setError(""); show(r); }).catch((e) => setError(String(e)));
  useEffect(() => {
    const load = () => void loadSecurity().then(show).catch((e) => setError(String(e)));
    load();
    const off = listen("security", load);
    return () => void off.then((f) => f());
  }, [show]);
  const scan = (admin: boolean) => { setBusy(admin ? "admin" : "normal"); void run(invoke<Report>("security_scan", { admin })).finally(() => setBusy(undefined)); };

  const done = !!report?.revisado;
  const { look, rest } = arrange(report?.programas ?? [], filter, query);
  const on = { onAsk: (p: Program) => onAsk(question(p)), onKnown: (p: Program) => void run(invoke<Report>("security_known", { id: p.id, known: !p.conocido })) };

  return (
    <section className="flex-1 overflow-y-auto px-6 py-5">
      <div className="mx-auto max-w-3xl space-y-5">
        <div className="space-y-1">
          <h2 className="comic-title text-lg">Seguridad</h2>
          <p className="text-sm text-muted-foreground">Qué se ejecuta en tu PC y qué arranca solo. Excubia solo mira: no bloquea nada ni sustituye a tu antivirus.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button disabled={!!busy} onClick={() => scan(false)}><ShieldCheck /> {busy === "normal" ? "Revisando…" : done ? "Revisar ahora" : "Revisar mi PC"}</Button>
          {done && <Button variant="outline" disabled={!!busy} onClick={() => scan(true)}>{busy === "admin" ? "Esperando a Windows…" : "Revisión completa"}</Button>}
          {done && <span className="text-xs text-muted-foreground">Última: {date(report!.revisado)}</span>}
        </div>
        {!done && report && <p className="text-sm text-muted-foreground">La primera vez tarda alrededor de un minuto. Después, Excubia mira cada diez minutos si algo nuevo se instala o arranca solo, y te avisa.</p>}
        {error && <p role="alert" className="border-l-4 border-destructive bg-card px-4 py-2 text-sm">{error}</p>}
        {done && !!report!.ocultos && (
          <p className="text-xs text-muted-foreground">
            {report!.ocultos} procesos protegidos no dejan ver su archivo. La revisión completa sí los ve: Windows te pedirá permiso de administrador solo para esa vez.
          </p>
        )}

        {fresh.length > 0 && (
          <div className="space-y-2">
            <h3 className="text-sm font-bold">Nuevo desde la última vez</h3>
            <ul className="divide-y border bg-card">
              {fresh.map((n, k) => (
                <li key={k} className="flex items-center gap-3 px-3 py-2">
                  <span className="min-w-0 flex-1"><span className="block text-sm font-semibold">{n.titulo}</span><span className="block text-xs text-muted-foreground">{n.detalle}</span></span>
                  <span className="shrink-0 text-xs text-muted-foreground">{date(n.cuando)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {done && (
          <>
            <div className="space-y-2">
              <h3 className="text-sm font-bold">Para mirar{look.length > 0 && ` · ${look.length}`}</h3>
              {look.length > 0 ? <List items={look} limit={PAGE} {...on} /> : <p className="border bg-card px-3 py-2 text-sm">Nada llamativo{query && " con esa búsqueda"}. Eso no garantiza que todo sea bueno.</p>}
            </div>
            <div className="space-y-2">
              <h3 className="text-sm font-bold">Todo lo demás</h3>
              <label className="flex items-center gap-2 border-2 border-border bg-card px-3 focus-within:border-foreground">
                <Search className="size-4 text-muted-foreground" />
                <input value={query} onChange={(e) => { setQuery(e.target.value); setLimit(PAGE); }} placeholder="Buscar un programa" aria-label="Buscar un programa" spellCheck={false} className="min-w-0 flex-1 bg-transparent py-2 text-sm outline-none" />
              </label>
              {!query && (
                <div className="flex flex-wrap gap-2">
                  {FILTERS.map(([id, label]) => (
                    <button key={id} aria-pressed={filter === id} onClick={() => { setFilter(id); setLimit(PAGE); }}
                      className={cn("border px-2.5 py-1 text-xs font-semibold", filter === id ? "border-foreground bg-muted" : "text-muted-foreground hover:text-foreground")}>{label}</button>
                  ))}
                </div>
              )}
              {rest.length > 0 ? <List items={rest} limit={limit} {...on} /> : <p className="text-sm text-muted-foreground">Nada por aquí.</p>}
              {rest.length > limit && <Button variant="outline" onClick={() => setLimit((n) => n + PAGE)}>Ver más</Button>}
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={report!.vigilar} onChange={(e) => void run(invoke<Report>("security_watch", { on: e.target.checked }))} className="size-4 accent-primary" />
              Avisarme cuando algo nuevo se instale o arranque solo
            </label>
          </>
        )}
      </div>
    </section>
  );
}
