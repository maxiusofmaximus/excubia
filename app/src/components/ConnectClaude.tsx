import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Button } from "@/components/ui/button";

// Conectar con Claude sin consola: abre el inicio de sesión del motor y guarda en Windows el token que da.
export function ConnectClaude({ onConnected }: { onConnected: () => void }) {
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true);
    setError("");
    try {
      await invoke("claude_connect", { text });
      setText("");
      onConnected();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3 border-2 border-foreground bg-card p-4 shadow-[var(--comic-shadow)]">
      <p className="comic-title text-sm">Conectar con Claude</p>
      <ol className="list-decimal space-y-2 pl-5 text-sm">
        <li>
          Pulsa el botón: se abrirá una ventana y tu navegador para entrar con tu cuenta de Claude.
          <div className="pt-2">
            <Button variant="secondary" onClick={() => void invoke("claude_login").catch((e) => setError(String(e)))}>
              Iniciar sesión con mi cuenta de Claude
            </Button>
          </div>
        </li>
        <li>
          Al terminar, esa ventana muestra un código que empieza por <code className="font-mono">sk-ant-oat</code>. Cópialo y pégalo aquí
          (también vale una clave de API, <code className="font-mono">sk-ant-api…</code>):
          <div className="flex gap-2 pt-2">
            <input
              type="password"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Pega aquí el código"
              className="flex-1 border bg-background px-3 py-2 font-mono text-sm outline-none focus:border-primary"
            />
            <Button onClick={() => void save()} disabled={busy || !text.trim()}>Guardar</Button>
          </div>
        </li>
      </ol>
      <p className="text-xs text-muted-foreground">Se guarda en el Administrador de credenciales de Windows, no en un archivo.</p>
      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}
