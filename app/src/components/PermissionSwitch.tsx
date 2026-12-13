import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

// «Solo lo importante» (predeterminado): Alfred trabaja libre y pregunta para escribir fuera, leer claves
// o lo que sale de este PC. «Sin preguntar»: solo para en push, publicar, desplegar, remoto y claves.
export function PermissionSwitch() {
  const [mode, setMode] = useState("importante");
  useEffect(() => {
    invoke<string>("agent_mode", { mode: null }).then(setMode).catch(() => undefined);
  }, []);
  const toggle = () => {
    const next = mode === "libre" ? "importante" : "libre";
    if (
      next === "libre" &&
      !window.confirm(
        "Sin preguntar: Alfred podrá escribir fuera de la carpeta, instalar programas y cambiar el sistema sin tarjeta.\n\nSeguirá parando antes de subir (push), publicar, desplegar, escribir en un servicio remoto o leer claves, y respetará las reglas «Nunca».\n\n¿Activarlo?",
      )
    )
      return;
    invoke<string>("agent_mode", { mode: next }).then(setMode).catch(() => undefined);
  };
  const libre = mode === "libre";
  return (
    <button
      onClick={toggle}
      title={libre ? "Sin preguntar: solo para en push, publicar, desplegar, remoto y claves" : "Solo lo importante: pregunta para escribir fuera, leer claves o lo que sale de este PC"}
      className={`border px-2 py-1 font-mono text-xs hover:text-foreground ${libre ? "border-[var(--state-blocked)] text-[var(--state-blocked)]" : "text-muted-foreground"}`}
    >
      {libre ? "Sin preguntar" : "Solo lo importante"}
    </button>
  );
}
