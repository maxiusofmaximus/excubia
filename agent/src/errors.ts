// Un fallo del motor nunca se presenta como un final normal: tiene nombre y dice qué hacer.
import type { SDKAssistantMessageError } from "@anthropic-ai/claude-agent-sdk";

export type EngineErrorKind = "sin_cuota" | "sin_sesion" | "ocupado" | "tope" | "motor";

export interface EngineError {
  kind: EngineErrorKind;
  titulo: string;
  queHacer: string;
  detalle?: string;
}

const MESSAGES: Record<EngineErrorKind, Omit<EngineError, "kind" | "detalle">> = {
  sin_cuota: {
    titulo: "El motor se quedó sin cuota",
    queHacer: "Recarga saldo o espera a que se renueve el límite, y pulsa Reintentar.",
  },
  sin_sesion: {
    titulo: "El motor no tiene sesión iniciada",
    queHacer: "Conecta la cuenta del motor aquí debajo (o en Ajustes › Motores) y pulsa «Reintentar».",
  },
  ocupado: {
    titulo: "El motor está saturado ahora mismo",
    queHacer: "Espera un par de minutos y pulsa Reintentar; el trabajo hecho se conserva.",
  },
  tope: {
    titulo: "La tarea llegó al tope de pasos",
    queHacer: "Revisa lo hecho hasta ahora y pide que continúe si va por buen camino.",
  },
  motor: {
    titulo: "El motor falló",
    queHacer: "Mira el detalle técnico y pulsa Reintentar; si se repite, avisa con el detalle.",
  },
};

const BY_ASSISTANT_ERROR: Partial<Record<SDKAssistantMessageError, EngineErrorKind>> = {
  billing_error: "sin_cuota",
  authentication_failed: "sin_sesion",
  oauth_org_not_allowed: "sin_sesion",
  account_on_hold: "sin_sesion",
  verification_required: "sin_sesion",
  cloud_credential_error: "sin_sesion",
  rate_limit: "ocupado",
  overloaded: "ocupado",
};

const BY_TEXT: Array<[RegExp, EngineErrorKind]> = [
  [/credit balance|billing|quota|usage limit|limit reached|hit your limit|no free usage|insufficient/i, "sin_cuota"],
  [/api key|authenticat|unauthori[sz]ed|\b401\b|\/login|not logged in/i, "sin_sesion"],
  [/rate.?limit|\b429\b|overloaded|\b529\b/i, "ocupado"],
  [/maximum number of turns|max.?turns|max_budget/i, "tope"],
];

export function classifyEngineError(source: {
  assistantError?: SDKAssistantMessageError;
  text?: string;
}): EngineError {
  let kind: EngineErrorKind = "motor";
  if (source.assistantError && BY_ASSISTANT_ERROR[source.assistantError]) {
    kind = BY_ASSISTANT_ERROR[source.assistantError]!;
  } else if (source.text) {
    kind = BY_TEXT.find(([re]) => re.test(source.text!))?.[1] ?? "motor";
  }
  // La cuenta está conectada pero el proveedor no acepta la clave (Opencode lo dice así): decirlo claro.
  if (kind === "sin_sesion" && /provider authentication|\b401\b|unauthori[sz]ed|invalid api key|authorization failed/i.test(source.text ?? ""))
    return { kind, titulo: "El proveedor rechazó la clave", queHacer: "Revisa la clave en Ajustes › Motores (completa, sin espacios) y guárdala de nuevo; después pulsa «Reintentar».", detalle: source.text };
  // Límite de uso con hora de vuelta (ChatGPT lo dice así): decir cuándo y ofrecer otro motor.
  const back = kind === "sin_cuota" ? /try again (at|in) ([^.;\n]{1,30})/i.exec(source.text ?? "") : null;
  if (back)
    return { kind, titulo: "El motor llegó a su límite de uso", queHacer: `Vuelve a estar disponible ${back[1] === "at" ? "a las" : "en"} ${back[2].trim()}. Mientras tanto puedes cambiar de motor (abajo, junto a la carpeta) y pulsar «Reintentar».`, detalle: source.text };
  // El motor no acepta ese modelo (p. ej. uno de otro motor o de otro plan).
  if (kind === "motor" && /model is not supported|model[^.]{0,40}(not found|does not exist|not available)|unknown model/i.test(source.text ?? ""))
    return { kind, titulo: "Ese modelo no sirve con este motor", queHacer: "Elige otro modelo en la lista junto al motor (abajo, al lado de la carpeta) y pulsa «Reintentar».", detalle: source.text };
  return { kind, ...MESSAGES[kind], detalle: source.text ?? source.assistantError };
}

/** Un corte que se arregla solo con esperar: proveedor saturado (429/529) o sin cuota hasta que se renueve o recargue.
 *  Devuelve cuánto esperar antes de seguir solo; `null` = error de verdad (sesión, motor, tope): se avisa y para. */
export function retryDelay(error: Pick<EngineError, "kind" | "detalle">, attempt: number, now = new Date()): { ms: number; porque: string } | null {
  const min = 60_000;
  if (error.kind === "ocupado") {
    const ms = ([1, 2, 5, 10, 15][attempt] ?? 30) * min;
    return { ms, porque: "El proveedor está saturado ahora mismo" };
  }
  if (error.kind !== "sin_cuota") return null;
  const text = error.detalle ?? "";
  const until = quotaBack(text, now);
  if (until && until > now.getTime()) return { ms: until - now.getTime() + min, porque: "El motor llegó a su límite de uso" };
  // Sin hora conocida (p. ej. saldo agotado): se prueba cada 30 minutos hasta que vuelva.
  return { ms: 30 * min, porque: "El motor se quedó sin cuota" };
}

/** La hora en que vuelve la cuota, si el proveedor la dice («try again in 2 hours», «at 3:45 PM», «resets 3pm», «|1734567890»). */
export function quotaBack(text: string, now = new Date()): number | undefined {
  const epoch = /\|(\d{10})\b/.exec(text);
  if (epoch) return Number(epoch[1]) * 1000;
  const inMatch = /(?:try again|resets?|available)\s+in\s+((?:\d+\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b[\s,and]*)+)/i.exec(text);
  if (inMatch) {
    const unit: Record<string, number> = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1000 };
    let ms = 0;
    for (const [, n, u] of inMatch[1].matchAll(/(\d+)\s*(d|h|m|s)/gi)) ms += Number(n) * unit[u.toLowerCase()];
    if (ms > 0) return now.getTime() + ms;
  }
  const at = /(?:try again at|resets?(?: at)?)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i.exec(text);
  if (at) {
    let h = Number(at[1]) % 24;
    const pm = at[3]?.toLowerCase();
    if (pm === "pm" && h < 12) h += 12;
    if (pm === "am" && h === 12) h = 0;
    const t = new Date(now);
    t.setHours(h, Number(at[2] ?? 0), 0, 0);
    if (t.getTime() <= now.getTime()) t.setDate(t.getDate() + 1);
    return t.getTime();
  }
  return undefined;
}

/** Avisos del propio motor que llegan como si fueran texto de Alfred («Not logged in · Please run /login»). No se
 *  muestran: la tarjeta del error ya lo explica en español y ofrece conectar la cuenta. */
export function isEngineNotice(text: string): boolean {
  return /^\s*(not logged in|invalid api key|please run \/login|credit balance is too low)\b[^\n]*$/i.test(text);
}
