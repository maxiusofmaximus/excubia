import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { X } from "lucide-react";
import { Md } from "@/components/Markdown";

// Un archivo del proyecto, dentro de Excubia: markdown con formato; el resto, como texto.
export function FileViewer({ path, conversationId, onClose, onOpenFile }: { path: string; conversationId?: string; onClose: () => void; onOpenFile: (p: string) => void }) {
  const [file, setFile] = useState<{ path: string; text: string } | undefined>();
  const [error, setError] = useState<string | undefined>();
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    body.current?.scrollTo({ top: 0 });
  }, [file]);
  useEffect(() => {
    setFile(undefined);
    setError(undefined);
    invoke<{ path: string; text: string }>("project_file_read", { path, conversationId: conversationId ?? null }).then(setFile).catch((e) => setError(String(e)));
  }, [path, conversationId]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);
  const isMd = /\.(md|markdown)$/i.test(file?.path ?? path);
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50" onClick={onClose}>
      <aside className="flex h-full w-[min(56rem,92vw)] flex-col border-l-2 border-foreground bg-card" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-3 border-b-2 border-foreground px-5 py-3">
          <p className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground" title={file?.path ?? path}>{file?.path ?? path}</p>
          <button onClick={onClose} aria-label="Cerrar" className="text-muted-foreground hover:text-foreground"><X className="size-5" /></button>
        </div>
        <div ref={body} className="min-h-0 flex-1 overflow-y-auto px-8 py-6">
          {error && <p className="text-sm text-destructive">{error}</p>}
          {!file && !error && <p className="text-sm text-muted-foreground">Abriendo…</p>}
          {file && (isMd ? <Md text={file.text} onOpenFile={onOpenFile} /> : <pre className="whitespace-pre-wrap font-mono text-xs">{file.text}</pre>)}
        </div>
      </aside>
    </div>
  );
}
