import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

/** Igual que `BLOCK_HEAD` en core/crates/server/src/attachments.rs y en el celular. */
export const BLOCK_HEAD = "📎 Adjuntos (léelos antes de responder):";
export const MAX_FILES = 10;

export interface Attached { path: string; name: string; size?: number }

const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;

/** El texto del mensaje con el bloque de adjuntos al final (Alfred lee las rutas). */
export function withAttachments(text: string, paths: string[]): string {
  if (paths.length === 0) return text;
  return `${text}\n\n${BLOCK_HEAD}\n${paths.map((p) => `- ${p}`).join("\n")}`;
}

/** Separa del mensaje el bloque de adjuntos: el texto de la persona y los archivos, para pintarlos como fichas. */
export function parseAttachments(text: string): { body: string; files: Attached[] } {
  const i = text.lastIndexOf(`\n\n${BLOCK_HEAD}\n`);
  if (i < 0) return { body: text, files: [] };
  const lines = text.slice(i + BLOCK_HEAD.length + 3).split("\n");
  if (!lines.every((l) => l.startsWith("- "))) return { body: text, files: [] };
  return { body: text.slice(0, i), files: lines.map((l) => ({ path: l.slice(2), name: baseName(l.slice(2)) })) };
}

export function humanSize(bytes?: number): string {
  if (bytes === undefined) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const toBase64 = (buf: ArrayBuffer) => {
  const bytes = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

/** Los adjuntos del mensaje que se está escribiendo: clip, pegar y arrastrar a la ventana. */
export function useAttachments() {
  const [items, setItems] = useState<Attached[]>([]);
  const [error, setError] = useState<string>();
  const [dragging, setDragging] = useState(false);

  const add = useCallback(async (work: Promise<Attached>[]) => {
    setError(undefined);
    const done = await Promise.allSettled(work);
    const ok = done.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
    const bad = done.flatMap((r) => (r.status === "rejected" ? [String(r.reason)] : []));
    setItems((cur) => {
      const next = [...cur, ...ok];
      if (next.length > MAX_FILES) setError(`Como mucho ${MAX_FILES} adjuntos por mensaje.`);
      return next.slice(0, MAX_FILES);
    });
    if (bad.length) setError(bad.join(" "));
  }, []);

  const importPaths = useCallback((paths: string[]) => add(paths.map((path) => invoke<Attached>("attachment_import", { path }))), [add]);

  const pick = useCallback(async () => {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const picked = await open({ multiple: true, title: "Archivos para Alfred" });
    const paths = Array.isArray(picked) ? picked : typeof picked === "string" ? [picked] : [];
    if (paths.length) await importPaths(paths);
  }, [importPaths]);

  /** Pegar una imagen (una captura) o archivos copiados. El texto pegado sigue su camino normal. */
  const onPaste = useCallback(
    (e: React.ClipboardEvent) => {
      const files = Array.from(e.clipboardData.files);
      if (files.length === 0) return;
      e.preventDefault();
      void add(files.map(async (f) => invoke<Attached>("attachment_save", { name: f.name || "captura", data: toBase64(await f.arrayBuffer()) })));
    },
    [add],
  );

  // Arrastrar archivos a la ventana: Tauri da las rutas (el navegador de la ventana no las ve).
  useEffect(() => {
    let off: (() => void) | undefined;
    let gone = false;
    void import("@tauri-apps/api/webview")
      .then(({ getCurrentWebview }) =>
        getCurrentWebview().onDragDropEvent((ev) => {
          const p = ev.payload;
          if (p.type === "enter" || p.type === "over") setDragging(true);
          else setDragging(false);
          if (p.type === "drop" && p.paths.length) void importPaths(p.paths);
        }),
      )
      .then((f) => (gone ? f() : (off = f)))
      .catch(() => undefined); // fuera de Tauri (demos en el navegador)
    return () => {
      gone = true;
      off?.();
    };
  }, [importPaths]);

  const remove = (path: string) => setItems((cur) => cur.filter((i) => i.path !== path));
  const clear = () => {
    setItems([]);
    setError(undefined);
  };
  return { items, error, dragging, pick, onPaste, remove, clear };
}
