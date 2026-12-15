import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

export function networkWarning(paired: number, publicNets: string[]): string | undefined {
  if (paired === 0 || publicNets.length === 0) return undefined;
  const names = publicNets.map((n) => `«${n}»`).join(", ");
  return `El celular no puede conectarse: Windows tiene la red ${names} como pública y Excubia solo acepta al celular en redes privadas. Si es la red de tu casa, márcala como privada.`;
}

// Aviso arriba cuando hay un celular emparejado y la red quedó como pública (Windows a veces la cambia sola).
export function NetworkWarning() {
  const [text, setText] = useState<string>();
  useEffect(() => {
    const check = () =>
      Promise.all([invoke<unknown[]>("mobile_devices"), invoke<string[]>("public_networks")])
        .then(([d, nets]) => setText(networkWarning(d.length, nets)))
        .catch(() => setText(undefined));
    void check();
    const t = setInterval(check, 60_000);
    window.addEventListener("focus", check);
    return () => {
      clearInterval(t);
      window.removeEventListener("focus", check);
    };
  }, []);
  if (!text) return null;
  return (
    <div role="alert" className="mx-6 mt-3 flex items-center gap-3 border-2 border-foreground bg-[var(--accent)]/15 px-4 py-2 text-sm">
      <p className="flex-1">{text}</p>
      <button onClick={() => void invoke("open_network_settings")} className="shrink-0 font-semibold underline">Abrir configuración de red</button>
    </div>
  );
}
