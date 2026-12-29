import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

export function networkWarning(paired: number, publicNets: string[]): string | undefined {
  if (paired === 0 || publicNets.length === 0) return undefined;
  const names = publicNets.map((n) => `«${n}»`).join(", ");
  return `El celular no puede conectarse: Windows tiene la red ${names} como pública y Excubia solo acepta al celular en redes privadas. Si es la red de tu casa, márcala como privada.`;
}

const MINUTE = 60_000;

/** Preguntar por las redes lanza un programa de Windows: solo con un celular emparejado y la ventana a la vista;
 *  cada cinco minutos, o cada minuto mientras el aviso está puesto, para quitarlo pronto. */
export function shouldAsk(paired: number, hidden: boolean, warned: boolean, sinceLast: number): boolean {
  return paired > 0 && !hidden && sinceLast >= (warned ? MINUTE / 6 : 5 * MINUTE);
}

// Aviso arriba cuando hay un celular emparejado y la red quedó como pública (Windows a veces la cambia sola).
export function NetworkWarning() {
  const [text, setText] = useState<string>();
  useEffect(() => {
    let last = -Infinity;
    let warned = false;
    const show = (t?: string) => {
      warned = t !== undefined;
      setText(t);
    };
    const check = async () => {
      try {
        const paired = (await invoke<unknown[]>("mobile_devices")).length;
        if (paired === 0) return show();
        if (!shouldAsk(paired, document.hidden, warned, performance.now() - last)) return;
        last = performance.now();
        show(networkWarning(paired, await invoke<string[]>("public_networks")));
      } catch {
        show();
      }
    };
    void check();
    const t = setInterval(check, MINUTE);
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
