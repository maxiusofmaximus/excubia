import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

// Sonnet por defecto (más barato: la suscripción es pequeña); Opus para trabajos grandes.
export function ModelSwitch() {
  const [model, setModel] = useState("sonnet");
  useEffect(() => {
    invoke<string>("agent_model", { model: null }).then(setModel).catch(() => undefined);
  }, []);
  const toggle = () => {
    const next = model === "opus" ? "sonnet" : "opus";
    invoke<string>("agent_model", { model: next }).then(setModel).catch(() => undefined);
  };
  return (
    <button onClick={toggle} title="Modelo de Alfred: Sonnet (rápido y barato) u Opus (trabajos grandes)"
      className="border px-2 py-1 font-mono text-xs text-muted-foreground hover:text-foreground">
      {model === "opus" ? "Opus" : "Sonnet"}
    </button>
  );
}
