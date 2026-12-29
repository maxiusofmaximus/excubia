import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { AudioLines, BookOpenText, BrainCircuit, CalendarDays, Check, Cloud, Database, ExternalLink, GitPullRequest, HardDrive, KeyRound, Mail, Mails, NotebookPen, Palette, Rocket, Search, Server, X, type LucideIcon } from "lucide-react";
import { Dialog } from "radix-ui";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { VoicePicker } from "@/components/VoicePicker";

export interface Integration {
  id: string;
  nombre: string;
  categoria: string;
  que: string;
  detalle: string;
  lectura: boolean;
  /** La usa Excubia para oír y hablar; Alfred no recibe herramientas de ella. */
  voz?: boolean;
  /** Además de leer puede cambiar cosas, por otra conexión y siempre con tarjeta. */
  cambios?: unknown;
  web: string;
  clave?: { necesaria: boolean; tipo?: string; pista: string; donde: string; para: string } | null;
  activa: boolean;
  conClave: boolean;
  faltaClave: boolean;
  estado?: string;
  /** La cuenta de Google conectada (integraciones que se conectan entrando con Google). */
  cuenta?: string;
  /** Excubia trae su propio cliente de Google: basta con pulsar «Entrar con Google». */
  clienteIncluido?: boolean;
}

/** La última lista vista: al volver a la pantalla se pinta ya, y se pone al día por detrás. */
let known: Integration[] = [];
let changes = 0;

function remember(list: Integration[]): Integration[] {
  changes++;
  return (known = list);
}

/** Pide la lista. Si entre medias la persona cambió algo, vale lo que devolvió su cambio, no esta respuesta. */
export async function loadIntegrations(): Promise<Integration[]> {
  const asked = changes;
  const list = await invoke<Integration[]>("integrations");
  return asked === changes ? remember(list) : known;
}

/** Cómo fue la última vez que Alfred la usó, en palabras de la persona (nada si todavía no se sabe). */
export function statusText(i: Pick<Integration, "activa" | "faltaClave" | "estado">): { text: string; bad: boolean } | undefined {
  if (!i.activa) return undefined;
  if (i.faltaClave) return { text: "Falta tu clave: sin ella Alfred no puede usarla.", bad: true };
  if (i.estado === "connected") return { text: "Conectada en el último mensaje.", bad: false };
  if (i.estado === "failed") return { text: "No se pudo conectar en el último mensaje. Revisa la clave o vuelve a intentarlo más tarde.", bad: true };
  if (i.estado === "needs-auth") return { text: "El servicio no aceptó la clave. Pon una nueva.", bad: true };
  return undefined;
}

const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Un dibujo de lo que hace cada una. No son logos: casi todas las marcas ponen condiciones o piden permiso para usarlos. */
export const ICONS: Record<string, LucideIcon> = {
  context7: BookOpenText, github: GitPullRequest, supabase: Database, huggingface: BrainCircuit, gmail: Mail, google_drive: HardDrive, outlook: Mails,
  onedrive: Cloud, google_calendar: CalendarDays, notion: NotebookPen, canva: Palette, vercel: Rocket, aws: Server, elevenlabs: AudioLines,
};

/** Dos letras, para la que aún no tenga dibujo. */
export function initials(name: string): string {
  const words = name.split(/\s+/).filter((w) => /^\p{Lu}/u.test(w));
  return words.length > 1 && !/^\p{Lu}{2}/u.test(name) ? words[0][0] + words[1][0] : name.slice(0, 2);
}

/** Lo que se ve con esa búsqueda y categoría: las activas (primero las que piden algo) y las que se pueden conectar. */
export function split<T extends Pick<Integration, "nombre" | "que" | "categoria" | "activa" | "faltaClave" | "estado">>(list: T[], query: string, category?: string): { connected: T[]; explore: T[] } {
  const words = plain(query).split(/\s+/).filter(Boolean);
  const seen = list.filter((i) => {
    const text = plain(`${i.nombre} ${i.que} ${i.categoria}`);
    return (!category || i.categoria === category) && words.every((w) => text.includes(w));
  });
  const active = seen.filter((i) => i.activa);
  const bad = (i: T) => statusText(i)?.bad === true;
  return { connected: [...active.filter(bad), ...active.filter((i) => !bad(i))], explore: seen.filter((i) => !i.activa) };
}

/** Lo que cambia según el motor de Alfred: los cuatro ven todas las integraciones, con las mismas tarjetas. */
export function engineNote(engine: string): string | undefined {
  if (["claude", "opencode", "chatgpt", "antigravity"].includes(engine)) return undefined;
  return "Con este motor Alfred todavía no ve las integraciones. Funcionan con Claude, ChatGPT, Opencode y Antigravity.";
}

/** Conectar entrando con Google: el cliente OAuth de la persona y su navegador. El secreto no vuelve a la pantalla. */
function SignIn({ i, run }: { i: Integration; run: (cmd: string, args: Record<string, unknown>) => Promise<boolean> }) {
  const [clientId, setClientId] = useState("");
  const [secret, setSecret] = useState("");
  const [waiting, setWaiting] = useState(false);
  const [own, setOwn] = useState(false);
  const simple = !!i.clienteIncluido && !own;
  const microsoft = !!i.clave?.tipo?.startsWith("microsoft");
  /** Vercel, AWS: Excubia se registra sola, sin cliente propio que poner. */
  const auto = !!i.clave?.tipo?.startsWith("registro-");
  const who = auto ? i.nombre.split(" ")[0] : microsoft ? "Microsoft" : "Google";
  const connected = !!i.cuenta && !i.faltaClave;
  /** Un token pegado antes de que este servicio se conectara con la cuenta: sigue valiendo. */
  const pasted = i.conClave && !i.cuenta;
  // Se puede volver a pulsar mientras espera (se cerró la pestaña…): solo cuenta el último intento.
  const attempt = useRef(0);
  const connect = async () => {
    const mine = ++attempt.current;
    setWaiting(true);
    const ok = await run("integration_signin", simple ? { id: i.id } : { id: i.id, clientId, clientSecret: secret });
    if (mine !== attempt.current) return;
    setWaiting(false);
    if (!ok) return;
    setClientId("");
    setSecret("");
    if (!i.activa) await run("integration_set", { id: i.id, on: true });
  };
  if (connected)
    return (
      <div className="flex items-center gap-3 text-xs">
        <span className="flex-1 text-muted-foreground">Conectada con <b className="text-foreground">{i.cuenta}</b>. El permiso se guarda en el almacén de credenciales de Windows.</span>
        <button className="font-semibold underline" onClick={() => void run("integration_signin", { id: i.id, disconnect: true })}>Desconectar</button>
      </div>
    );
  const input = "w-full border-2 border-foreground bg-background px-3 py-1.5 font-mono text-sm";
  return (
    <>
      <p className="text-xs text-muted-foreground">
        {i.cuenta ? <>{who} ya no acepta el permiso de <b>{i.cuenta}</b>{microsoft || auto ? "" : " (pasa a los 7 días si el proyecto está en modo de prueba)"}: vuelve a entrar. </> : null}
        {pasted ? <>Conectada con el token que pegaste; sigue funcionando con los permisos que le diste. Si entras con tu cuenta, la cuenta lo sustituye. <button className="font-semibold text-foreground underline" onClick={() => void run("integration_key", { id: i.id, key: null })}>Quitar el token</button> </> : null}
        {auto ? <>{i.clave!.para} Excubia no ve tu contraseña.</> : simple ? (
          <>Pulsa el botón, elige la cuenta de {i.nombre} que quieras y da el permiso en tu navegador.{" "}
            <button className="font-semibold text-foreground underline" onClick={() => setOwn(true)}>Usar mi propio cliente de {who}</button>
          </>
        ) : (
          <>
            {i.clave!.para}{" "}
            <button className="inline-flex items-center gap-1 font-semibold text-foreground underline" onClick={() => void openUrl(i.clave!.donde)}>
              {microsoft ? "Abrir Microsoft Entra" : "Abrir Google Cloud"} <ExternalLink className="size-3" />
            </button>
          </>
        )}
      </p>
      <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); void connect(); }}>
        {!simple && <>
        <input value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder={i.clave!.pista} aria-label={`ID de cliente de ${i.nombre}`} autoComplete="off" spellCheck={false} className={input} />
        {!microsoft && <input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="Secreto del cliente" aria-label={`Secreto del cliente de ${i.nombre}`} autoComplete="off" spellCheck={false} className={input} />}
        </>}
        <Button type="submit" disabled={(!simple && (!clientId.trim() || (!microsoft && !secret.trim())))}>
          <KeyRound /> {waiting ? `Volver a abrir ${who}` : `Entrar con ${who}`}
        </Button>
      </form>
      {waiting && <p role="status" className="text-xs text-muted-foreground">Esperando a {who}. Se abrió tu navegador: elige la cuenta y da el permiso. Tienes media hora; si cerraste la página, vuelve a abrirla con el botón.</p>}
    </>
  );
}

/** Entrar con la cuenta de ElevenLabs: Excubia prepara el programa oficial y abre el navegador. */
function VoiceSignIn({ onDone }: { onDone: (list: Integration[]) => void }) {
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState("");
  const enter = async () => {
    setError("");
    setWaiting(true);
    try {
      onDone(await invoke<Integration[]>("voice_signin"));
    } catch (e) {
      setError(String(e));
    }
    setWaiting(false);
  };
  return (
    <div className="space-y-2 pb-2 text-xs text-muted-foreground">
      <p>Pulsa el botón y autoriza en tu navegador; no hay que copiar nada. Excubia usa el programa oficial de ElevenLabs (9 MB, lo descarga la primera vez), que pide permisos amplios sobre tu cuenta; Excubia solo lo usa para oír y hablar.</p>
      <Button onClick={() => void enter()} disabled={waiting}><KeyRound /> {waiting ? "Esperando a ElevenLabs…" : "Entrar con ElevenLabs"}</Button>
      {waiting && <p>Se abrirá tu navegador. Tienes media hora.</p>}
      {error && <p role="alert" className="text-state-blocked">{error}</p>}
    </div>
  );
}

/** Todo lo de una integración (explicación, permisos, cuenta o clave): el contenido del panel. */
function Detail({ i, onChange }: { i: Integration; onChange: (list: Integration[]) => void }) {
  const [key, setKey] = useState("");
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState("");
  const run = async (cmd: string, args: Record<string, unknown>) => {
    setError("");
    try {
      onChange(await invoke<Integration[]>(cmd, args));
      return true;
    } catch (e) {
      setError(String(e)); // vacío: lo sustituyó otro intento
      return false;
    }
  };
  const saveKey = async () => {
    if (!(await run("integration_key", { id: i.id, key }))) return;
    setKey("");
    setEditing(false);
    if (!i.activa) await run("integration_set", { id: i.id, on: true });
  };
  const status = statusText(i);
  const askKey = i.clave && (editing || !i.conClave);

  return (
    <div className="space-y-4">
      <div className="flex items-start gap-3">
        <Tile i={i} />
        <div className="min-w-0 flex-1">
          <Dialog.Title className="text-lg font-bold">{i.nombre}</Dialog.Title>
          <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            {i.activa && <span className="flex items-center gap-1 font-semibold text-state-done"><Check className="size-3" /> Activa</span>}
            <span>{i.voz ? "Voz" : i.lectura && !i.cambios ? "Solo lectura" : "Pregunta antes de cambiar algo"}</span>
          </p>
        </div>
      </div>
      <Dialog.Description className="text-sm text-muted-foreground">{i.detalle}</Dialog.Description>
      {status && <p className={cn("text-sm", status.bad ? "font-semibold text-state-blocked" : "text-muted-foreground")}>{status.text}</p>}
      {i.activa ? (
        <Button variant="outline" onClick={() => void run("integration_set", { id: i.id, on: false })}>Desactivar</Button>
      ) : i.faltaClave ? null : (
        <Button onClick={() => void run("integration_set", { id: i.id, on: true })}>Activar</Button>
      )}

      {i.clave?.tipo ? (
        <div className="space-y-2 border-t pt-3"><SignIn i={i} run={run} /></div>
      ) : i.clave && (
        <div className="space-y-2 border-t pt-3">
          {askKey ? (
            <>
              {i.voz && <VoiceSignIn onDone={(list) => { onChange(list); setEditing(false); }} />}
              <p className="text-xs text-muted-foreground">
                {i.voz ? "O con una clave API, que solo tiene los permisos que tú marques. " : i.clave.necesaria ? "Necesita tu clave. " : "Clave opcional. "}
                {i.clave.para}{" "}
                <button className="inline-flex items-center gap-1 font-semibold text-foreground underline" onClick={() => void openUrl(i.clave!.donde)}>
                  Dónde la consigo <ExternalLink className="size-3" />
                </button>
              </p>
              <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); void saveKey(); }}>
                <input
                  type="password"
                  value={key}
                  onChange={(e) => setKey(e.target.value)}
                  placeholder={i.clave.pista}
                  aria-label={`Clave de ${i.nombre}`}
                  autoComplete="off"
                  spellCheck={false}
                  className="w-full border-2 border-foreground bg-background px-3 py-1.5 font-mono text-sm"
                />
                <Button type="submit" disabled={!key.trim()}>
                  <KeyRound /> {i.activa || !i.clave.necesaria ? "Guardar" : "Guardar y activar"}
                </Button>
                {editing && <Button type="button" variant="ghost" onClick={() => { setEditing(false); setKey(""); }}>Cancelar</Button>}
              </form>
            </>
          ) : (
            <div className="flex items-center gap-3 text-xs">
              <span className="flex-1 text-muted-foreground">{i.cuenta ? "Conectada con tu cuenta. La sesión se guarda en el almacén de credenciales de Windows." : "Clave guardada en el almacén de credenciales de Windows."}</span>
              <button className="font-semibold underline" onClick={() => setEditing(true)}>Cambiar</button>
              <button className="font-semibold underline" onClick={() => void run("integration_key", { id: i.id, key: null })}>Quitar</button>
            </div>
          )}
        </div>
      )}
      {i.voz && i.activa && i.conClave && !editing && <div className="border-t pt-3"><VoicePicker /></div>}
      {i.clave && !i.conClave && <p className="text-xs text-muted-foreground">Lo que pongas se guarda en el almacén de credenciales de Windows y solo se envía a {i.nombre}.</p>}
      {error && <p className="border-l-4 border-destructive px-3 text-xs">{error}</p>}
    </div>
  );
}

function Tile({ i }: { i: Integration }) {
  const Icon = ICONS[i.id];
  return <span aria-hidden className="grid size-9 shrink-0 place-items-center bg-muted text-sm font-bold">{Icon ? <Icon className="size-5" /> : initials(i.nombre)}</span>;
}

/** Cuántas se dibujan de una vez al explorar: con cientos en el catálogo, el resto sale con «Ver más». */
const PAGE = 60;

// Servicios que Alfred puede consultar: catálogo revisado (servidores oficiales), la persona activa y pone su clave.
export function Integrations() {
  const [list, setList] = useState<Integration[]>(known);
  const [engine, setEngine] = useState("claude");
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<string>();
  const [openId, setOpenId] = useState<string>();
  const [limit, setLimit] = useState(PAGE);
  useEffect(() => {
    loadIntegrations().then(setList).catch((e) => setError(String(e)));
    invoke<string>("agent_engine", { engine: null }).then(setEngine).catch(() => undefined);
  }, []);
  const { connected, explore } = split(list, query, category);
  const categories = [...new Set(list.map((i) => i.categoria))];
  const opened = list.find((i) => i.id === openId);

  return (
    <section className="flex-1 overflow-y-auto px-6 py-5">
      <div className="mx-auto max-w-3xl space-y-5">
        <div className="space-y-1">
          <h2 className="comic-title text-lg">Integraciones</h2>
          <p className="text-sm text-muted-foreground">Alfred siempre te pregunta antes de cambiar algo en tus cuentas.</p>
        </div>
        {engineNote(engine) && <p className="border-l-4 border-state-blocked bg-card px-4 py-2 text-sm">{engineNote(engine)}</p>}
        {error && <p className="border-l-4 border-destructive bg-card px-4 py-2 text-sm">{error}</p>}

        <div className="space-y-3">
          <label className="flex items-center gap-2 border-2 border-border bg-card px-3 focus-within:border-foreground">
            <Search className="size-4 text-muted-foreground" />
            <input value={query} onChange={(e) => { setQuery(e.target.value); setLimit(PAGE); }} placeholder="Buscar" aria-label="Buscar una integración" spellCheck={false}
              className="min-w-0 flex-1 bg-transparent py-2 text-sm outline-none" />
          </label>
          <div className="flex flex-wrap gap-2">
            {[undefined, ...categories].map((c) => (
              <button key={c ?? ""} aria-pressed={category === c} onClick={() => { setCategory(c); setLimit(PAGE); }}
                className={cn("border px-2.5 py-1 text-xs font-semibold", category === c ? "border-foreground bg-muted" : "text-muted-foreground hover:text-foreground")}>{c ?? "Todas"}</button>
            ))}
          </div>
        </div>

        {connected.length > 0 && (
          <div className="space-y-2">
            <h3 className="text-xs font-semibold text-muted-foreground">Conectadas · {connected.length}</h3>
            <ul className="divide-y border bg-card">
              {connected.map((i) => {
                const bad = statusText(i)?.bad;
                return (
                  <li key={i.id}>
                    <button onClick={() => setOpenId(i.id)} className="flex w-full items-center gap-3 px-3 py-1.5 text-left hover:bg-muted">
                      <Tile i={i} />
                      <span className="shrink-0 text-sm font-semibold">{i.nombre}</span>
                      <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{i.que}</span>
                      {bad ? <span className="text-xs font-semibold text-state-blocked underline">Arreglar</span>
                        : <span role="img" aria-label="Activa" title="Activa" className="size-2 shrink-0 rounded-full bg-state-done" />}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        {explore.length > 0 && (
          <div className="space-y-2">
            <h3 className="text-xs font-semibold text-muted-foreground">Explorar · {explore.length}</h3>
            <ul className="grid gap-2 sm:grid-cols-2">
              {explore.slice(0, limit).map((i) => (
                <li key={i.id}>
                  <button onClick={() => setOpenId(i.id)} className="flex h-full w-full items-center gap-3 border bg-card p-3 text-left hover:bg-muted">
                    <Tile i={i} />
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-semibold">{i.nombre}</span>
                      <span className="line-clamp-2 text-xs text-muted-foreground">{i.que}</span>
                    </span>
                    <span className="text-xs font-semibold underline">Conectar</span>
                  </button>
                </li>
              ))}
            </ul>
            {explore.length > limit && <Button variant="outline" onClick={() => setLimit((n) => n + PAGE)}>Ver más</Button>}
          </div>
        )}
        {list.length > 0 && connected.length + explore.length === 0 && <p className="text-sm text-muted-foreground">No hay ninguna integración con eso.</p>}
      </div>

      <Dialog.Root open={!!opened} onOpenChange={(o) => { if (!o) setOpenId(undefined); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-40 bg-black/50" />
          <Dialog.Content className="fixed inset-y-0 right-0 z-50 w-full max-w-md overflow-y-auto border-l-2 border-foreground bg-card p-5 text-foreground outline-none">
            <Dialog.Close aria-label="Cerrar" title="Cerrar" className="absolute top-4 right-4 p-1 text-muted-foreground hover:text-foreground"><X className="size-4" /></Dialog.Close>
            {opened && <Detail key={opened.id} i={opened} onChange={(l) => setList(remember(l))} />}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </section>
  );
}
