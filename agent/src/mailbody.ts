// El cuerpo de los correos: lo que escribe Alfred (texto) pasa a un HTML que hace Excubia, y lo que llega (HTML)
// pasa a texto para leerlo. En el HTML que sale no hay nada que Alfred pueda colar: todo su texto va escapado, sin
// enlaces ocultos, imágenes remotas ni nada que avise a terceros de que el correo se abrió.

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Negrita con **así**, y nada más del markdown: el resto queda tal cual (escapado). */
const inline = (s: string) => esc(s).replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>");

const BULLET = /^\s*[-*•]\s+(.*)$/;
const NUMBER = /^\s*\d+[.)]\s+(.*)$/;
/** Un número solo en su línea («1.»), como quedó en el correo de la bitácora: se une con la línea siguiente. */
const LONE_NUMBER = /^\s*\d+[.)]\s*$/;

/**
 * Texto → HTML de correo. Párrafos separados por una línea en blanco; dentro de un párrafo, cada salto de línea se
 * respeta. Las líneas con «- » son viñetas; las numeradas, lista numerada (si es un solo punto, viñeta: «1.» solo
 * no dice nada).
 */
export function textToHtml(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  for (let i = 0; i < lines.length - 1; i++) {
    if (LONE_NUMBER.test(lines[i])) {
      let j = i + 1;
      while (j < lines.length && !lines[j].trim()) j++;
      if (j < lines.length) {
        lines.splice(i, j - i + 1, `${lines[i].trim()} ${lines[j].trim()}`);
      }
    }
  }
  const blocks: string[] = [];
  let para: string[] = [];
  let list: { kind: "ul" | "ol"; items: string[] } | undefined;
  const flushPara = () => {
    if (para.length) blocks.push(`<p style="margin:0 0 12px 0">${para.map(inline).join("<br>")}</p>`);
    para = [];
  };
  const flushList = () => {
    if (!list) return;
    const kind = list.kind === "ol" && list.items.length > 1 ? "ol" : "ul";
    blocks.push(`<${kind} style="margin:0 0 12px 0">${list.items.map((x) => `<li>${inline(x)}</li>`).join("")}</${kind}>`);
    list = undefined;
  };
  for (const line of lines) {
    const b = BULLET.exec(line), n = NUMBER.exec(line);
    if (b || n) {
      flushPara();
      const kind = b ? "ul" : "ol";
      if (list && list.kind !== kind) flushList();
      list ??= { kind, items: [] };
      list.items.push((b ?? n)![1]);
    } else if (!line.trim()) {
      flushPara();
      flushList();
    } else {
      flushList();
      para.push(line);
    }
  }
  flushPara();
  flushList();
  return `<html><body><div style="font-family:Calibri,Arial,sans-serif;font-size:11pt;line-height:1.4">${blocks.join("")}</div></body></html>`;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
export const decodeEntities = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => (e[0] === "#" ? String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENTITIES[e.toLowerCase()] ?? m));

/** HTML → texto legible (sin estilos ni scripts), para que Alfred lea el correo. */
export function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<li\b[^>]*>/gi, "\n- ")
      .replace(/<\/(p|div|tr|h\d|li|ul|ol|table|blockquote)>/gi, "\n")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
