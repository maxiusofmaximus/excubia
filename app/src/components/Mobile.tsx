import { useCallback, useEffect, useState } from "react";
import QRCode from "react-qr-code";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Smartphone, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ScreenShare } from "./ScreenShare";

interface Offer { code: string; uri: string; expires_at: number; addresses: string[] }
interface Device { device_id: string; label: string | null; created_at: number; last_seen_at: number | null }

const when = (s: number | null) => (s ? new Date(s * 1000).toLocaleString("es") : "nunca");

// Emparejar sin consola: el QR lleva el código, la huella del PC y sus direcciones (enlace v3).
export function Mobile() {
  const [offer, setOffer] = useState<Offer | null>(null);
  const [left, setLeft] = useState(0);
  const [devices, setDevices] = useState<Device[]>([]);
  const [error, setError] = useState("");
  const [firewall, setFirewall] = useState(true);
  useEffect(() => {
    invoke<boolean>("firewall_ok").then(setFirewall).catch(() => undefined);
  }, []);
  const allow = async () => setFirewall(await invoke<boolean>("firewall_allow").catch(() => false));

  const refresh = useCallback(() => {
    invoke<Device[]>("mobile_devices").then(setDevices).catch((e) => setError(String(e)));
  }, []);

  useEffect(() => {
    refresh();
    const off = listen<{ type: string }>("agent", (e) => {
      if (e.payload.type === "device_paired") {
        setOffer(null);
        refresh();
      }
    });
    return () => void off.then((f) => f());
  }, [refresh]);

  useEffect(() => {
    if (!offer) return;
    const tick = () => setLeft(Math.max(0, offer.expires_at - Math.floor(Date.now() / 1000)));
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [offer]);

  const pair = async () => {
    setError("");
    try {
      setOffer(await invoke<Offer>("mobile_pair"));
    } catch (e) {
      setError(String(e));
    }
  };

  return (
    <section className="flex-1 space-y-5 overflow-y-auto px-6 py-5">
      <div className="mx-auto max-w-3xl space-y-5">
        <div className="flex items-center justify-between">
          <h2 className="comic-title text-lg">Móvil</h2>
          <Button onClick={() => void pair()} disabled={!firewall} title={firewall ? undefined : "Primero permite la conexión del móvil"}>
            <Smartphone /> Emparejar un móvil
          </Button>
        </div>
        <p className="text-sm text-muted-foreground">
          Desde el móvil ves lo que hace Alfred, le pides cosas y respondes sus tarjetas. La app de escritorio tiene que estar abierta.
        </p>
        {error && <p className="border-l-4 border-destructive bg-card px-4 py-2 text-sm">{error}</p>}
        {!firewall && (
          <div className="flex items-center gap-4 border-l-4 border-state-blocked bg-card px-4 py-3">
            <p className="flex-1 text-sm">
              Windows todavía no deja que el móvil se conecte a Excubia. Permítelo solo en redes privadas (Tailscale lo es); Windows te pedirá confirmación.
            </p>
            <Button onClick={() => void allow()}>Permitir conexión del móvil</Button>
          </div>
        )}

        {offer && left > 0 && (
          <div className="flex flex-wrap items-center gap-8 border-2 border-foreground bg-card p-6 shadow-[var(--comic-shadow)]">
            <div className="bg-white p-3">
              <QRCode value={offer.uri} size={196} />
            </div>
            <div className="space-y-3">
              <p className="text-sm">En el móvil, abre Excubia y escanea el código. O escribe:</p>
              <p className="comic-title text-3xl tracking-[0.2em]">{offer.code}</p>
              <p className="text-xs text-muted-foreground">Caduca en {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}. Solo sirve una vez.</p>
              <p className="font-mono text-xs text-muted-foreground">Este PC: {offer.addresses.join(" · ") || "sin red"}</p>
            </div>
          </div>
        )}
        {offer && left === 0 && <p className="text-sm text-muted-foreground">El código caducó. Pide otro.</p>}

        <ScreenShare />

        <h3 className="comic-title text-sm">Móviles emparejados</h3>
        {devices.length === 0 && <p className="text-sm text-muted-foreground">Ninguno todavía.</p>}
        {devices.map((d) => (
          <div key={d.device_id} className="flex items-center gap-3 border bg-card px-4 py-3">
            <Smartphone className="size-4 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold">{d.label || d.device_id}</p>
              <p className="text-xs text-muted-foreground">Emparejado: {when(d.created_at)} · Última vez: {when(d.last_seen_at)}</p>
            </div>
            <Button variant="ghost" size="icon" aria-label={`Quitar ${d.label || d.device_id}`}
              onClick={() => invoke("mobile_revoke", { deviceId: d.device_id }).then(refresh)}>
              <X />
            </Button>
          </div>
        ))}
      </div>
    </section>
  );
}
