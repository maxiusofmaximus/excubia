import { describe, expect, it } from "vitest";
import { BLOCK_HEAD, humanSize, parseAttachments, withAttachments } from "./attachments";

describe("adjuntos en el mensaje", () => {
  it("el bloque va al final y se separa para pintar fichas", () => {
    const text = withAttachments("Mira esta captura", ["C:\\x\\adjuntos\\1a\\captura.png", "C:\\x\\adjuntos\\1b\\notas.pdf"]);
    expect(text).toContain(BLOCK_HEAD);
    const { body, files } = parseAttachments(text);
    expect(body).toBe("Mira esta captura");
    expect(files.map((f) => f.name)).toEqual(["captura.png", "notas.pdf"]);
  });
  it("sin adjuntos el texto no cambia, y un texto que solo menciona el encabezado no se rompe", () => {
    expect(withAttachments("hola", [])).toBe("hola");
    expect(parseAttachments(`Hablemos de ${BLOCK_HEAD} en el texto`).files).toEqual([]);
    expect(parseAttachments(`a\n\n${BLOCK_HEAD}\nesto no es una lista`).files).toEqual([]);
  });
  it("tamaños legibles", () => {
    expect(humanSize(900)).toBe("900 B");
    expect(humanSize(2048)).toBe("2 KB");
    expect(humanSize(3 * 1024 * 1024)).toBe("3.0 MB");
  });
});
