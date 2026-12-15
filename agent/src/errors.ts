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
  [/credit balance|billing|quota|usage limit|no free usage|insufficient/i, "sin_cuota"],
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
