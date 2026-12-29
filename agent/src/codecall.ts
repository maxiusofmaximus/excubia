// Opencode llama a las integraciones desde código. Si el código es una sola llamada con datos fijos, se lee para que la
// tarjeta diga lo mismo que con los demás motores. Con cualquier otra cosa no se adivina: se enseña el código entero.

const FAIL = Symbol("no es un literal");
const ESC: Record<string, string> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", "\\": "\\", "'": "'", '"': '"', "`": "`", "/": "/" };

/** Lee un valor literal de JavaScript desde `i` (sin ejecutar nada). Lanza FAIL si hay algo que no sea un dato fijo. */
function literal(s: string, start: number, known: Map<string, unknown> = new Map()): [unknown, number] {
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
        if (!key || key === "__proto__") throw FAIL;
        if (/[,}]/.test(s[i] ?? "") && known.has(key)) out[key] = known.get(key); // «{ fileId }»
        else if (s[i++] === ":") out[key] = value();
        else throw FAIL;
        ws();
        if (s[i] === ",") i++;
        else if (s[i] !== "}") throw FAIL;
      }
    }
    const word = /^(?:true|false|null|-?\d+(?:\.\d+)?)(?![\w$.])/.exec(s.slice(i, i + 40))?.[0];
    if (!word) {
      const name = /^[A-Za-z_$][\w$]*/.exec(s.slice(i, i + 100))?.[0] ?? "";
      if (!known.has(name)) throw FAIL;
      i += name.length;
      return known.get(name);
    }
    i += word.length;
    return JSON.parse(word);
  };
  const v = value();
  return [v, i];
}

/** La única llamada del código («const r = await tools.gmail.send_message({…}); return r;») con sus datos, o nada. */
export function simpleCall(code: string): { tool: string; input: Record<string, unknown> } | undefined {
  try {
    // Antes, como mucho, un «try {» y constantes con datos fijos («const id = "…";»), que se ponen en su sitio.
    const known = new Map<string, unknown>();
    let at = 0;
    let inTry = false;
    for (;;) {
      const rest = code.slice(at);
      const open = inTry ? null : /^\s*try\s*\{/.exec(rest);
      if (open) { inTry = true; at += open[0].length; continue; }
      const c = /^\s*const\s+([A-Za-z_$][\w$]*)\s*=\s*(?=["'`[{\d-])/.exec(rest);
      if (!c) break;
      const [v, stop] = literal(code, at + c[0].length, known);
      const semi = /^\s*;/.exec(code.slice(stop));
      if (!semi || known.has(c[1])) return undefined;
      known.set(c[1], v);
      at = stop + semi[0].length;
    }
    const m = /^\s*(?:(?:const|let|var)\s+[\w$]+\s*=\s*|return\s+)?(?:await\s+)?tools\s*\.\s*([A-Za-z_$][\w$]*)\s*(?:\.\s*([A-Za-z_$][\w$]*)|\[\s*(["'`])([^"'`\\]+)\3\s*\])\s*\(/.exec(code.slice(at));
    if (!m) return undefined;
    const [input, end] = literal(code, at + m[0].length, known);
    if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
    // Después, como mucho, devolver el resultado o el error: nada que repita la llamada o haga otra cosa.
    const tail = code.slice(end).replace(/\b(?:String|JSON\.stringify)\(([^()`]*)\)/g, "$1").replace(/\.slice\(\s*\d+\s*(?:,\s*\d+\s*)?\)/g, "");
    if (/\b(?:tools|new|await|yield|import)\b|=/.test(tail)) return undefined;
    const plainEnd = /^\s*\)\s*;?\s*(?:return\s+[^;()`]+;?\s*)?$/;
    const tryEnd = /^\s*\)\s*;?\s*(?:return\s+[^;()`]+;?\s*)?\}\s*catch\s*(?:\(\s*[\w$]+\s*\)\s*)?\{\s*(?:return\s+[^;()`]+;?\s*)?\}\s*;?\s*$/;
    if (!(inTry ? tryEnd : plainEnd).test(tail)) return undefined;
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
