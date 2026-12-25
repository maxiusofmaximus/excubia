import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Check, ExternalLink, KeyRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { speakText, VOICE_CHANGED } from "@/lib/speech";

export interface Integration {
  id: string;
  nombre: string;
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

/** Cómo fue la última vez que Alfred la usó, en palabras de la persona (nada si todavía no se sabe). */
export function statusText(i: Pick<Integration, "activa" | "faltaClave" | "estado">): { text: string; bad: boolean } | undefined {
  if (!i.activa) return undefined;
  if (i.faltaClave) return { text: "Falta tu clave: sin ella Alfred no puede usarla.", bad: true };
  if (i.estado === "connected") return { text: "Conectada en el último mensaje.", bad: false };
  if (i.estado === "failed") return { text: "No se pudo conectar en el último mensaje. Revisa la clave o vuelve a intentarlo más tarde.", bad: true };
  if (i.estado === "needs-auth") return { text: "El servicio no aceptó la clave. Pon una nueva.", bad: true };
  return undefined;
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
  const connect = async () => {
    setWaiting(true);
    const ok = await run("integration_signin", simple ? { id: i.id } : { id: i.id, clientId, clientSecret: secret });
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
  const input = "min-w-0 flex-1 border-2 border-foreground bg-background px-3 py-1.5 font-mono text-sm";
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
        <Button type="submit" disabled={waiting || (!simple && (!clientId.trim() || (!microsoft && !secret.trim())))}>
          <KeyRound /> {waiting ? `Esperando a ${who}…` : `Entrar con ${who}`}
        </Button>
      </form>
      {waiting && <p className="text-xs text-muted-foreground">Se abrió tu navegador: elige la cuenta y da el permiso. Tienes diez minutos.</p>}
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
      {waiting && <p>Se abrirá tu navegador. Tienes diez minutos.</p>}
      {error && <p role="alert" className="text-state-blocked">{error}</p>}
    </div>
  );
}

/** Con qué voz lee Alfred. Al cargar comprueba también que la clave sirve. */
function VoicePicker() {
  const [voices, setVoices] = useState<{ id: string; nombre: string }[]>();
  const [chosen, setChosen] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    invoke<{ voces: { id: string; nombre: string }[]; elegida: string }>("voice_list")
      .then((v) => {
        setVoices(v.voces);
        setChosen(v.elegida);
      })
      .catch((e) => setError(String(e)));
  }, []);
  const attempt = (work: Promise<unknown>) => {
    setError("");
    work.catch((e) => setError(String(e instanceof Error ? e.message : e)));
  };
  return (
    <div className="space-y-2 border-t pt-3 text-xs">
      {voices ? (
        <div className="flex flex-wrap items-center gap-3">
          <label htmlFor="voz" className="font-semibold">Voz de Alfred</label>
          <select id="voz" value={chosen} className="min-w-0 border-2 border-foreground bg-background px-2 py-1 text-sm"
            onChange={(e) => { setChosen(e.target.value); attempt(invoke("voice_choose", { id: e.target.value })); }}>
            {!voices.some((v) => v.id === chosen) && <option value={chosen}>La de siempre</option>}
            {voices.map((v) => <option key={v.id} value={v.id}>{v.nombre}</option>)}
          </select>
          <button className="font-semibold underline" onClick={() => attempt(speakText("Hola, soy Alfred. Así sonarán mis respuestas."))}>Probar</button>
        </div>
      ) : !error && <p className="text-muted-foreground">Comprobando la clave…</p>}
      {error && <p role="alert" className="text-state-blocked">{error}</p>}
    </div>
  );
}

function Card({ i, onChange }: { i: Integration; onChange: (list: Integration[]) => void }) {
  const [key, setKey] = useState("");
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState("");
  const run = async (cmd: string, args: Record<string, unknown>) => {
    setError("");
    try {
      onChange(await invoke<Integration[]>(cmd, args));
      window.dispatchEvent(new Event(VOICE_CHANGED));
      return true;
    } catch (e) {
      setError(String(e));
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
    <div className={cn("space-y-3 border-2 bg-card p-5", i.activa ? "border-foreground shadow-[var(--comic-shadow)]" : "border-border")}>
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-base font-bold">{i.nombre}</h3>
            <span className="border px-1.5 text-[11px] font-semibold text-muted-foreground">{i.voz ? "Voz" : i.lectura && !i.cambios ? "Solo lectura" : "Pregunta antes de cambiar algo"}</span>
            {i.activa && <span className="flex items-center gap-1 text-xs font-semibold text-state-done"><Check className="size-3" /> Activa</span>}
          </div>
          <p className="text-sm">{i.que}</p>
          <p className="text-sm text-muted-foreground">{i.detalle}</p>
        </div>
        {i.activa ? (
          <Button variant="outline" onClick={() => void run("integration_set", { id: i.id, on: false })}>Desactivar</Button>
        ) : i.faltaClave ? null : (
          <Button onClick={() => void run("integration_set", { id: i.id, on: true })}>Activar</Button>
        )}
      </div>

      {i.clave?.tipo ? (
        <div className="space-y-2 border-t pt-3"><SignIn i={i} run={run} /></div>
      ) : i.clave && (
        <div className="space-y-2 border-t pt-3">
          {askKey ? (
            <>
              {i.voz && <VoiceSignIn onDone={(list) => { onChange(list); window.dispatchEvent(new Event(VOICE_CHANGED)); setEditing(false); }} />}
              <p className="text-xs text-muted-foreground">
                {i.voz ? "O con una clave API, que solo tiene los permisos que tú marques. " : i.clave.necesaria ? "Necesita tu clave. " : "Clave opcional. "}
                {i.clave.para}{" "}
                <button className="inline-flex items-center gap-1 font-semibold text-foreground underline" onClick={() => void openUrl(i.clave!.donde)}>
                  Dónde la consigo <ExternalLink className="size-3" />
                </button>
              </p>
              <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void saveKey(); }}>
                <input
                  type="password"
                  value={key}
                  onChange={(e) => setKey(e.target.value)}
                  placeholder={i.clave.pista}
                  aria-label={`Clave de ${i.nombre}`}
                  autoComplete="off"
                  spellCheck={false}
                  className="min-w-0 flex-1 border-2 border-foreground bg-background px-3 py-1.5 font-mono text-sm"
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
      {i.voz && i.activa && i.conClave && !editing && <VoicePicker />}
      {status && <p className={cn("text-xs", status.bad ? "text-state-blocked" : "text-muted-foreground")}>{status.text}</p>}
      {error && <p className="border-l-4 border-destructive px-3 text-xs">{error}</p>}
    </div>
  );
}

// Servicios que Alfred puede consultar: catálogo revisado (servidores oficiales), la persona activa y pone su clave.
export function Integrations() {
  const [list, setList] = useState<Integration[]>([]);
  const [engine, setEngine] = useState("claude");
  const [error, setError] = useState("");
  useEffect(() => {
    invoke<Integration[]>("integrations").then(setList).catch((e) => setError(String(e)));
    invoke<string>("agent_engine", { engine: null }).then(setEngine).catch(() => undefined);
  }, []);

  return (
    <section className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
      <div className="mx-auto max-w-3xl space-y-5">
        <h2 className="comic-title text-lg">Integraciones</h2>
        <p className="text-sm text-muted-foreground">
          Servicios que Alfred puede consultar por ti. Usan el servidor oficial de cada proveedor y tu propia cuenta; tus claves se
          guardan en el almacén de credenciales de Windows y no salen de este PC salvo hacia ese servicio. Si una herramienta puede
          crear o cambiar algo, Alfred te pregunta antes.
        </p>
        {engineNote(engine) && <p className="border-l-4 border-state-blocked bg-card px-4 py-2 text-sm">{engineNote(engine)}</p>}
        {error && <p className="border-l-4 border-destructive bg-card px-4 py-2 text-sm">{error}</p>}
        {list.map((i) => <Card key={i.id} i={i} onChange={setList} />)}
      </div>
    </section>
  );
}
