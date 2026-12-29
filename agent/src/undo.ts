// «Deshacer lo que hizo Alfred»: antes de cada petición se guarda cómo está la carpeta y, al acabar, qué cambió,
// también lo que cambiaron los comandos. No usa git ni toca el repositorio de la persona.
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants, promises as fs, type Stats } from "node:fs";
import os from "node:os";
import path from "node:path";
import { holdsSecrets } from "./policy.ts";

export type ChangeKind = "creado" | "cambiado" | "borrado";
export interface Changed { archivo: string; tipo: ChangeKind }
export interface ChangesEvent { id: string; carpeta: string; cambios: Changed[]; total: number; /** Cambiaron, pero no había copia. */ sinCopia: string[] }
export interface UndoResult { id: string; deshecho: boolean; hechos: number; saltados: Array<{ archivo: string; porque: string }>; error?: string }

interface Stamp { size: number; mtime: number }
interface Entry extends Stamp { blob?: string }
type Index = Record<string, Entry>;
/** `antes` y `despues`: la copia de cada lado (null: el archivo no existía). `ahora`: cómo quedó la última vez. `vuelto`: está como antes de la petición. */
interface Change { archivo: string; tipo: ChangeKind; antes: string | null; despues: string | null; ahora: Stamp | null; vuelto?: boolean }
interface Turn { id: string; folder: string; at: number; deshecho: boolean; cambios: Change[]; carpetas: string[] }

export interface Limits { files: number; fileBytes: number; totalBytes: number; freeBytes: number; turns: number; days: number; /** Lo más que espera Alfred a la copia; después sigue mientras él trabaja. */ waitMs: number }
export const LIMITS: Limits = { files: 30_000, fileBytes: 50 * 2 ** 20, totalBytes: 500 * 2 ** 20, freeBytes: 5 * 2 ** 30, turns: 40, days: 30, waitMs: 8000 };

/** Lo que se regenera solo (dependencias, compilados) no se copia. */
const SKIP = new Set([".git", ".hg", ".svn", "node_modules", "target", ".next", ".nuxt", ".turbo", ".venv", "venv", "__pycache__", ".dart_tool", ".gradle", ".cache", "$recycle.bin", "system volume information"]);
/** Carpetas que suelen ser compilados: se saltan solo si git las ignora (si no, pueden ser de la persona). */
const BUILT = new Set(["build", "dist", "out", "bin", "obj", "coverage", ".output", "pods", "deriveddata", "vendor", "tmp"]);
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const root = () => path.join(process.env.EXCUBIA_DATA_DIR ?? path.join(os.homedir(), ".excubia"), "deshacer");
const keyOf = (folder: string) => createHash("sha256").update(path.resolve(folder).toLowerCase()).digest("hex").slice(0, 24);
const same = (a: Stamp | null, b: Stamp | null) => a === b || (!!a && !!b && a.size === b.size && a.mtime === b.mtime);
const stampOf = (s: Stats): Stamp => ({ size: s.size, mtime: s.mtimeMs });
/** Un archivo de OneDrive que solo está en la nube: copiarlo lo descargaría. Los muy pequeños tampoco ocupan bloques. */
const onlyOnline = (s: Stats) => process.platform === "win32" && s.blocks === 0 && s.size > 4096;

/** De pocos en pocos: ni uno a uno (lento) ni todos a la vez (ahoga el disco). */
async function each<T>(items: T[], work: (item: T) => Promise<void>, width = 16): Promise<void> {
  let at = 0;
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, async () => {
    while (at < items.length) await work(items[at++]);
  }));
}

/** Los compilados que git ignora en esta carpeta. Sin git o sin repositorio, ninguno. */
function builtDirs(folder: string): Promise<Set<string>> {
  return new Promise((resolve) => {
    const args = ["-c", "core.fsmonitor=false", "ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"];
    execFile("git", args, { cwd: folder, encoding: "utf8", timeout: 10_000, maxBuffer: 32 * 2 ** 20, windowsHide: true }, (err, out) => {
      const dirs = err ? [] : out.split("\0").filter((p) => p.endsWith("/")).map((p) => p.slice(0, -1));
      resolve(new Set(dirs.filter((d) => BUILT.has(path.posix.basename(d).toLowerCase()))));
    });
  });
}

interface Seen { files: Map<string, Stats>; dirs: string[] }
/** Recorre la carpeta sin seguir enlaces. `undefined`: tiene demasiados archivos. */
async function walk(folder: string, max: number, built: Set<string>): Promise<Seen | undefined> {
  const files = new Map<string, Stats>();
  const dirs: string[] = [];
  let level = [""];
  while (level.length) {
    const next: string[] = [];
    const found: string[] = [];
    await each(level, async (dir) => {
      const entries = await fs.readdir(path.join(folder, dir), { withFileTypes: true }).catch(() => []);
      for (const e of entries) {
        const rel = dir ? `${dir}/${e.name}` : e.name;
        if (e.isDirectory()) {
          if (!SKIP.has(e.name.toLowerCase()) && !built.has(rel)) next.push(rel);
        } else if (e.isFile()) found.push(rel);
      }
    });
    if (files.size + found.length > max || dirs.length + next.length > max) return undefined;
    await each(found, async (rel) => {
      const s = await fs.lstat(path.join(folder, rel)).catch(() => undefined);
      if (s?.isFile()) files.set(rel, s);
    });
    dirs.push(...next);
    level = next;
  }
  return { files, dirs };
}

async function readJson<T>(file: string): Promise<T | undefined> {
  return fs.readFile(file, "utf8").then((t) => JSON.parse(t) as T).catch(() => undefined);
}
/** Entero o nada: un corte a medias no deja el archivo roto. */
async function writeJson(file: string, value: unknown): Promise<void> {
  const tmp = `${file}.${randomUUID()}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(value));
  await fs.rename(tmp, file);
}

const store = (folder: string) => {
  const dir = path.join(root(), keyOf(folder));
  return { dir, blobs: path.join(dir, "copias"), turns: path.join(dir, "peticiones"), index: path.join(dir, "indice.json") };
};

/** Copia un archivo al almacén y devuelve el nombre de la copia. */
async function keep(folder: string, rel: string): Promise<string> {
  const blob = randomUUID();
  await fs.copyFile(path.join(folder, rel), path.join(store(folder).blobs, blob), constants.COPYFILE_FICLONE);
  return blob;
}

async function sameContent(a: string, b: string): Promise<boolean> {
  try {
    const [x, y] = await Promise.all([fs.readFile(a), fs.readFile(b)]);
    return x.equals(y);
  } catch {
    return false;
  }
}

// Una cosa a la vez por carpeta: el turno siguiente espera a que se cierre la cuenta del anterior.
const chains = new Map<string, Promise<unknown>>();
function inOrder<T>(folder: string, work: () => Promise<T>): Promise<T> {
  const k = keyOf(folder);
  const run = (chains.get(k) ?? Promise.resolve()).then(work, work);
  chains.set(k, run.catch(() => undefined));
  return run;
}

export interface Watch {
  /** Cuando la copia de antes está lista. Nunca falla: sin copia, se trabaja igual. */
  ready: Promise<void>;
  /** Al acabar: qué cambió. `undefined` si nada. */
  finish: () => Promise<ChangesEvent | undefined>;
}

/** Guarda cómo está la carpeta antes de que Alfred la toque. Después de la primera vez solo copia lo que cambió. */
export function watchFolder(folder: string, limits: Limits = LIMITS): Watch {
  let before: Before | undefined;
  const turn = { over: false };
  let known = () => {};
  // Como mucho hasta tener la lista de lo que había y `waitMs` de copia: el resto se copia mientras Alfred trabaja.
  const listed = new Promise<void>((r) => { known = r; });
  const copied = inOrder(folder, async () => { before = await snapshot(folder, limits, turn, known); })
    .catch((e) => console.error(`deshacer: ${String(e)}`)).finally(known);
  const ready = listed.then(() => {
    let timer: NodeJS.Timeout | undefined;
    return Promise.race([copied, new Promise<void>((r) => { timer = setTimeout(r, limits.waitMs); })]).finally(() => clearTimeout(timer));
  });
  return {
    ready,
    // Se pone en la fila en el acto: la petición siguiente no empieza hasta que esta cuenta esté cerrada.
    finish: () => {
      turn.over = true;
      return inOrder(folder, async () => (before ? compare(folder, before, limits) : undefined));
    },
  };
}

interface Before { index: Index; dirs: string[]; built: Set<string> }

async function snapshot(folder: string, limits: Limits, turn: { over: boolean }, listed: () => void): Promise<Before | undefined> {
  const built = await builtDirs(folder);
  const seen = await walk(folder, limits.files, built);
  listed();
  if (!seen) return undefined;
  const s = store(folder);
  await Promise.all([fs.mkdir(s.blobs, { recursive: true }), fs.mkdir(s.turns, { recursive: true })]);
  await prune(folder, limits);
  const old = (await readJson<Index>(s.index)) ?? {};
  const kept = new Set(await fs.readdir(s.blobs));
  const index: Index = {};
  let total = 0;
  const pending: Array<[string, Stats]> = [];
  for (const [rel, st] of seen.files) {
    const o = Object.hasOwn(old, rel) ? old[rel] : undefined;
    index[rel] = stampOf(st);
    if (o?.blob && kept.has(o.blob) && same(o, stampOf(st))) {
      index[rel].blob = o.blob;
      total += st.size;
    } else if (st.size <= limits.fileBytes && !onlyOnline(st) && !holdsSecrets(path.join(folder, rel))) pending.push([rel, st]);
  }
  // Si no cabe todo, primero lo pequeño: así queda cubierto lo más posible.
  pending.sort((a, b) => a[1].size - b[1].size);
  const disk = await fs.statfs(s.dir).catch(() => undefined);
  let free = disk ? disk.bavail * disk.bsize - limits.freeBytes : Infinity;
  const fits = pending.filter(([, st]) => {
    if (total + st.size > limits.totalBytes || st.size > free) return false;
    total += st.size;
    free -= st.size;
    return true;
  });
  await each(fits, async ([rel, st]) => {
    if (turn.over) return; // el turno acabó: lo que falte se copia en el siguiente
    const blob = await keep(folder, rel).catch(() => undefined);
    // Alfred puede estar trabajando ya: la copia vale solo si el archivo seguía como estaba.
    if (blob && same(await fs.lstat(path.join(folder, rel)).then(stampOf, () => null), stampOf(st))) index[rel].blob = blob;
  });
  await writeJson(s.index, index);
  return { index, dirs: seen.dirs, built };
}

async function compare(folder: string, before: Before, limits: Limits): Promise<ChangesEvent | undefined> {
  // El tope de archivos es para copiar; para mirar qué cambió se deja margen a lo que creó este turno.
  const seen = await walk(folder, limits.files * 2, new Set([...before.built, ...(await builtDirs(folder))]));
  if (!seen) return undefined;
  const s = store(folder);
  const cambios: Change[] = [];
  const sinCopia: string[] = [];
  const touched: Array<[string, Stats]> = [];
  for (const [rel, st] of seen.files) {
    const o = Object.hasOwn(before.index, rel) ? before.index[rel] : undefined;
    if (!o) cambios.push({ archivo: rel, tipo: "creado", antes: null, despues: null, ahora: stampOf(st) });
    else if (!same(o, stampOf(st))) touched.push([rel, st]);
  }
  await each(touched, async ([rel, st]) => {
    const blob = before.index[rel].blob;
    if (!blob) return void sinCopia.push(rel);
    // Guardado otra vez con lo mismo dentro: no es un cambio.
    if (st.size === before.index[rel].size && (await sameContent(path.join(s.blobs, blob), path.join(folder, rel)))) return;
    cambios.push({ archivo: rel, tipo: "cambiado", antes: blob, despues: null, ahora: stampOf(st) });
  });
  for (const [rel, o] of Object.entries(before.index)) {
    if (seen.files.has(rel)) continue;
    // Que no salga en el recorrido no prueba que se borró (una carpeta que no se dejó leer): se mira.
    if (await fs.lstat(path.join(folder, rel)).then(() => true, (e: NodeJS.ErrnoException) => e.code !== "ENOENT" && e.code !== "ENOTDIR")) continue;
    if (o.blob) cambios.push({ archivo: rel, tipo: "borrado", antes: o.blob, despues: null, ahora: null });
    else sinCopia.push(rel);
  }
  if (!cambios.length && !sinCopia.length) return undefined;
  cambios.sort((a, b) => a.archivo.localeCompare(b.archivo));
  const known = new Set(before.dirs);
  const turn: Turn = { id: randomUUID(), folder: path.resolve(folder), at: Date.now(), deshecho: false, cambios, carpetas: seen.dirs.filter((d) => !known.has(d)) };
  await writeJson(path.join(s.turns, `${turn.id}.json`), turn);
  return { id: turn.id, carpeta: turn.folder, cambios: cambios.slice(0, 200).map(({ archivo, tipo }) => ({ archivo, tipo })), total: cambios.length, sinCopia: sinCopia.sort().slice(0, 50) };
}

/** Devuelve los archivos a como estaban antes de esa petición o, si ya se deshizo, los vuelve a poner. */
export function toggleTurn(folder: string, id: string): Promise<UndoResult> {
  return inOrder(folder, async () => {
    const s = store(folder);
    const file = path.join(s.turns, `${id}.json`);
    const turn = UUID.test(id) ? await readJson<Turn>(file) : undefined;
    if (!turn || keyOf(turn.folder) !== keyOf(folder)) return { id, deshecho: false, hechos: 0, saltados: [], error: `Ya no hay copia de esa petición (se guardan ${LIMITS.days} días).` };
    const undoing = !turn.deshecho;
    const base = await fs.realpath(folder);
    const saltados: UndoResult["saltados"] = [];
    let hechos = 0;
    if (!undoing) for (const d of turn.carpetas) await fs.mkdir(path.join(base, d), { recursive: true }).catch(() => undefined);
    await each(turn.cambios, async (c) => {
      // Lo que no se pudo deshacer no hay que rehacerlo.
      if (!!c.vuelto === undoing) return;
      const to = path.join(base, c.archivo);
      try {
        const st = await fs.lstat(to).catch((e: NodeJS.ErrnoException) => {
          if (e.code === "ENOENT" || e.code === "ENOTDIR") return undefined;
          throw e;
        });
        // Lo que cambió después (la persona u otra petición) no se pisa.
        if (!same(st?.isFile() ? stampOf(st) : null, c.ahora) || (st && !st.isFile())) return void saltados.push({ archivo: c.archivo, porque: "cambió después" });
        const exists = c.ahora !== null;
        const target = undoing ? c.antes : c.despues;
        if (exists) {
          // Ni leer ni escribir a través de una carpeta que ahora es un enlace a otro sitio.
          if (!inside(base, await fs.realpath(to))) return void saltados.push({ archivo: c.archivo, porque: "su carpeta ahora lleva a otro sitio" });
          const copy = await keep(folder, c.archivo);
          if (undoing) c.despues = copy;
          else c.antes = copy;
        }
        if (target === null) await fs.unlink(to);
        else {
          await fs.mkdir(path.dirname(to), { recursive: true });
          if (!inside(base, await fs.realpath(path.dirname(to)))) return void saltados.push({ archivo: c.archivo, porque: "su carpeta ahora lleva a otro sitio" });
          await fs.copyFile(path.join(s.blobs, target), to);
        }
        c.ahora = target === null ? null : stampOf(await fs.lstat(to));
        c.vuelto = undoing;
        hechos++;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        saltados.push({ archivo: c.archivo, porque: code === "EBUSY" || code === "EPERM" || code === "EACCES" ? "está abierto en otro programa o protegido" : String((e as Error).message ?? e) });
      }
    });
    // Las carpetas que creó Alfred y quedaron vacías se quitan; si tienen algo, rmdir falla y se quedan.
    if (undoing) for (const d of [...turn.carpetas].sort((a, b) => b.length - a.length)) await fs.rmdir(path.join(base, d)).catch(() => undefined);
    if (hechos || !turn.cambios.length) turn.deshecho = undoing;
    await writeJson(file, turn);
    return { id, deshecho: turn.deshecho, hechos, saltados: saltados.slice(0, 50) };
  });
}

function inside(base: string, p: string): boolean {
  const rel = path.relative(base, p);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** Quita las peticiones viejas, las copias que ya nadie usa y los almacenes de carpetas sin uso. Solo dentro de «deshacer». */
async function prune(folder: string, limits: Limits): Promise<void> {
  const oldest = Date.now() - limits.days * 86_400_000;
  const s = store(folder);
  const turns: Array<{ file: string; turn: Turn }> = [];
  for (const name of await fs.readdir(s.turns)) {
    const file = path.join(s.turns, name);
    const turn = name.endsWith(".json") ? await readJson<Turn>(file) : undefined;
    if (turn) turns.push({ file, turn });
  }
  turns.sort((a, b) => b.turn.at - a.turn.at);
  const live = turns.filter((t, i) => i < limits.turns && t.turn.at >= oldest);
  for (const t of turns) if (!live.includes(t)) await fs.unlink(t.file).catch(() => undefined);
  const used = new Set(Object.values((await readJson<Index>(s.index)) ?? {}).map((e) => e.blob));
  for (const { turn } of live) for (const c of turn.cambios) used.add(c.antes ?? undefined).add(c.despues ?? undefined);
  await each((await fs.readdir(s.blobs)).filter((b) => UUID.test(b) && !used.has(b)), async (b) => { await fs.unlink(path.join(s.blobs, b)).catch(() => undefined); });
  for (const name of await fs.readdir(root())) {
    if (!/^[0-9a-f]{24}$/.test(name) || name === keyOf(folder)) continue;
    const dir = path.join(root(), name);
    const last = await fs.stat(path.join(dir, "indice.json")).catch(() => undefined);
    if (last && last.mtimeMs < oldest) await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
