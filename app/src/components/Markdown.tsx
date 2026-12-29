import { memo, useCallback, useRef } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

/** Parece una ruta de archivo: tiene carpeta o extensión conocida, sin espacios raros. */
export function looksLikePath(text: string): boolean {
  const t = text.trim();
  if (t.length < 3 || t.length > 260 || /\s{2,}|^https?:/i.test(t)) return false;
  return /[\\/]/.test(t) ? /\.[a-z0-9]{1,8}$/i.test(t) || /^[a-z]:[\\/]/i.test(t) : /^[\w.-]+\.(md|txt|json|ya?ml|toml|ts|tsx|js|mjs|rs|dart|py|sql|html|css)$/i.test(t);
}

/** Enlace oficial que abre WhatsApp con un mensaje escrito. */
export const isWhatsApp = (href?: string): boolean => /^https:\/\/wa\.me\/\d*\?text=/.test(href ?? "");

const LIST_LINE = /^\s*([-*+]|\d+[.)])\s/;

/** Lo que escribe el usuario: una línea suelta justo después de una lista no se pega al último punto. */
export function userText(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  lines.forEach((line, i) => {
    const prev = i > 0 ? lines[i - 1] : "";
    if (LIST_LINE.test(prev) && line.trim() && !LIST_LINE.test(line) && !/^\s/.test(line)) out.push("");
    out.push(line);
  });
  return out.join("\n");
}

// Texto de Alfred con formato (negritas, listas, tablas, código). Las rutas de archivo entre `comillas`
// se pueden pulsar para verlas dentro de Excubia.
// Componer el formato es lo más caro de una conversación larga: solo se repite si cambia el texto, no a cada
// tecla. Quien lo usa pasa una función nueva cada vez, así que la de dentro es siempre la misma y llama a la última.
export function Md({ text, onOpenFile, inline = false }: { text: string; onOpenFile?: (path: string) => void; inline?: boolean }) {
  const latest = useRef(onOpenFile);
  latest.current = onOpenFile;
  const openLatest = useCallback((path: string) => latest.current?.(path), []);
  return <Formatted text={text} inline={inline} onOpenFile={onOpenFile && openLatest} />;
}

const Formatted = memo(function Formatted({ text, onOpenFile, inline }: { text: string; onOpenFile?: (path: string) => void; inline: boolean }) {
  return (
    <div className={inline ? "md md-inline" : "md"}>
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          code({ className, children }) {
            const value = String(children ?? "");
            const isBlock = Boolean(className) || value.includes("\n");
            if (!isBlock && onOpenFile && looksLikePath(value)) {
              return (
                <button type="button" onClick={() => onOpenFile(value.trim())} title="Abrir en Excubia"
                  className="rounded-sm bg-muted px-1 font-mono text-[0.9em] text-[var(--accent-text)] underline decoration-dotted underline-offset-2 hover:decoration-solid">
                  {value}
                </button>
              );
            }
            return <code className={className}>{children}</code>;
          },
          a({ href, children }) {
            // Un mensaje de WhatsApp ya escrito: se ve como un botón, porque es lo que la persona tiene que pulsar.
            if (isWhatsApp(href)) {
              return (
                <a href={href} target="_blank" rel="noreferrer" title="Se abre WhatsApp con el mensaje escrito; lo envías tú"
                  className="my-1 inline-block border-2 border-foreground bg-primary px-3 py-1 text-sm font-semibold text-primary-foreground hover:opacity-90" style={{ textDecoration: "none" }}>
                  {children}
                </a>
              );
            }
            return <a href={href} target="_blank" rel="noreferrer" className="underline">{children}</a>;
          },
        }}
      >
        {text}
      </Markdown>
    </div>
  );
});
