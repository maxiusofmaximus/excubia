import { describe, expect, it } from "vitest";
import { commandDeletes, deleteNote, deletes, sqlDeletes } from "./deletes.ts";

describe("la tarjeta dice qué borra un comando", () => {
  it.each([
    ["rm -rf dist build", ["dist", "build"]],
    ['Remove-Item -Recurse -Force "C:\\Mis cosas\\x" -ErrorAction SilentlyContinue', ["C:\\Mis cosas\\x"]],
    ["cd /d/x && del /q /s viejo.txt", ["viejo.txt"]],
    ["Remove-Item Env:NOFOG, C:\\x\\a.png", ["C:\\x\\a.png"]],
    ["$env:NOFOG=1; blender -b x; Remove-Item Env:NOFOG -ErrorAction SilentlyContinue", []],
    ["ls && rm a.txt > /dev/null", ["a.txt"]],
    ["Get-ChildItem *.log | Remove-Item", ["lo que le pase la orden anterior"]],
    ["Get-ChildItem | ForEach-Object { Remove-Item $_ }", ["$_"]],
    ["git push origin --delete vieja", ["una rama o etiqueta del repositorio remoto"]],
    ["git push origin :vieja", ["una rama o etiqueta del repositorio remoto"]],
    ["git push --force", ["historial del repositorio remoto (lo sobrescribe)"]],
    ["gh repo delete yo/x --yes", ["un repositorio entero de GitHub"]],
    ["ssh servidor 'rm -rf /srv/x'", ["/srv/x"]],
    ["python -c \"import shutil; shutil.rmtree('x')\"", ["archivos, desde un programa"]],
    ["psql -c \"drop table clientes\"", ["la tabla clientes"]],
  ])("%s", (cmd, what) => expect(commandDeletes(cmd)).toEqual(what));

  it.each(["git commit -m \"rm viejo\"", "git push origin main", "git push origin main:main", "echo rm -rf x", "npm run rm-dist", "git rm --cached a", "grep -r rmtree src", "docker ps", "npm install --global rm"])("no avisa: %s", (cmd) => expect(commandDeletes(cmd)).toEqual([]));

  it("en una consulta distingue unas filas de todas", () => {
    expect(sqlDeletes("delete from notas where id = 1; delete from public.a; -- drop table b\ntruncate c")).toEqual(["filas de notas", "TODAS las filas de public.a", "TODAS las filas de c"]);
    expect(deletes("mcp__supabase_cambios__execute_sql", { query: "alter table x drop column y" })).toEqual(["la columna y"]);
    expect(deletes("mcp__supabase_cambios__execute_sql", { query: "insert into x values (1)" })).toEqual([]);
  });

  it("nombra tres y cuenta el resto", () => {
    expect(deleteNote(["a", "b", "c", "d", "e"])).toBe("ATENCIÓN, BORRA: a, b, c y 2 más.");
    expect(deleteNote([])).toBeUndefined();
  });
});
