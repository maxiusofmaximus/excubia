import { describe, expect, it } from "vitest";
import { encodeWav, micError } from "./voice";

describe("dictado: WAV para el motor local", () => {
  it("cabecera RIFF/WAVE PCM 16 bits mono a 16 kHz y muestras recortadas", () => {
    const wav = encodeWav(new Float32Array([0, 1, -1, 2]), 16000);
    const v = new DataView(wav.buffer);
    const str = (a: number, n: number) => String.fromCharCode(...wav.subarray(a, a + n));
    expect([str(0, 4), str(8, 4), str(12, 4), str(36, 4)]).toEqual(["RIFF", "WAVE", "fmt ", "data"]);
    expect([v.getUint16(20, true), v.getUint16(22, true), v.getUint32(24, true), v.getUint16(34, true)]).toEqual([1, 1, 16000, 16]);
    expect(v.getUint32(40, true)).toBe(8);
    expect([v.getInt16(44, true), v.getInt16(46, true), v.getInt16(48, true), v.getInt16(50, true)]).toEqual([0, 32767, -32767, 32767]);
    expect(wav.length).toBe(52);
  });
});

describe("dictado: mensajes del micrófono", () => {
  it("dice qué pasa y solo ofrece los ajustes cuando Windows lo bloquea", () => {
    expect(micError({ name: "NotFoundError" }).privacy).toBeFalsy();
    expect(micError({ name: "NotFoundError" }).message).toContain("Conecta uno");
    expect(micError({ name: "NotReadableError" }).message).toContain("Otra aplicación");
    expect(micError({ name: "NotAllowedError" })).toMatchObject({ privacy: true });
    expect(micError(null).message).not.toMatch(/localhost|getUserMedia/);
  });
});
