import { describe, expect, it } from "vitest";
import { lastQuestion, spoken, TurnDetector, type Heard } from "./talk";

const N = 1600;
/** Una décima de segundo de ruido con ese volumen. */
const frame = (level: number) => Float32Array.from({ length: N }, (_, i) => (i % 2 ? level : -level));
const run = (d: TurnDetector, levels: number[], alfred = false): Heard[] => levels.map((l) => d.push(frame(l), alfred)).filter((h) => h !== undefined);
const times = (n: number, level: number) => Array<number>(n).fill(level);

describe("turnos de voz", () => {
  it("cierra el turno cuando te callas y guarda el principio", () => {
    const heard = run(new TurnDetector(), [...times(20, 0.002), ...times(15, 0.1), ...times(12, 0.002)]);
    expect(heard[0]).toBe("start");
    expect(heard).toHaveLength(2);
    // La voz, el silencio final y algo de antes de empezar.
    expect((heard[1] as Float32Array).length).toBeGreaterThan(25 * N);
  });

  it("una pausa corta no parte la frase", () => {
    const heard = run(new TurnDetector(), [...times(10, 0.002), ...times(10, 0.1), ...times(6, 0.002), ...times(10, 0.1), ...times(12, 0.002)]);
    expect(heard).toHaveLength(2);
  });

  it("un golpe no es un turno", () => {
    expect(run(new TurnDetector(), [...times(10, 0.002), ...times(2, 0.2), ...times(12, 0.002)])).toEqual(["start", "discard"]);
  });

  it("el ruido de fondo constante no abre turnos", () => {
    expect(run(new TurnDetector(), times(300, 0.009))).toEqual([]);
  });

  it("el eco flojo de Alfred no le corta, tu voz sí", () => {
    const d = new TurnDetector();
    run(d, times(20, 0.002), true);
    expect(run(d, times(20, 0.025), true)).toEqual([]);
    expect(run(d, times(6, 0.15), true)).toEqual(["start"]);
  });
});

describe("lo que dice en voz alta", () => {
  it("lee entera una respuesta corta y resume una larga por frases", () => {
    expect(spoken("Listo.")).toBe("Listo.");
    // Si no, en el modo conversación nadie sabría que Alfred espera una respuesta.
    expect(spoken(`${"Una frase. ".repeat(100)}\n\nEstá todo listo. ¿Lo publico?`)).toMatch(/en pantalla\.\n\n¿Lo publico\?$/);
    expect(lastQuestion("¿Qué pasó? Nada grave.")).toBe("");
    const long = spoken("Esta es una frase cualquiera. ".repeat(60));
    expect(long.length).toBeLessThan(760);
    expect(long).toMatch(/cualquiera\.\n\nLo demás lo tienes en pantalla\.$/);
  });
});
