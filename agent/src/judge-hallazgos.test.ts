import { execSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { workSnapshot } from "./check.ts";
import { judgePrompt, parseVerdict, verdictNote } from "./judge.ts";
import { planAllows } from "./policy.ts";

const full = `Voy a mirar.
VEREDICTO: bien
**CORRECCIÓN:** bien
- SEGURIDAD: bien
PRIVACIDAD: mal
RESUMEN: Los nombres siguen en el historial.
HALLAZGO: grave || privacidad || \`docs/plan.md:3\` || El historial guarda nombres reales || Quitar la referencia antigua
HALLAZGO: leve || corrección || - || Dice 16 commits y son 10 ||
SIN COMPROBAR: el push a GitHub`;

describe("el juez, con hallazgos", () => {
  it("separa áreas, hallazgos y lo que no pudo comprobar", () => {
    expect(parseVerdict(full)).toEqual({
      veredicto: "mal", // un grave manda sobre el «bien» del juez
      resumen: "Los nombres siguen en el historial.",
      areas: { correccion: "bien", seguridad: "bien", privacidad: "mal" },
      hallazgos: [
        { nivel: "grave", area: "privacidad", archivo: "docs/plan.md:3", que: "El historial guarda nombres reales", arreglo: "Quitar la referencia antigua" },
        { nivel: "leve", area: "correccion", que: "Dice 16 commits y son 10" },
      ],
      sinComprobar: "el push a GitHub",
    });
  });
  it("solo leves es «revisar»; sin nada, «bien» y sin campos vacíos", () => {
    expect(parseVerdict("VEREDICTO: bien\nRESUMEN: ok\nHALLAZGO: leve || seguridad || a.ts || x || y").veredicto).toBe("revisar");
    expect(parseVerdict("VEREDICTO: bien\nRESUMEN: Hace lo pedido.\nSIN COMPROBAR: nada")).toEqual({ veredicto: "bien", resumen: "Hace lo pedido." });
  });
  it("«mal» sin hallazgos: su explicación es el hallazgo", () => {
    expect(parseVerdict("VEREDICTO: mal\nNo compila.").hallazgos).toEqual([{ nivel: "grave", area: "correccion", que: "No compila." }]);
  });
  it("Alfred recibe cada hallazgo con su arreglo", () => {
    expect(verdictNote("ChatGPT", parseVerdict(full))).toContain("- [grave · privacidad] docs/plan.md:3: El historial guarda nombres reales → Quitar la referencia antigua");
  });
  it("juzga desde el commit de partida y con lo que ejecutó Alfred", () => {
    const p = judgePrompt({ request: "r", reply: "a", base: "abc123", actions: ["Bash: git push"] });
    expect(p).toContain("git diff abc123");
    expect(p).toContain("- Bash: git push");
    expect(judgePrompt({ request: "r", reply: "a", decisions: ["¿Moneda? (Euros / Dólares)"] })).toContain("- ¿Moneda? (Euros / Dólares)");
  });
});

describe("cuándo hay algo que juzgar", () => {
  it("editar otra vez un archivo que ya estaba cambiado cuenta como cambio", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "exc-snap-"));
    const git = (a: string) => execSync(`git -c user.name=t -c user.email=t@t ${a}`, { cwd: dir, stdio: "ignore" });
    git("init"); writeFileSync(path.join(dir, "a.txt"), "1"); git("add ."); git("commit -m a");
    writeFileSync(path.join(dir, "a.txt"), "12");
    const before = workSnapshot(dir);
    expect(workSnapshot(dir)).toBe(before);
    writeFileSync(path.join(dir, "a.txt"), "123");
    expect(workSnapshot(dir)).not.toBe(before);
  });
});

describe("el juez puede consultar GitHub, solo leer", () => {
  const ok = (command: string) => planAllows("Bash", { command });
  it.each(["gh api repos/a/b/branches --jq '.[] | [.name,.commit.sha] | @tsv'", "gh pr view 3", "gh run list", "git rev-list --count main..HEAD"])("sí: %s", (c) => expect(ok(c)).toBe(true));
  it.each(["gh api repos/a/b -X DELETE", "gh api repos/a/b/issues -f title=x", "gh api repos/a/b --method=PATCH", "gh auth token", "gh pr merge 3", "gh api graphql", "gh repo delete a/b", "gh pr view 3; rm a"])("no: %s", (c) => expect(ok(c)).toBe(false));
});
