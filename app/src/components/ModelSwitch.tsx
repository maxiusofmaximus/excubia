import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { EngineModels } from "@/lib/session";

// Motor de Alfred (Claude u Opencode) y su modelo. Claude: Sonnet por defecto (más barato) u Opus.
// Opencode: los modelos que él mismo lista (aparecen tras el primer mensaje); el elegido se recuerda por motor.
const KEY = (engine: string) => `excubia.modelo.${engine}`;
const ENGINE_LABEL: Record<string, string> = { claude: "Claude", opencode: "Opencode", antigravity: "Antigravity", chatgpt: "ChatGPT" };

export function ModelSwitch({ models }: { models?: EngineModels }) {
  const [engine, setEngine] = useState("claude");
  const [model, setModel] = useState("sonnet");
  useEffect(() => {
    invoke<string>("agent_engine", { engine: null })
      .then((e) => {
        setEngine(e);
        if (e !== "claude") void invoke("agent_send", { message: { type: "list_models", engine: e } }).catch(() => undefined);
      })
      .catch(() => undefined);
    invoke<string>("agent_model", { model: null }).then(setModel).catch(() => undefined);
  }, []);

  const chooseModel = (m: string) => {
    localStorage.setItem(KEY(engine), m);
    invoke<string>("agent_model", { model: m }).then(setModel).catch(() => undefined);
  };
  const toggleEngine = async () => {
    const order = ["claude", "opencode", "antigravity", "chatgpt"];
    const next = order[(order.indexOf(engine) + 1) % order.length];
    const e = await invoke<string>("agent_engine", { engine: next }).catch(() => engine);
    setEngine(e);
    if (e !== "claude") void invoke("agent_send", { message: { type: "list_models", engine: e } }).catch(() => undefined);
    const remembered = localStorage.getItem(KEY(e)) ?? (e === "claude" ? "sonnet" : "");
    if (remembered) chooseModel(remembered);
  };

  const engineModels = models?.engine === engine ? models : undefined;
  return (
    <div className="flex items-center gap-1">
      <button onClick={() => void toggleEngine()} title="Motor de Alfred: Claude, Opencode, Antigravity o ChatGPT (pulsa para cambiar)"
        className="border px-2 py-1 font-mono text-xs text-muted-foreground hover:text-foreground">
        {ENGINE_LABEL[engine] ?? "Claude"}
      </button>
      {engine === "claude" ? (
        <button onClick={() => chooseModel(model === "opus" ? "sonnet" : "opus")} title="Modelo: Sonnet (rápido y barato) u Opus (trabajos grandes)"
          className="border px-2 py-1 font-mono text-xs text-muted-foreground hover:text-foreground">
          {model === "opus" ? "Opus" : "Sonnet"}
        </button>
      ) : engineModels?.options.length ? (
        <select value={engineModels.options.some((o) => o.value === model) ? model : engineModels.current ?? ""} onChange={(e) => chooseModel(e.target.value)}
          title={`Modelo de ${ENGINE_LABEL[engine]}`} className="max-w-48 border bg-background px-1 py-1 font-mono text-xs text-muted-foreground">
          {engineModels.options.map((o) => <option key={o.value} value={o.value}>{o.name}</option>)}
        </select>
      ) : engineModels ? (
        <span className="px-1 font-mono text-xs text-muted-foreground" title="Conéctalo en Ajustes › Motores">sin conectar</span>
      ) : (
        <span className="px-1 font-mono text-xs text-muted-foreground">cargando modelos…</span>
      )}
    </div>
  );
}
