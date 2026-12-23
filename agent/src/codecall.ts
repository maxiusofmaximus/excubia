// Opencode llama a las integraciones desde código. Si el código es una sola llamada con datos fijos, se lee para que la
// tarjeta diga lo mismo que con los demás motores. Con cualquier otra cosa no se adivina: se enseña el código entero.

const FAIL = Symbol("no es un literal");
const ESC: Record<string, string> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", "\\": "\\", "'": "'", '"': '"', "`": "`", "/": "/" };

/** Lee un valor literal de JavaScript desde `i` (sin ejecutar nada). Lanza FAIL si hay algo que no sea un dato fijo. */
function literal(s: string, start: number): [unknown, number] {
  let i = start;
  const ws = () => { while (/\s/.test(s[i] ?? "")) i++; };
  const text = (): string => {
    const q = s[i++];
    let out = "";
    for (;;) {
      const c = s[i++];
      if (c === undefined || (q === "`" && c === "$" && s[i] === "{") || (q !== "`" && c === "\n")) throw FAIL;
      if (c === q) return out;
      if (c !== "\\") { out += c; continue; }
      const e = s[i++];
      const hex = /^(?:u\{([0-9a-f]{1,6})\}|u([0-9a-f]{4})|x([0-9a-f]{2}))/i.exec(s.slice(i - 1, i + 9));
      if (hex) {
        const n = parseInt(hex[1] ?? hex[2] ?? hex[3], 16);
        if (n > 0x10ffff) throw FAIL;
        out += String.fromCodePoint(n);
        i += hex[0].length - 1;
      } else if (e in ESC) out += ESC[e];
      else throw FAIL;
    }
  };
  const value = (): unknown => {
    ws();
    const c = s[i] ?? "";
    if (/["'`]/.test(c) && c) return text();
    if (c === "[") {
      const out: unknown[] = [];
      for (i++; ;) {
        ws();
        if (s[i] === "]") { i++; return out; }
        out.push(value());
        ws();
        if (s[i] === ",") i++;
        else if (s[i] !== "]") throw FAIL;
      }
    }
    if (c === "{") {
      const out: Record<string, unknown> = {};
      for (i++; ;) {
        ws();
        if (s[i] === "}") { i++; return out; }
        let key: string;
        if (s[i] === '"' || s[i] === "'") key = text();
        else {
          key = /^[A-Za-z_$][\w$]*/.exec(s.slice(i, i + 100))?.[0] ?? "";
          i += key.length;
        }
        ws();
        if (!key || key === "__proto__" || s[i++] !== ":") throw FAIL;
        out[key] = value();
        ws();
        if (s[i] === ",") i++;
        else if (s[i] !== "}") throw FAIL;
      }
    }
    const word = /^(?:true|false|null|-?\d+(?:\.\d+)?)(?![\w$.])/.exec(s.slice(i, i + 40))?.[0];
    if (!word) throw FAIL;
    i += word.length;
    return JSON.parse(word);
  };
  const v = value();
  return [v, i];
}

/** La única llamada del código («const r = await tools.gmail.send_message({…}); return r;») con sus datos, o nada. */
export function simpleCall(code: string): { tool: string; input: Record<string, unknown> } | undefined {
  const m = /^\s*(?:(?:const|let|var)\s+[\w$]+\s*=\s*|return\s+)?(?:await\s+)?tools\s*\.\s*([A-Za-z_$][\w$]*)\s*(?:\.\s*([A-Za-z_$][\w$]*)|\[\s*(["'`])([^"'`\\]+)\3\s*\])\s*\(/.exec(code);
  if (!m) return undefined;
  try {
    const [input, end] = literal(code, m[0].length);
    if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
    // Después, como mucho, devolver el resultado: nada que repita la llamada o haga otra cosa.
    if (!/^\s*\)\s*;?\s*(?:return\s+(?:[\w$]+(?:\??\.[\w$]+)*|JSON\.stringify\(\s*[\w$]+(?:\??\.[\w$]+)*\s*(?:,\s*null\s*,\s*\d+\s*)?\))\s*;?\s*)?$/.test(code.slice(end))) return undefined;
    return { tool: `mcp__${m[1]}__${m[2] ?? m[4]}`, input: input as Record<string, unknown> };
  } catch (e) {
    if (e === FAIL || e instanceof SyntaxError) return undefined;
    throw e;
  }
}

/** Las direcciones de correo que aparecen en el código, para avisar aunque no se pueda leer entero. */
export function codeAddresses(code: string): string[] {
  return [...new Set(code.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g) ?? [])];
}
