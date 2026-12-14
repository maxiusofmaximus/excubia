import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ConnectClaude } from "@/components/ConnectClaude";
import { cn } from "@/lib/utils";

interface EngineStatus { engine: string; installed: boolean; managed?: boolean; connected: boolean; installable: boolean; version?: string }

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

/** Los motores de Alfred: instalar, conectar la cuenta y elegir cuál usar, sin consola. Con `only`, solo ese. */
export function Engines({ only, onReady }: { only?: string; onReady?: () => void }) {
  const [list, setList] = useState<EngineStatus[] | null>(null);
  const [current, setCurrent] = useState("claude");
  const [installing, setInstalling] = useState<Record<string, number>>({});
  const [waiting, setWaiting] = useState<string | null>(null);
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
      if (l?.find((x) => x.engine === engine)?.connected || Date.now() > until) {
        window.clearInterval(poll.current);
        setWaiting(null);
        if (l?.find((x) => x.engine === engine)?.connected) onReady?.();
      }
    }, 3000);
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
        const state = e.connected ? "Conectado" : e.installed ? "Instalado, falta conectar la cuenta" : "No instalado";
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

            {e.engine === "claude" && !e.connected && <ConnectClaude onConnected={() => { void refresh(); onReady?.(); }} />}
            {e.engine !== "claude" && e.installed && !e.connected && (
              waiting === e.engine ? (
                <p className="text-xs">Termina de entrar en el navegador; esto se actualiza solo…</p>
              ) : (
                <button onClick={() => void connect(e.engine)} className="border-2 border-foreground px-3 py-1 text-xs font-semibold hover:bg-muted">
                  {e.engine === "opencode" ? "Entrar con mi cuenta de OpenCode" : "Conectar mi cuenta"}
                </button>
              )
            )}
            {e.engine === "opencode" && e.installed && <OpencodeKey onSaved={() => { void refresh(); onReady?.(); }} />}

            <div className="flex items-center gap-3 pt-1">
              {e.connected && current !== e.engine && (
                <button onClick={() => void use(e.engine)} className="text-xs font-semibold underline">Usar este motor</button>
              )}
              {current === e.engine && <span className="text-xs font-semibold">Motor en uso</span>}
              <button onClick={() => void refresh()} className="text-xs text-muted-foreground underline">Comprobar</button>
            </div>
            {error[e.engine] && <p className="text-xs text-destructive">{error[e.engine]}</p>}
          </div>
        );
      })}
    </div>
  );
}

function OpencodeKey({ onSaved }: { onSaved: () => void }) {
  const [provider, setProvider] = useState("nvidia");
  const [key, setKey] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    setMsg("");
    try {
      await invoke("opencode_key", { provider, key });
      setKey("");
      setMsg("Clave guardada en Opencode.");
      onSaved();
    } catch (e) {
      setMsg(String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className="text-xs">
      <summary className="cursor-pointer font-semibold">Usar la clave de un proveedor</summary>
      <div className="mt-2 flex flex-wrap gap-2">
        <select value={provider} onChange={(e) => setProvider(e.target.value)} className="border bg-background px-2 py-1">
          {PROVIDERS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <input type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder="Pega aquí tu clave"
          className="min-w-40 flex-1 border bg-background px-2 py-1 font-mono outline-none focus:border-primary" />
        <button onClick={() => void save()} disabled={busy || key.trim().length < 8} className="border-2 border-foreground px-3 py-1 font-semibold hover:bg-muted disabled:opacity-50">Guardar</button>
      </div>
      <p className="mt-1 text-muted-foreground">Se guarda en Opencode, no en Excubia.</p>
      {msg && <p className="mt-1">{msg}</p>}
    </details>
  );
}
