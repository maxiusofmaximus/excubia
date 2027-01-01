import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { File, Folder, RotateCw, Smartphone, X } from "lucide-react";
import { Md } from "@/components/Markdown";

// Un archivo del proyecto, dentro de Excubia: markdown con formato; una página web, en vista previa (servida
// en 127.0.0.1 desde su carpeta, para que carguen sus estilos y scripts); el resto, como texto.
type Opened = { path: string; text?: string; folder?: Array<{ name: string; dir: boolean }>; more?: number };

/** Alfred a veces nombra la carpeta y no el archivo: se ve lo que hay y se abre desde ahí. */
function FolderList({ file, onOpenFile }: { file: Opened; onOpenFile: (p: string) => void }) {
  if (!file.folder?.length) return <p className="text-sm text-muted-foreground">Esta carpeta está vacía.</p>;
  return (
    <>
      <p className="mb-3 text-sm text-muted-foreground">Es una carpeta. Esto es lo que tiene ahora, lo más nuevo primero:</p>
      <ul className="space-y-1">
        {file.folder.map((i) => (
          <li key={i.name}>
            <button onClick={() => onOpenFile(`${file.path}\\${i.name}`)} className="flex items-center gap-2 text-left text-sm break-all hover:underline">
              {i.dir ? <Folder className="size-4 shrink-0" /> : <File className="size-4 shrink-0 text-muted-foreground" />}
              {i.name}
            </button>
          </li>
        ))}
      </ul>
      {!!file.more && <p className="mt-3 text-sm text-muted-foreground">Y {file.more} más.</p>}
    </>
  );
}

export function FileViewer({ path, conversationId, onClose, onOpenFile }: { path: string; conversationId?: string; onClose: () => void; onOpenFile: (p: string) => void }) {
  const [file, setFile] = useState<Opened | undefined>();
  const [error, setError] = useState<string | undefined>();
  const body = useRef<HTMLDivElement>(null);
  // Una imagen, un video o un audio que hizo Alfred: el navegador ya sabe enseñarlos.
  const isMedia = /\.(png|jpe?g|gif|webp|svg|mp4|webm|mp3|wav|ogg|m4a|pdf)$/i.test(path);
  useEffect(() => {
    body.current?.scrollTo({ top: 0 });
  }, [file]);
  useEffect(() => {
    setFile(undefined);
    setError(undefined);
    if (isMedia) return;
    invoke<Opened>("project_file_read", { path, conversationId: conversationId ?? null }).then(setFile).catch((e) => setError(String(e)));
  }, [path, conversationId, isMedia]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);
  const isMd = /\.(md|markdown)$/i.test(file?.path ?? path);
  const isHtml = /\.html?$/i.test(file?.path ?? path);
  const [tab, setTab] = useState<"preview" | "code">("preview");
  const [phone, setPhone] = useState(false);
  const [url, setUrl] = useState<string | undefined>();
  const [reload, setReload] = useState(0);
  useEffect(() => {
    setUrl(undefined);
    if (!isHtml && !isMedia) return;
    invoke<string>("preview_url", { path, conversationId: conversationId ?? null }).then(setUrl).catch((e) => setError(String(e)));
  }, [path, conversationId, isHtml, isMedia]);
  const showPreview = isMedia || (isHtml && tab === "preview");
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50" onClick={onClose}>
      <aside className="flex h-full w-[min(56rem,92vw)] flex-col border-l-2 border-foreground bg-card" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-3 border-b-2 border-foreground px-5 py-3">
          <p className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground" title={file?.path ?? path}>{file?.path ?? path}</p>
          {isHtml && (
            <div className="flex items-center gap-1 text-xs">
              {(["preview", "code"] as const).map((t) => (
                <button key={t} onClick={() => setTab(t)} className={`border px-2 py-0.5 ${tab === t ? "border-foreground font-semibold" : "text-muted-foreground hover:text-foreground"}`}>
                  {t === "preview" ? "Vista previa" : "Código"}
                </button>
              ))}
              {showPreview && (
                <>
                  <button onClick={() => setPhone((p) => !p)} aria-pressed={phone} title="Ver con el ancho de un celular"
                    className={`ml-2 p-1 ${phone ? "text-[var(--accent-text)]" : "text-muted-foreground hover:text-foreground"}`}><Smartphone className="size-4" /></button>
                  <button onClick={() => setReload((r) => r + 1)} title="Recargar" className="p-1 text-muted-foreground hover:text-foreground"><RotateCw className="size-4" /></button>
                </>
              )}
            </div>
          )}
          <button onClick={onClose} aria-label="Cerrar" className="text-muted-foreground hover:text-foreground"><X className="size-5" /></button>
        </div>
        {showPreview ? (
          <div className="min-h-0 flex-1 overflow-auto bg-muted p-3">
            {url && /\.(mp4|webm)$/i.test(path) ? (
              <video src={url} controls autoPlay loop className="mx-auto max-h-full max-w-full border-2 border-foreground" />
            ) : url && /\.(mp3|wav|ogg|m4a)$/i.test(path) ? (
              <audio src={url} controls className="mx-auto mt-8 w-full max-w-lg" />
            ) : url && /\.(png|jpe?g|gif|webp|svg)$/i.test(path) ? (
              <img src={url} alt={path.split(/[\\/]/).pop()} className="mx-auto max-h-full max-w-full border-2 border-foreground object-contain" />
            ) : url ? (
              <iframe key={reload} src={url} title="Vista previa" sandbox={isMedia ? undefined : "allow-scripts allow-forms allow-same-origin allow-modals"}
                className={`mx-auto block h-full border-2 border-foreground bg-white ${phone ? "w-[390px]" : "w-full"}`} />
            ) : (
              <p className="p-4 text-sm text-muted-foreground">{error ?? "Preparando la vista previa…"}</p>
            )}
          </div>
        ) : (
        <div ref={body} className="min-h-0 flex-1 overflow-y-auto px-8 py-6">
          {error && <p className={`break-words text-sm ${error.startsWith("Este archivo no existe") ? "text-muted-foreground" : "text-destructive"}`}>{error}</p>}
          {!file && !error && <p className="text-sm text-muted-foreground">Abriendo…</p>}
          {file && (file.folder ? <FolderList file={file} onOpenFile={onOpenFile} /> : isMd ? <Md text={file.text ?? ""} onOpenFile={onOpenFile} /> : <pre className="whitespace-pre-wrap font-mono text-xs">{file.text}</pre>)}
        </div>
        )}
      </aside>
    </div>
  );
}
