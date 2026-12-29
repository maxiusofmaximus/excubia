// Subir a GitHub archivos que ya están en el PC y activar Pages. El servidor oficial pide el contenido escrito en la
// llamada: con una carpeta entera, el modelo tendría que copiarla letra a letra. Esto la lee del disco y hace un solo commit.
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { privatePlace } from "./policy.ts";

const API = "https://api.github.com";
const MAX_FILES = 1000;
const MAX_FILE = 50 * 1024 * 1024;
const MAX_TOTAL = 200 * 1024 * 1024;
/** Un texto así viaja dentro del árbol; lo demás, como blob aparte. */
const MAX_INLINE = 200 * 1024;
const SKIP = new Set([".git", "node_modules", ".DS_Store", "Thumbs.db", "desktop.ini"]);
const SECRET_NAME = /^(\.env(\..+)?|id_(rsa|dsa|ecdsa|ed25519)|credentials(\.json)?|\.npmrc|\.netrc|\.git-credentials)$|\.(pem|key|pfx|p12|jks|keystore|kdbx)$/i;
const SECRET_TEXT = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\bgithub_pat_[A-Za-z0-9_]{30,}|\bgh[pousr]_[A-Za-z0-9]{30,}|\bAKIA[0-9A-Z]{16}\b|\bsk-(ant|proj)-[A-Za-z0-9_-]{20,}|\bsbp_[a-f0-9]{30,}/;

type Args = Record<string, unknown>;
type Fetch = typeof fetch;
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

const owner = { type: "string", description: "Dueño del repositorio (usuario u organización)." };
const repo = { type: "string", description: "Nombre del repositorio. Tiene que existir." };
export const GITHUB_UP_TOOLS = [
  {
    name: "subir_archivos",
    description: "Sube a un repositorio de GitHub archivos que ya están en el PC, en un solo commit y sin copiar su contenido en la llamada. Úsala siempre que los archivos existan en disco (una web, un proyecto), en lugar de push_files. Respeta .gitignore, no sube claves y no borra nada del repositorio.",
    inputSchema: {
      type: "object",
      properties: {
        origen: { type: "string", description: "Ruta completa de la carpeta del PC (o de un archivo)." },
        archivos: { type: "array", items: { type: "string" }, description: "Solo estos, con su ruta dentro de la carpeta. Si falta, toda la carpeta." },
        owner, repo,
        branch: { type: "string", description: "Rama. Si falta, la principal." },
        carpeta_repo: { type: "string", description: "Carpeta del repositorio donde ponerlos. Si falta, la raíz." },
        message: { type: "string", description: "Mensaje del commit." },
      },
      required: ["origen", "owner", "repo", "message"],
    },
  },
  {
    name: "activar_pages",
    description: "Activa GitHub Pages en un repositorio y devuelve la dirección de la web. Con «workflow» publica el flujo de GitHub Actions del repositorio (vuelve a lanzarlo después); con «rama», GitHub publica los archivos de esa rama.",
    inputSchema: { type: "object", properties: { owner, repo, tipo: { type: "string", enum: ["workflow", "rama"] }, branch: { type: "string", description: "Con «rama»: cuál. Si falta, main." } }, required: ["owner", "repo", "tipo"] },
  },
];

type Rule = { re: RegExp; no: boolean; dirOnly: boolean };
/** Las reglas de un .gitignore, relativas a su carpeta. */
export function ignoreRules(text: string): Rule[] {
  return text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#")).map((l) => {
    const no = l.startsWith("!");
    let p = no ? l.slice(1) : l;
    const dirOnly = p.endsWith("/");
    if (dirOnly) p = p.slice(0, -1);
    const anchored = p.includes("/");
    p = p.replace(/^\//, "");
    const re = p.replace(/[.+^${}()|\\]/g, "\\$&").replace(/\*\*\/|\*\*|\*|\?/g, (m) => (m === "**/" ? "(?:.*/)?" : m === "**" ? ".*" : m === "*" ? "[^/]*" : "[^/]"));
    return { re: new RegExp(`^${anchored ? "" : "(?:.*/)?"}${re}$`), no, dirOnly };
  });
}

export type LocalFile = { rel: string; abs: string; size: number };

/** Los archivos que subiría: sin lo ignorado ni enlaces. Una clave o una carpeta privada para la subida entera. */
export function filesToUpload(origen: string, only?: string[]): LocalFile[] {
  if (!path.isAbsolute(origen)) throw new Error("La ruta de origen tiene que ser completa.");
  const root = path.resolve(origen);
  if (privatePlace(root)) throw new Error(`${root} tiene datos privados de otra aplicación; no se sube.`);
  if (!existsSync(root)) throw new Error(`No existe ${root}.`);
  const out: LocalFile[] = [];
  const add = (abs: string, rel: string, size: number) => {
    if (privatePlace(abs)) throw new Error(`${abs} tiene datos privados de otra aplicación; no se sube.`);
    if (size > MAX_FILE) throw new Error(`${rel} pasa de 50 MB; GitHub no lo admite bien por aquí.`);
    out.push({ rel, abs, size });
    if (out.length > MAX_FILES) throw new Error(`Hay más de ${MAX_FILES} archivos. Elige una carpeta más pequeña o los archivos concretos.`);
  };
  const st = lstatSync(root);
  if (st.isSymbolicLink()) throw new Error("El origen es un enlace a otro sitio; usa la carpeta de verdad.");
  if (st.isFile()) add(root, path.basename(root), st.size);
  else {
    const walk = (dir: string, rel: string, rules: Array<{ base: string; rules: Rule[] }>) => {
      const gi = path.join(dir, ".gitignore");
      const mine = existsSync(gi) ? [...rules, { base: rel, rules: ignoreRules(readFileSync(gi, "utf8")) }] : rules;
      for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (SKIP.has(e.name) || e.isSymbolicLink()) continue;
        const r = rel ? `${rel}/${e.name}` : e.name;
        let ignored = false;
        for (const g of mine) for (const x of g.rules) if ((!x.dirOnly || e.isDirectory()) && x.re.test(g.base ? r.slice(g.base.length + 1) : r)) ignored = !x.no;
        if (ignored) continue;
        const abs = path.join(dir, e.name);
        if (e.isDirectory()) walk(abs, r, mine);
        else if (e.isFile()) add(abs, r, lstatSync(abs).size);
      }
    };
    walk(root, "", []);
  }
  let files = out;
  if (only?.length) {
    const want = only.map((x) => String(x).replace(/\\/g, "/").replace(/^\.\//, ""));
    files = out.filter((f) => want.includes(f.rel));
    const missing = want.filter((w) => !files.some((f) => f.rel === w));
    if (missing.length) throw new Error(`No están en la carpeta (o .gitignore los deja fuera): ${missing.slice(0, 10).join(", ")}.`);
  }
  if (!files.length) throw new Error("No hay archivos que subir.");
  if (files.reduce((n, f) => n + f.size, 0) > MAX_TOTAL) throw new Error("La subida pasa de 200 MB.");
  const secret = files.filter((f) => SECRET_NAME.test(path.basename(f.rel)) || (f.size < 2 * 1024 * 1024 && SECRET_TEXT.test(readFileSync(f.abs, "latin1"))));
  if (secret.length) throw new Error(`No subo nada: parece que hay claves en ${secret.slice(0, 5).map((f) => f.rel).join(", ")}. Quítalas o ponlas en .gitignore.`);
  return files;
}

const kb = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** La tarjeta: qué archivos van, no solo la carpeta. */
export function githubCard(tool: string, input: Args): Args {
  if (tool !== "mcp__github_excubia__subir_archivos" || typeof input.origen !== "string") return input;
  try {
    const f = filesToUpload(input.origen, Array.isArray(input.archivos) ? (input.archivos as string[]) : undefined);
    const names = f.slice(0, 60).map((x) => x.rel).join(", ");
    return { ...input, archivos: `${f.length} (${kb(f.reduce((n, x) => n + x.size, 0))}): ${names}${f.length > 60 ? ` y ${f.length - 60} más` : ""}` };
  } catch (e) {
    return { ...input, archivos: `no se subirá nada: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** El texto si es UTF-8 de verdad (y vuelve igual); si no, va como binario. */
function asText(b: Buffer): string | undefined {
  if (b.length > MAX_INLINE || b.includes(0)) return undefined;
  const t = b.toString("utf8");
  return Buffer.from(t, "utf8").equals(b) ? t : undefined;
}

const HINT: Record<number, string> = {
  401: "La clave de GitHub ya no vale: hay que cambiarla en Integraciones.",
  403: "La clave de GitHub no tiene permiso en este repositorio. En github.com/settings/personal-access-tokens, la clave necesita «All repositories» y permiso de escritura en Contents, Workflows, Pages y Administration.",
  404: "No existe el repositorio o la clave de GitHub no llega a él.",
};

export async function callGithubUp(name: string, a: Args, token: string, f: Fetch = fetch): Promise<string> {
  const o = str(a.owner), r = str(a.repo), branchIn = str(a.branch);
  if (![o, r].every((x) => /^[A-Za-z0-9._-]+$/.test(x) && !/^\.+$/.test(x))) throw new Error("El dueño o el repositorio no son válidos.");
  if (branchIn && (!/^[\w./-]+$/.test(branchIn) || branchIn.includes(".."))) throw new Error("La rama no es válida.");
  const base = `${API}/repos/${o}/${r}`;
  const api = async (method: string, url: string, body?: unknown, okay: number[] = []): Promise<{ status: number; data: any }> => {
    const res = await f(url, { method, headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "Excubia", ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(60_000) });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok && !okay.includes(res.status)) throw new Error(`GitHub respondió ${res.status}: ${String(data.message ?? "").slice(0, 200)}. ${HINT[res.status] ?? ""}`.trim());
    return { status: res.status, data };
  };

  if (name === "activar_pages") {
    const body = a.tipo === "workflow" ? { build_type: "workflow" } : { build_type: "legacy", source: { branch: branchIn || "main", path: "/" } };
    const made = await api("POST", `${base}/pages`, body, [409]);
    if (made.status === 409) await api("PUT", `${base}/pages`, body);
    const site = (await api("GET", `${base}/pages`)).data;
    return `GitHub Pages ${made.status === 409 ? "ya estaba activado; queda" : "activado"} en modo ${a.tipo === "workflow" ? "workflow. Si el flujo ya había fallado, vuelve a lanzarlo" : "rama"}. La web estará en ${site.html_url} (tarda uno o dos minutos).`;
  }
  if (name !== "subir_archivos") throw new Error(`No existe la herramienta ${name}.`);

  const message = str(a.message);
  if (!message) throw new Error("Falta el mensaje del commit.");
  const dest = str(a.carpeta_repo).replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (dest.split("/").some((x) => x === ".." || x === ".git")) throw new Error("La carpeta de destino no es válida.");
  const files = filesToUpload(str(a.origen), Array.isArray(a.archivos) ? (a.archivos as string[]) : undefined);
  const to = (rel: string) => (dest ? `${dest}/${rel}` : rel);

  const branch = branchIn || String((await api("GET", base)).data.default_branch || "main");
  const refUrl = `${base}/git/ref/heads/${branch}`;
  let ref = await api("GET", refUrl, undefined, [404, 409]);
  // Un repositorio vacío no admite árboles: el primer archivo lo inicia.
  if (ref.status === 409) {
    const first = files[0];
    await api("PUT", `${base}/contents/${to(first.rel).split("/").map(encodeURIComponent).join("/")}`, { message, branch, content: readFileSync(first.abs).toString("base64") });
    ref = await api("GET", refUrl);
  }
  if (ref.status === 404) throw new Error(`No existe la rama ${branch}. Créala antes o usa la principal.`);
  const parent = ref.data.object.sha as string;
  const baseTree = (await api("GET", `${base}/git/commits/${parent}`)).data.tree.sha as string;

  // De cinco en cinco, para no chocar con los límites de GitHub.
  const tree: object[] = new Array(files.length);
  let next = 0;
  await Promise.all(Array.from({ length: 5 }, async () => {
    while (next < files.length) {
      const i = next++;
      const data = readFileSync(files[i].abs);
      const text = asText(data);
      const entry = { path: to(files[i].rel), mode: "100644", type: "blob" };
      tree[i] = text !== undefined ? { ...entry, content: text } : { ...entry, sha: (await api("POST", `${base}/git/blobs`, { content: data.toString("base64"), encoding: "base64" })).data.sha };
    }
  }));
  // En tandas: un árbol con mucho texto dentro puede pasarse de tamaño.
  let sha = baseTree;
  for (let i = 0; i < tree.length; i += 50) sha = (await api("POST", `${base}/git/trees`, { base_tree: sha, tree: tree.slice(i, i + 50) })).data.sha;
  const web = `https://github.com/${o}/${r}`;
  if (sha === baseTree) return `Los ${files.length} archivos ya estaban iguales en ${web} (rama ${branch}).`;
  const commit = (await api("POST", `${base}/git/commits`, { message, tree: sha, parents: [parent] })).data.sha as string;
  // Sin forzar: si alguien subió algo entretanto, GitHub lo rechaza y no se pisa.
  await api("PATCH", `${base}/git/refs/heads/${branch}`, { sha: commit, force: false });
  return `Subidos ${files.length} archivos a ${web} (rama ${branch}), commit ${commit.slice(0, 7)}: ${files.slice(0, 40).map((x) => to(x.rel)).join(", ")}${files.length > 40 ? "…" : ""}`;
}
