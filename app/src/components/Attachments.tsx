import { File, FileImage, FileText, X } from "lucide-react";
import { humanSize, type Attached } from "@/lib/attachments";

const IMAGE = /\.(png|jpe?g|gif|webp|bmp)$/i;
const TEXT = /\.(pdf|docx?|xlsx?|pptx?|txt|md|csv|json)$/i;

/** Los adjuntos como fichas: en el cuadro de escribir (con quitar) y en la burbuja del mensaje enviado. */
export function AttachmentChips({ files, onRemove, className = "" }: { files: Attached[]; onRemove?: (path: string) => void; className?: string }) {
  if (files.length === 0) return null;
  return (
    <ul className={`flex flex-wrap gap-1.5 ${className}`} aria-label="Adjuntos">
      {files.map((f) => {
        const Icon = IMAGE.test(f.name) ? FileImage : TEXT.test(f.name) ? FileText : File;
        return (
          <li key={f.path} title={f.path} className="flex max-w-64 items-center gap-1.5 border border-current/30 bg-current/5 px-2 py-1 text-xs font-medium">
            <Icon className="size-3.5 shrink-0" />
            <span className="truncate">{f.name}</span>
            {f.size !== undefined && <span className="shrink-0 opacity-60">{humanSize(f.size)}</span>}
            {onRemove && (
              <button onClick={() => onRemove(f.path)} aria-label={`Quitar ${f.name}`} className="shrink-0 opacity-60 hover:opacity-100">
                <X className="size-3.5" />
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
