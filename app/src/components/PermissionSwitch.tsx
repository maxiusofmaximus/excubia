import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

// Recordatorio discreto del modo de permisos junto a la caja de escribir; se cambia en Ajustes.
export function ModeLabel() {
  const [mode, setMode] = useState("importante");
  useEffect(() => {
    invoke<string>("agent_mode", { mode: null }).then(setMode).catch(() => undefined);
  }, []);
  return <span className={mode === "libre" ? "text-[var(--state-blocked)]" : undefined}>{mode === "libre" ? "Sin preguntar" : "Solo lo importante"}</span>;
}
