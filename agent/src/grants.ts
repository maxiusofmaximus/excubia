// Carpetas concedidas, sus reglas «permitir siempre» y sus reglas «Nunca», guardadas en disco.
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

interface Grant { folder: string; grantedAt: string; rules: string[]; never?: string[] }
interface Data { version: 1; grants: Grant[]; /** Reglas «permitir siempre» de las conversaciones sin carpeta. */ general?: string[] }

const norm = (p: string) => (process.platform === "win32" ? p.toLowerCase() : p);

/** Ruta real (resuelve .., symlinks y mayúsculas en Windows); si no existe, la ruta absoluta. */
function canonical(p: string): string {
  const abs = path.resolve(p);
  try {
    return realpathSync.native(abs);
  } catch {
    return abs;
  }
}

function inside(base: string, target: string): boolean {
  const rel = path.relative(norm(base), norm(target));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export class GrantStore {
  private file: string;
  private data: Data;

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.file = path.join(dataDir, "carpetas.json");
    this.data = existsSync(this.file) ? (JSON.parse(readFileSync(this.file, "utf8")) as Data) : { version: 1, grants: [] };
  }

  private save(): void {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    renameSync(tmp, this.file);
  }

  /** La concesión que cubre esta ruta, si hay alguna. */
  private find(target: string): Grant | undefined {
    const t = canonical(target);
    return this.data.grants.find((g) => inside(g.folder, t));
  }

  list(): Array<{ folder: string; grantedAt: string; rules: string[]; never: string[] }> {
    return this.data.grants.map((g) => ({ ...g, rules: [...g.rules], never: [...(g.never ?? [])] }));
  }

  /** Reglas «Nunca» de la carpeta que cubre esta ruta. */
  never(target: string): string[] {
    return [...(this.find(target)?.never ?? [])];
  }

  addNever(folder: string, pattern: string): void {
    const g = this.find(folder);
    const p = pattern.trim();
    if (!g || !p) return;
    g.never ??= [];
    if (!g.never.includes(p)) {
      g.never.push(p);
      this.save();
    }
  }

  removeNever(folder: string, pattern: string): void {
    const g = this.find(folder);
    if (!g?.never) return;
    g.never = g.never.filter((n) => n !== pattern);
    this.save();
  }

  isGranted(target: string): boolean {
    return this.find(target) !== undefined;
  }

  grant(folder: string): string {
    if (!existsSync(folder)) throw new Error(`La carpeta no existe: ${folder}`);
    const real = canonical(folder);
    if (!this.data.grants.some((g) => norm(g.folder) === norm(real))) {
      this.data.grants.push({ folder: real, grantedAt: new Date().toISOString(), rules: [] });
      this.save();
    }
    return real;
  }

  revoke(folder: string): void {
    const real = norm(canonical(folder));
    this.data.grants = this.data.grants.filter((g) => norm(g.folder) !== real);
    this.save();
  }

  allowAlways(folder: string, rule: string): void {
    const g = this.find(folder);
    if (g && !g.rules.includes(rule)) {
      g.rules.push(rule);
      this.save();
    }
  }

  isAllowedAlways(folder: string, rule: string): boolean {
    return this.find(folder)?.rules.includes(rule) ?? false;
  }

  /** Quita una regla «siempre» (la persona la revisa y la retira). Sin carpeta: la de las conversaciones sin carpeta. */
  removeRule(folder: string | undefined, rule: string): void {
    if (!folder) this.data.general = (this.data.general ?? []).filter((r) => r !== rule);
    else {
      const g = this.find(folder);
      if (!g) return;
      g.rules = g.rules.filter((r) => r !== rule);
    }
    this.save();
  }

  allowGeneral(rule: string): void {
    this.data.general ??= [];
    if (!this.data.general.includes(rule)) {
      this.data.general.push(rule);
      this.save();
    }
  }

  isAllowedGeneral(rule: string): boolean {
    return this.data.general?.includes(rule) ?? false;
  }

  generalRules(): string[] {
    return [...(this.data.general ?? [])];
  }
}
