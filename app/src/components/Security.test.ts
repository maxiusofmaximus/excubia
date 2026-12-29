import { describe, expect, it } from "vitest";
import { arrange, type Program, signature, title, unseen } from "./Security";

const p = (o: Partial<Program>): Program => ({ id: "x", nombre: "a.exe", ruta: "C:\\a.exe", descripcion: "", empresa: "", firma: "Valid", firmante: "A", desde: 0, en_marcha: 0, lo_abrio: [], arranca: [], conexiones: [], windows: false, nivel: "normal", motivos: [], ...o });
const start = [{ tipo: "tarea", nombre: "Actualizador", orden: "" }];
const names = (l: Program[]) => l.map((x) => x.nombre);

describe("Seguridad", () => {
  const all = [p({ nombre: "raro", nivel: "atencion", en_marcha: 1 }), p({ nombre: "mio", nivel: "revisar", conocido: true, arranca: start }), p({ nombre: "win", windows: true, arranca: start }), p({ nombre: "red", conexiones: ["1.1.1.1:443"] })];

  it("lo señalado va aparte, y lo que ya conoces vuelve con el resto", () => {
    expect(names(arrange(all, "arrancan", "").look)).toEqual(["raro"]);
    expect(names(arrange(all, "arrancan", "").rest)).toEqual(["mio"]);
    expect(names(arrange(all, "windows", "").rest)).toEqual(["win"]);
    expect(names(arrange(all, "internet", "").rest)).toEqual(["red"]);
  });

  it("al buscar mira en todo, sin importar el filtro", () => {
    expect(names(arrange(all, "internet", "actualizador").rest)).toEqual(["mio", "win"]);
  });

  it("la firma dice quién, nunca «seguro»", () => {
    expect(signature({ ruta: "", firma: "Valid", firmante: "Marketing LLC" })).toBe("Firmado por Marketing LLC");
    expect(signature({ ruta: "", firma: "HashMismatch", firmante: "X" })).toBe("Firma no válida");
    expect(signature({ ruta: "C:\\Windows\\wscript.exe", firma: "Valid", firmante: "Microsoft Windows", lanzador: true })).not.toContain("Microsoft");
  });

  it("lo que un programa dice ser no tapa su nombre si hay algo que mirar", () => {
    const says = { nombre: "x.exe", descripcion: "Microsoft Windows" };
    expect(title(p(says))).toBe("Microsoft Windows");
    expect([title(p({ ...says, nivel: "atencion" })), title(p({ ...says, firma: "NotSigned" })), title(p({ ...says, lanzador: true }))]).toEqual(["x.exe", "x.exe", "x.exe"]);
  });

  it("el menú cuenta solo lo no visto", () => {
    const n = { cuando: 1, titulo: "", detalle: "", programa: "" };
    expect(unseen({ revisado: 1, programas: [], vigilar: true, novedades: [{ ...n, vista: true }, { ...n, vista: false }] })).toBe(1);
    expect(unseen(undefined)).toBe(0);
  });
});
