import { describe, expect, it } from "vitest";
import { emptyLive, liveText, liveUrl, pcmBase64, readLive } from "./live";
import { audioSrc, chunks, speakable } from "./speech";

describe("leer en voz alta", () => {
  it("quita las marcas, el código y las direcciones", () => {
    const said = speakable("## Resumen\n\n- **Hecho:** mira [tu web](https://x.dev/a_b)\n- [x] `npm test`\n\n```js\nborrar()\n```\nVe a https://y.dev/z");
    expect(said).toBe("Resumen.\nHecho: mira tu web\nnpm test\nAquí hay un bloque de código.\nVe a el enlace");
  });
  it("lee las tablas por filas y no toca los nombres con guion bajo", () => {
    expect(speakable("| Plan | Precio |\n|---|---|\n| Uno | 5 € |\nusa mi_archivo_final")).toBe("Plan, Precio.\nUno, 5 €.\nusa mi_archivo_final");
  });
  it("de una ruta dice el nombre, y se calla los códigos y los dibujos", () => {
    expect(speakable("Está en `C:\\Users\\ana\\Mis cosas\\informe.pdf` y en src/lib/voz.ts.")).toBe("Está en informe.pdf y en voz.ts.");
    expect(speakable("Subido (c9d76a9) ✅ a las 10")).toBe("Subido a las 10");
    expect(speakable("Unos 80 km/h el 24/12/2026, con y/o sin él: 1234567")).toBe("Unos 80 km/h el 24/12/2026, con y/o sin él: 1234567");
  });
  it("parte por frases sin perder nada", () => {
    const text = "Una frase corta. ".repeat(80).trim();
    const parts = chunks(text);
    expect(parts[0].length).toBeLessThanOrEqual(160);
    expect(parts.every((p) => p.length <= 600)).toBe(true);
    expect(parts.join(" ")).toBe(text);
    expect(chunks("La versión 3.2.0 cuesta 1.500 pesos.")).toEqual(["La versión 3.2.0 cuesta 1.500 pesos."]);
    expect(chunks("palabra ".repeat(300)).every((p) => p.length <= 600)).toBe(true);
    expect(chunks("")).toEqual([]);
  });
});

describe("dictado en vivo", () => {
  it("junta lo cerrado con lo que se está diciendo", () => {
    let t = readLive(emptyLive, { message_type: "partial_transcript", text: "Hola Alf" });
    expect(liveText(t)).toBe("Hola Alf");
    t = readLive(t, { message_type: "committed_transcript", text: "Hola, Alfred. " });
    t = readLive(t, { message_type: "partial_transcript", text: "¿Qué" });
    expect(liveText(t)).toBe("Hola, Alfred. ¿Qué");
    expect(readLive(t, { message_type: "session_started" })).toBe(t);
  });
  it("distingue un fallo de un aviso sin importancia", () => {
    expect(readLive(emptyLive, { message_type: "quota_exceeded", error: "x" }).error).toBe("quota_exceeded");
    expect(readLive(emptyLive, { message_type: "insufficient_audio_activity", error: "x" }).error).toBeUndefined();
  });
  it("arma la dirección y el audio", () => {
    const u = new URL(liveUrl("p&1"));
    expect([u.searchParams.get("token"), u.searchParams.get("model_id"), u.searchParams.get("audio_format")]).toEqual(["p&1", "scribe_v3_live", "pcm_16000"]);
    expect([...atob(pcmBase64(new Float32Array([0, 1, -2])))].map((c) => c.charCodeAt(0))).toEqual([0, 0, 0xff, 0x7f, 0x01, 0x80]);
  });
});

it("reconoce si el audio es de ElevenLabs (MP3) o de este PC (WAV)", () => {
  expect(audioSrc(btoa("RIFF1234WAVE"))).toMatch(/^data:audio\/wav;/);
  expect(audioSrc(btoa("ID3abc"))).toMatch(/^data:audio\/mpeg;/);
});
