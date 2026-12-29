import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ConnectClaude } from "@/components/ConnectClaude";
import { cn } from "@/lib/utils";

export interface Account { id: string; service: string; name: string; label: string; active: boolean }
interface EngineStatus { accounts?: Account[]; engine: string; installed: boolean; managed?: boolean; connected: boolean; installable: boolean; version?: string }

const INFO: Record<string, { name: string; account: string }> = {
  claude: { name: "Claude", account: "con tu cuenta de Claude (Pro o Max) o una clave de API" },
  chatgpt: { name: "ChatGPT", account: "con tu cuenta de ChatGPT (Plus o Pro), por Codex" },
  opencode: { name: "Opencode", account: "con la clave de un proveedor (NVIDIA, OpenRouter, Groq…) o tu cuenta de OpenCode" },
  antigravity: { name: "Antigravity", account: "con tu cuenta de Google" },
};
// Proveedores de Opencode que funcionan con una clave (su id en Opencode).
const PROVIDERS = [
  { id: "nvidia", name: "NVIDIA NIM" },
  { id: "openrouter", name: "OpenRouter" },
  { id: "groq", name: "Groq" },
  { id: "deepseek", name: "DeepSeek" },
  { id: "google", name: "Google (Gemini)" },
  { id: "openai", name: "OpenAI (clave de API)" },
  { id: "mistral", name: "Mistral" },
];

/** La cuenta de OpenCode en uso: entrar con otra la añade y la deja activa, así que cambia al terminar. */
const inUse = (l: EngineStatus[] | null) => l?.find((x) => x.engine === "opencode")?.accounts?.find((a) => a.service === "opencode" && a.active)?.id;

/** Opencode llama «Personal» a cualquier cuenta: si dos se llaman igual, van numeradas (siempre con el mismo número). */
export function accountLabel(a: Account, all: Account[]): string {
  const same = all.filter((b) => b.service === a.service && b.label === a.label).map((b) => b.id).sort();
  return same.length > 1 ? `${a.name}: ${a.label} (${same.indexOf(a.id) + 1})` : `${a.name}: ${a.label}`;
}

/** Los motores de Alfred: instalar, conectar la cuenta y elegir cuál usar, sin consola. Con `only`, solo ese. */
export function Engines({ only, onReady }: { only?: string; onReady?: () => void }) {
  const [list, setList] = useState<EngineStatus[] | null>(null);
  const [current, setCurrent] = useState("claude");
  const [installing, setInstalling] = useState<Record<string, number>>({});
  const [waiting, setWaiting] = useState<string | null>(null);
  const [switching, setSwitching] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState<Record<string, string>>({});
  const poll = useRef<number | undefined>(undefined);

  const refresh = useCallback(async () => {
    const l = await invoke<EngineStatus[]>("engines_status").catch(() => null);
    if (l) setList(l);
    return l;
  }, []);

  useEffect(() => {
    void refresh();
    invoke<string>("agent_engine", { engine: null }).then(setCurrent).catch(() => undefined);
    const un = listen<{ engine: string; percent: number }>("engine_install", (e) => setInstalling((s) => ({ ...s, [e.payload.engine]: e.payload.percent })));
    return () => {
      void un.then((f) => f());
      window.clearInterval(poll.current);
    };
  }, [refresh]);

  const fail = (engine: string, err: unknown) => setError((s) => ({ ...s, [engine]: String(err) }));

  const install = async (engine: string) => {
    setError((s) => ({ ...s, [engine]: "" }));
    setInstalling((s) => ({ ...s, [engine]: 0 }));
    try {
      await invoke("engine_install", { engine });
    } catch (e) {
      fail(engine, e);
    } finally {
      setInstalling((s) => {
        const { [engine]: _, ...rest } = s;
        return rest;
      });
      void refresh();
    }
  };

  // El inicio de sesión ocurre en el navegador: se comprueba cada pocos segundos hasta que queda conectado.
  const connect = async (engine: string) => {
    setError((s) => ({ ...s, [engine]: "" }));
    const before = engine === "opencode" ? inUse(list) : undefined;
    const entered = (l: EngineStatus[] | null) => l?.find((x) => x.engine === engine)?.connected === true && (engine !== "opencode" || inUse(l) !== before);
    try {
      await invoke("engine_login", { engine });
    } catch (e) {
      return fail(engine, e);
    }
    setWaiting(engine);
    window.clearInterval(poll.current);
    const until = Date.now() + 5 * 60_000;
    poll.current = window.setInterval(async () => {
      const l = await refresh();
      if (entered(l) || Date.now() > until) {
        window.clearInterval(poll.current);
        setWaiting(null);
        if (entered(l)) {
          setSwitching(null);
          renew(engine);
          void ready(engine);
        }
      }
    }, 3000);
  };

  const pick = async (a: Account) => {
    setError((s) => ({ ...s, opencode: "" }));
    setLeaving(true);
    try {
      await invoke("opencode_switch", { service: a.service, id: a.id });
      setSwitching(null);
      renew("opencode");
      await refresh();
    } catch (e) {
      fail("opencode", e);
    } finally {
      setLeaving(false);
    }
  };

  // Otra cuenta: primero se cierra la de ahora, así «conectado» solo puede ser la nueva.
  const change = async (engine: string) => {
    setError((s) => ({ ...s, [engine]: "" }));
    setLeaving(true);
    try {
      await invoke("engine_logout", { engine });
    } catch (e) {
      return fail(engine, e);
    } finally {
      setLeaving(false);
    }
    setSwitching(null);
    await refresh();
    await connect(engine);
  };

  // Cuenta o clave nueva: el motor se reinicia al quedar libre y vuelve a listar sus modelos.
  const renew = (engine: string) => {
    if (engine === "claude") return;
    // En este orden: las órdenes ya no comparten hilo y podrían cruzarse.
    void invoke("agent_send", { message: { type: "engine_refresh", engine } })
      .then(() => invoke("agent_send", { message: { type: "list_models", engine } }))
      .catch(() => undefined);
  };

  // Un motor quedó conectado: si el que está en uso no tiene cuenta, Alfred pasa a usar este (si no, el usuario nuevo
  // conecta Opencode y Alfred sigue intentándolo con Claude sin sesión).
  const ready = async (engine: string) => {
    const l = await refresh();
    if (engine !== current && !l?.find((x) => x.engine === current)?.connected) await use(engine);
    onReady?.();
  };

  const use = async (engine: string) => {
    const e = await invoke<string>("agent_engine", { engine }).catch(() => current);
    setCurrent(e);
    if (e !== "claude") void invoke("agent_send", { message: { type: "list_models", engine: e } }).catch(() => undefined);
  };

  if (!list) return <p className="text-sm text-muted-foreground">Comprobando los motores…</p>;
  // «current»: solo el motor elegido (la tarjeta que sale en la conversación cuando falta algo).
  const shown = only ? list.filter((e) => e.engine === (only === "current" ? current : only)) : list;

  return (
    <div className="grid gap-3 md:grid-cols-2">
      {shown.map((e) => {
        const info = INFO[e.engine];
        const pct = installing[e.engine];
        const state = e.connected ? "Conectado" : e.installed ? "Instalado, falta conectar la cuenta" : e.engine === "claude" ? "Preparándose…" : "No instalado";
        return (
          <div key={e.engine} className={cn("space-y-2 border-2 bg-card p-4", current === e.engine ? "border-[var(--accent-text)]" : "border-border")}>
            <div className="flex items-baseline justify-between gap-2">
              <p className="comic-title text-base">{info.name}</p>
              <span className={cn("text-xs font-semibold", e.connected ? "text-[var(--state-done,#4ade80)]" : "text-muted-foreground")}>
                {e.connected ? "✓ " : ""}{state}
              </span>
            </div>
            <p className="text-xs text-muted-foreground">Alfred trabaja {info.account}.</p>

            {!e.installed && e.installable && (
              pct !== undefined ? (
                <div>
                  <p className="text-xs">Instalando {info.name}… {pct}%</p>
                  <div className="mt-1 h-2 bg-muted"><div className="h-2 bg-primary transition-all" style={{ width: `${pct}%` }} /></div>
                </div>
              ) : (
                <button onClick={() => void install(e.engine)} className="border-2 border-foreground px-3 py-1 text-xs font-semibold hover:bg-muted">
                  Instalar {info.name}{e.version ? ` (${e.version})` : ""}
                </button>
              )
            )}
            {!e.installed && e.engine === "antigravity" && (
              <div className="space-y-1">
                <button onClick={() => void openUrl("https://antigravity.google/download")} className="border-2 border-foreground px-3 py-1 text-xs font-semibold hover:bg-muted">
                  Descargar Antigravity
                </button>
                <p className="text-xs text-muted-foreground">Se instala con su propio instalador; al terminar, vuelve aquí y pulsa «Comprobar».</p>
              </div>
            )}

            {e.engine === "claude" && !e.installed && <p className="text-xs">Excubia está descargando el motor de Claude (unos 300 MB); esto se actualiza solo.</p>}
            {e.engine === "claude" && e.installed && !e.connected && <ConnectClaude onConnected={() => void ready("claude")} />}
            {e.engine !== "claude" && e.installed && !e.connected && (
              waiting === e.engine ? (
                <p className="text-xs">Termina de entrar en el navegador; esto se actualiza solo…</p>
              ) : (
                <button onClick={() => void connect(e.engine)} className="border-2 border-foreground px-3 py-1 text-xs font-semibold hover:bg-muted">
                  {e.engine === "opencode" ? "Entrar con mi cuenta de OpenCode" : "Conectar mi cuenta"}
                </button>
              )
            )}
            {e.engine === "opencode" && e.installed && <KeyForm providers={PROVIDERS} onSaved={() => { renew("opencode"); void ready("opencode"); }} />}
            {e.engine === "chatgpt" && e.installed && !e.connected && (
              <KeyForm providers={[{ id: "openai-codex", name: "OpenAI (clave de API)" }]} title="O con una clave de API de OpenAI" onSaved={() => { renew("chatgpt"); void ready("chatgpt"); }} />
            )}

            {switching === e.engine && e.connected && (e.engine === "claude" ? (
              <div className="space-y-2">
                <p className="text-xs">La cuenta nueva sustituye a la de ahora al pulsar Guardar. Lo que Alfred tenga en marcha en ese momento se corta.</p>
                <ConnectClaude onConnected={() => { setSwitching(null); void ready("claude"); }} />
              </div>
            ) : e.engine === "opencode" ? (
              <div className="space-y-2 border-l-2 border-[var(--accent-text)] pl-3 text-xs">
                {(e.accounts ?? []).some((a) => !a.active) && (
                  <>
                    <p>Cuentas y claves guardadas. Pulsa una para usarla:</p>
                    <ul className="space-y-1">
                      {(e.accounts ?? []).filter((a) => e.accounts!.filter((b) => b.service === a.service).length > 1).map((a) => (
                        <li key={a.id}>
                          {a.active ? <span className="font-semibold">✓ {accountLabel(a, e.accounts!)}, en uso</span> : (
                            <button disabled={leaving} onClick={() => void pick(a)} className="underline disabled:opacity-60">{accountLabel(a, e.accounts!)}</button>
                          )}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
                <p>Se abre el navegador para entrar con otra cuenta de OpenCode. La de ahora queda guardada. Si ahí sale la cuenta de siempre, cierra esa sesión en la página. Para otra clave de un proveedor, pégala arriba.</p>
                {waiting === "opencode" ? <p>Termina de entrar en el navegador; esto se actualiza solo…</p> : (
                  <button disabled={leaving} onClick={() => void connect("opencode")} className="border-2 border-foreground px-3 py-1 font-semibold hover:bg-muted disabled:opacity-60">Entrar con otra cuenta de OpenCode</button>
                )}
              </div>
            ) : (
              <div className="space-y-2 border-l-2 border-[var(--accent-text)] pl-3 text-xs">
                <p>
                  Se cierra la sesión de {info.name} en este PC{e.engine === "chatgpt" ? ", también para Codex fuera de Excubia" : ""}, y se abre el navegador para entrar con otra. Si ahí sale
                  la cuenta de siempre, elige otra o cierra esa sesión en la página.
                </p>
                <p>Lo que estuviera esperando cuota sigue solo en cuanto entres.</p>
                <button disabled={leaving} onClick={() => void change(e.engine)} className="border-2 border-foreground px-3 py-1 font-semibold hover:bg-muted disabled:opacity-60">
                  {leaving ? "Cerrando la sesión…" : "Salir y entrar con otra"}
                </button>
              </div>
            ))}

            <div className="flex items-center gap-3 pt-1">
              {e.connected && current !== e.engine && (
                <button onClick={() => void use(e.engine)} className="text-xs font-semibold underline">Usar en las conversaciones nuevas</button>
              )}
              {current === e.engine && <span className="text-xs font-semibold">Motor en uso</span>}
              {e.connected && (
                <button disabled={leaving} onClick={() => setSwitching(switching === e.engine ? null : e.engine)} className="text-xs font-semibold underline">
                  {switching === e.engine ? "Cancelar" : "Cambiar de cuenta"}
                </button>
              )}
              <button onClick={() => void refresh()} className="text-xs text-muted-foreground underline">Comprobar</button>
            </div>
            {error[e.engine] && <p className="text-xs text-destructive">{error[e.engine]}</p>}
          </div>
        );
      })}
    </div>
  );
}

/** Prefijos fijos de las claves (igual que en engines.rs) para avisar antes de guardar. */
const KEY_PREFIX: Record<string, string> = { nvidia: "nvapi-", openai: "sk-", "openai-codex": "sk-", openrouter: "sk-or-", groq: "gsk_" };

/** Qué le pasa a lo pegado, si no parece una clave (otro texto del portapapeles, un trozo, un salto de línea). */
export function keyProblem(provider: string, raw: string): string {
  const key = raw.trim();
  if (!key) return "";
  if (/[^\x21-\x7e]/.test(key) || key.length > 400) return `Eso no parece una clave: son ${key.length} caracteres con espacios o saltos de línea. ¿Pegaste otro texto?`;
  const p = KEY_PREFIX[provider];
  if (p && !key.startsWith(p)) return `Las claves de este proveedor empiezan por «${p}» y esta no.`;
  if (key.length < 8) return "Esa clave es demasiado corta.";
  return "";
}

/** Conectar con una clave de API: a la vista (no escondida), con «Otro proveedor» para cualquiera que el motor conozca. */
function KeyForm({ providers, title = "Con la clave de un proveedor", onSaved }: { providers: Array<{ id: string; name: string }>; title?: string; onSaved: () => void }) {
  const [provider, setProvider] = useState(providers[0].id);
  const [other, setOther] = useState("");
  const [key, setKey] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [show, setShow] = useState(false);
  const problem = keyProblem(provider, key);
  const save = async () => {
    setBusy(true);
    setMsg("");
    try {
      await invoke("opencode_key", { provider: provider === "otro" ? other.trim() : provider, key });
      setKey("");
      setMsg("Clave guardada.");
      onSaved();
    } catch (e) {
      setMsg(String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="text-xs">
      <p className="font-semibold">{title}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {providers.length > 1 && (
          <select value={provider} onChange={(e) => setProvider(e.target.value)} className="border bg-background px-2 py-1">
            {providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            <option value="otro">Otro proveedor…</option>
          </select>
        )}
        {provider === "otro" && (
          <input value={other} onChange={(e) => setOther(e.target.value)} placeholder="id del proveedor (p. ej. together)"
            className="w-44 border bg-background px-2 py-1 font-mono outline-none focus:border-primary" />
        )}
        <input type={show ? "text" : "password"} value={key} onChange={(e) => setKey(e.target.value)} placeholder="Pega aquí tu clave"
          className="min-w-40 flex-1 border bg-background px-2 py-1 font-mono outline-none focus:border-primary" />
        <button type="button" onClick={() => setShow(!show)} className="border px-2 py-1 hover:bg-muted">{show ? "Ocultar" : "Mostrar"}</button>
        <button onClick={() => void save()} disabled={busy || !key.trim() || !!problem || (provider === "otro" && !other.trim())} className="border-2 border-foreground px-3 py-1 font-semibold hover:bg-muted disabled:opacity-50">Guardar</button>
      </div>
      {problem && <p className="mt-1 text-destructive">{problem}</p>}
      <p className="mt-1 text-muted-foreground">Se guarda en el propio motor, no en Excubia.</p>
      {msg && <p className="mt-1">{msg}</p>}
    </div>
  );
}
