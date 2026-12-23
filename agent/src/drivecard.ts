// La tarjeta de Drive en palabras de la persona: el nombre del archivo en lugar de su identificador, el permiso que se
// da y un aviso si queda abierto a cualquiera.
import { authorization } from "./keys.ts";
import type { Integration } from "./protocol.ts";

const ROLE: Record<string, string> = { reader: "puede ver", commenter: "puede comentar", writer: "puede editar", fileOrganizer: "puede organizar", organizer: "puede administrar", owner: "propietario" };
const MIME: Record<string, string> = {
  "text/plain": "texto", "text/markdown": "texto (Markdown)", "text/csv": "tabla (CSV)", "text/html": "página web", "application/pdf": "PDF",
  "application/vnd.google-apps.folder": "carpeta", "application/vnd.google-apps.document": "documento de Google", "application/vnd.google-apps.spreadsheet": "hoja de cálculo de Google", "application/vnd.google-apps.presentation": "presentación de Google",
};
const PREFIX = "mcp__google_drive__";

async function fileName(id: string, auth: string, f: typeof fetch): Promise<string | undefined> {
  try {
    const r = await f(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?fields=name&supportsAllDrives=true`, { headers: { authorization: auth }, signal: AbortSignal.timeout(5000) });
    const name = r.ok ? ((await r.json()) as { name?: string }).name : undefined;
    // Un nombre no puede simular otra línea de la tarjeta.
    return name?.replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, " ").trim().slice(0, 150) || undefined;
  } catch {
    return undefined;
  }
}

/** Lo que enseña la tarjeta (la herramienta recibe siempre lo original). */
export async function driveCard(tool: string, input: Record<string, unknown>, list: Integration[] = [], f: typeof fetch = fetch): Promise<Record<string, unknown>> {
  if (!tool.startsWith(PREFIX)) return input;
  const out = { ...input };
  const auth = await authorization("google_drive", list).catch(() => undefined);
  await Promise.all(["fileId", "parentId"].map(async (k) => {
    const id = input[k];
    if (typeof id !== "string" || !id || id === "root") return;
    const name = auth ? await fileName(id, auth, f) : undefined;
    out[k] = name ? `«${name}» (id ${id})` : `id ${id} (no pude ver su nombre)`;
  }));
  if (out.parentId === "root") out.parentId = "Mi unidad";
  if (typeof out.role === "string") out.role = ROLE[out.role] ?? out.role;
  if (typeof out.contentMimeType === "string") out.contentMimeType = MIME[out.contentMimeType] ?? out.contentMimeType;
  if (out.permissionId === "anyoneWithLink") out.permissionId = "cualquiera que tenga el enlace";
  for (const k of ["base64Content", "content"]) if (typeof out[k] === "string" && out[k]) out[k] = `archivo de ${Math.max(1, Math.round(((out[k] as string).length * 3) / 4 / 1024))} KB`;
  return out;
}

/** El aviso de la tarjeta al dar acceso a cualquiera. */
export function driveNote(tool: string, input: Record<string, unknown>): string | undefined {
  return tool === `${PREFIX}share_file` && (input.permissionId === "anyoneWithLink" || (typeof input.code === "string" && input.code.includes("anyoneWithLink"))) ? "Ojo: cualquiera que tenga el enlace podrá abrir este archivo." : undefined;
}
