// Seguridad de un correo que llega, con reglas fijas (no lo decide el modelo), como en el Excubia anterior:
// autenticación (SPF, DKIM, DMARC), dominios de Responder a y Return-Path, enlaces que dicen un sitio y llevan a otro,
// adjunto anunciado que no está, envío masivo; y además rastreadores (píxeles, imágenes remotas) y adjuntos que
// pueden ejecutar algo. «limpio» solo quiere decir que no saltó nada, nunca que el correo sea seguro.
import { decodeEntities } from "./mailbody.ts";

export type Auth = "pass" | "fail" | "softfail" | "neutral" | "none" | "temperror" | "permerror" | "missing";
export type Header = { name: string; value: string };
export type Attachment = { name: string; isInline?: boolean };

const AUTH_VALUES = new Set(["pass", "fail", "softfail", "neutral", "none", "temperror", "permerror"]);
/** Archivos que se ejecutan o llevan macros: no se descargan desde Excubia. */
export const RISKY_EXT = /\.(exe|scr|com|bat|cmd|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|hta|msi|msp|lnk|iso|img|vhd|vhdx|jar|reg|cpl|html?|svg|docm|xlsm|pptm|dotm|xltm|one|chm)$/i;

const domain = (addr: string | undefined) => {
  const m = /@([^\s>]+)>?\s*$/.exec(addr ?? "");
  return m ? m[1].toLowerCase().replace(/[>.]+$/, "") : null;
};

function header(headers: Header[], name: string): string[] {
  return headers.filter((h) => h.name.toLowerCase() === name.toLowerCase()).map((h) => h.value);
}

function authResult(headers: Header[], method: "spf" | "dkim" | "dmarc"): Auth {
  for (const v of header(headers, "Authentication-Results")) {
    const m = new RegExp(`\\b${method}=([a-z]+)`, "i").exec(v);
    if (m) return AUTH_VALUES.has(m[1].toLowerCase()) ? (m[1].toLowerCase() as Auth) : "missing";
  }
  if (method === "spf") {
    const r = header(headers, "Received-SPF")[0];
    const m = r && /^\s*([a-z]+)/i.exec(r);
    if (m && AUTH_VALUES.has(m[1].toLowerCase())) return m[1].toLowerCase() as Auth;
  }
  return "missing";
}

const hostOf = (s: string) => {
  try {
    return new URL(s).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
};

/** Los enlaces del HTML: a dónde llevan de verdad y qué host nombra su texto visible, si nombra alguno. */
export function links(html: string): Array<{ href: string; host: string; shownHost: string | null }> {
  const out: Array<{ href: string; host: string; shownHost: string | null }> = [];
  for (const m of html.matchAll(/<a\b[^>]*\bhref\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = decodeEntities(m[2]).trim();
    if (!/^https?:/i.test(href)) continue;
    const host = hostOf(href);
    if (!host) continue;
    const shown = decodeEntities(m[3].replace(/<[^>]+>/g, "")).trim();
    const sm = /(?:https?:\/\/)?((?:[a-z0-9-]+\.)+[a-z]{2,})(?:[/:?#]|\s|$)/i.exec(shown);
    out.push({ href, host, shownHost: sm ? sm[1].toLowerCase().replace(/^www\./, "") : null });
  }
  return out;
}

/** Imágenes que se cargan de internet al abrir el correo; las de 1×1 u ocultas son píxeles de seguimiento. */
export function trackers(html: string): { remoteImages: number; pixels: string[] } {
  let remoteImages = 0;
  const pixels: string[] = [];
  for (const m of html.matchAll(/<img\b[^>]*>/gi)) {
    const tag = m[0];
    const src = /\bsrc\s*=\s*(["'])(.*?)\1/i.exec(tag)?.[2] ?? "";
    if (!/^https?:/i.test(decodeEntities(src))) continue;
    remoteImages++;
    const tiny = /\b(width|height)\s*=\s*["']?[01](px)?["'\s>]/i.test(tag) || /(width|height)\s*:\s*[01]px/i.test(tag) || /display\s*:\s*none|visibility\s*:\s*hidden/i.test(tag);
    const host = hostOf(decodeEntities(src));
    if (tiny && host && !pixels.includes(host)) pixels.push(host);
  }
  return { remoteImages, pixels };
}

/** Si un dominio es el mismo o un subdominio del otro (correo.banco.com y banco.com). */
const sameSite = (a: string, b: string) => a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);

export type Check = {
  nivel: "posible_phishing" | "sospechoso" | "masivo" | "desconocido" | "limpio";
  senales: string[];
  autenticacion: { spf: Auth; dkim: Auth; dmarc: Auth };
  dominios: { de: string | null; responderA: string | null; returnPath: string | null };
  enlacesEngañosos: Array<{ dice: string; lleva: string }>;
  rastreadores: { imagenesRemotas: number; pixeles: string[] };
  adjuntosPeligrosos: string[];
};

export function checkMail(m: { from?: string; headers: Header[]; html: string; text: string; attachments: Attachment[] }): Check {
  const auth = { spf: authResult(m.headers, "spf"), dkim: authResult(m.headers, "dkim"), dmarc: authResult(m.headers, "dmarc") };
  const de = domain(m.from);
  const replyTo = domain(header(m.headers, "Reply-To")[0]?.split(",")[0]);
  const returnPath = domain(header(m.headers, "Return-Path")[0]);
  const replyDiffers = !!(de && replyTo && !sameSite(de, replyTo));
  const returnDiffers = !!(de && returnPath && !sameSite(de, returnPath));
  const deceptive = links(m.html).filter((l) => l.shownHost && !sameSite(l.shownHost, l.host)).map((l) => ({ dice: l.shownHost!, lleva: l.host }));
  const real = m.attachments.filter((a) => !a.isInline);
  const claimsAttachment = /\b(adjunt[oa]s?|adjuntamos|adjunto|attached|attachment)\b/i.test(m.text) && real.length === 0;
  const unsubscribe = header(m.headers, "List-Unsubscribe").length > 0;
  const bulk = unsubscribe || /^(bulk|list|junk)$/i.test(header(m.headers, "Precedence")[0]?.trim() ?? "");
  const t = trackers(m.html);
  const risky = real.map((a) => a.name).filter((n) => RISKY_EXT.test(n));

  const senales: string[] = [];
  const failed = (x: Auth) => x === "fail" || x === "softfail";
  if (failed(auth.spf) && failed(auth.dkim) && failed(auth.dmarc)) senales.push("autenticación fallida (SPF, DKIM y DMARC)");
  else {
    if (failed(auth.dmarc)) senales.push("DMARC falla");
    if (failed(auth.spf)) senales.push("SPF falla");
    if (failed(auth.dkim)) senales.push("DKIM falla");
  }
  if (replyDiffers) senales.push(`«Responder a» va a otro dominio (${replyTo})`);
  if (returnDiffers) senales.push(`Return-Path de otro dominio (${returnPath})`);
  if (deceptive.length) senales.push("enlace que dice un sitio y lleva a otro");
  if (claimsAttachment) senales.push("dice que trae un adjunto y no trae ninguno");
  if (risky.length) senales.push(`adjunto que puede ejecutar algo (${risky.join(", ")})`);
  if (t.pixels.length) senales.push(`píxel de seguimiento (${t.pixels.join(", ")}): avisa al remitente de que lo abriste`);
  if (bulk) senales.push("envío masivo");

  const allPass = auth.spf === "pass" && auth.dkim === "pass" && auth.dmarc === "pass";
  const anyFail = failed(auth.spf) || failed(auth.dkim) || failed(auth.dmarc);
  const odd = replyDiffers || returnDiffers || deceptive.length > 0 || claimsAttachment;
  let nivel: Check["nivel"];
  if ((failed(auth.spf) && failed(auth.dkim) && failed(auth.dmarc)) || (auth.dmarc === "fail" && odd) || risky.length) nivel = "posible_phishing";
  else if (anyFail || claimsAttachment || (odd && !(bulk && allPass))) nivel = "sospechoso";
  else if (bulk) nivel = "masivo";
  else if ([auth.spf, auth.dkim, auth.dmarc].every((x) => x === "missing" || x === "none")) nivel = "desconocido";
  else nivel = "limpio";

  return { nivel, senales, autenticacion: auth, dominios: { de, responderA: replyTo, returnPath }, enlacesEngañosos: deceptive.slice(0, 10), rastreadores: { imagenesRemotas: t.remoteImages, pixeles: t.pixels }, adjuntosPeligrosos: risky };
}
