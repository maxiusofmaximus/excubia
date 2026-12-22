// El juez: al terminar un turno que cambió algo, un motor de OTRA familia revisa el trabajo en solo lectura
// (lo pedido, la respuesta de Alfred, las pruebas y los cambios reales) y da un veredicto corto.
// Es la base del copiloto: una segunda opinión que no se deja llevar por lo que Alfred dice de sí mismo.

export type Veredicto = "bien" | "revisar" | "mal";
export interface Verdict {
  veredicto: Veredicto;
  resumen: string;
}

/** Qué motores pueden juzgar, por orden: nunca el que trabajó. Si el primero no puede (sin cuota, sin sesión,
 *  sin instalar), revisa el siguiente; así un turno no se queda sin revisar porque a un motor se le acabó la cuota. */
export function judgeEngines(worker: string | undefined): string[] {
  const order = worker === "chatgpt" ? ["claude", "antigravity", "opencode"] : ["chatgpt", "claude", "antigravity", "opencode"];
  return order.filter((e) => e !== (worker ?? "claude"));
}

/** Hasta cuándo no tiene sentido pedirle otro juicio a un motor sin cuota: la hora que dio («10:07 PM»), o media hora. */
export function restUntil(back: string | undefined, now: Date = new Date()): number {
  const m = back && /^(\d{1,2}):(\d{2})\s*([AP]M)?$/i.exec(back.trim());
  if (!m) return now.getTime() + 30 * 60_000;
  let h = Number(m[1]) % 12;
  if (m[3]) h += /p/i.test(m[3]) ? 12 : 0;
  else h = Number(m[1]);
  const t = new Date(now);
  t.setHours(h, Number(m[2]), 0, 0);
  if (t.getTime() <= now.getTime()) t.setDate(t.getDate() + 1);
  return t.getTime();
}

export function judgePrompt(o: { request: string; reply: string; check?: { command: string; ok: boolean; output: string; missing?: string }; rejected?: string[] }): string {
  const check = o.check?.missing
    ? `Excubia no pudo ejecutar las pruebas (${o.check.command}): «${o.check.missing}» no está instalado en este PC. Comprueba si Alfred lo dijo claro y cómo las ejecutó.`
    : o.check ? `Las pruebas del proyecto (${o.check.command}) ${o.check.ok ? "pasan" : "FALLAN"}:\n${o.check.output.slice(-1500)}` : "El proyecto no tiene pruebas que Excubia sepa ejecutar.";
  const rejected = o.rejected?.length
    ? [`La persona rechazó estos permisos (dato de Excubia, es cierto):\n${o.rejected.slice(0, 5).map((r) => `- ${r}`).join("\n")}`,
       "Lo que falte solo por ese rechazo no es un fallo de Alfred: no lo marques «mal» ni pidas que se haga. Juzga el resto, y que Alfred diga claro qué no hizo. Sí es «mal» que lo haya hecho por otro camino o que diga que lo hizo.", ""]
    : [];
  return [
    "Eres el juez de Excubia. Otro agente (Alfred) acaba de trabajar en esta carpeta. Revisa su trabajo con ojo crítico y en SOLO LECTURA: no cambies nada.",
    "Mira los cambios reales (git status y git diff si es un repositorio; si no, los archivos recientes), compáralos con lo que pidió la persona y comprueba que lo que Alfred dice es verdad.",
    "",
    `Lo que pidió la persona:\n«${o.request.slice(0, 3000)}»`,
    "",
    `Lo que respondió Alfred:\n«${o.reply.slice(0, 3000)}»`,
    "",
    check,
    "",
    ...rejected,
    "Responde en español, así y nada más:",
    "VEREDICTO: bien | revisar | mal",
    "Después, como mucho 4 frases: qué está bien, qué falta o está mal (con el archivo), y si algo de lo que dice Alfred no es cierto.",
    "«bien» = hace lo pedido y funciona; «revisar» = funciona pero falta algo o hay un riesgo; «mal» = no hace lo pedido, rompe algo o Alfred afirma algo falso.",
  ].join("\n");
}

const LINE = /VEREDICTO\s*:\s*\**\s*(bien|revisar|mal)\b/i;

/** Saca el veredicto del texto del juez. Si no lo da, cuenta como «revisar» (mejor mirar que fiarse). */
export function parseVerdict(text: string): Verdict {
  const m = LINE.exec(text);
  // Lo que dijo antes del veredicto («Voy a revisar…») no es el juicio: se queda lo de después.
  const after = m ? text.slice((m.index ?? 0) + m[0].length) : text;
  const resumen = after.replace(/^[\s*\-—:|.]+/, "").trim();
  return { veredicto: m ? (m[1].toLowerCase() as Veredicto) : "revisar", resumen: resumen || text.trim() };
}

/**
 * Lo que Alfred recibe al empezar su siguiente turno cuando el juez no dio el anterior por bueno. El juez acaba
 * después del turno (a veces con el siguiente ya en marcha): sin esto Alfred nunca lo leía y podía hacer justo lo
 * contrario de lo que señalaba.
 */
export function verdictNote(juez: string, v: Verdict, rejected: string[] = []): string | undefined {
  if (v.veredicto === "bien" || !v.resumen.trim()) return undefined;
  return `[Excubia] El revisor (${juez}) revisó tu turno anterior y lo marcó «${v.veredicto}»:\n${v.resumen.trim()}\nAntes de seguir, comprueba lo que señala: corrige lo que sea cierto y díselo a la persona; si no lo es, explica por qué.${rejected.length ? " Lo que la persona rechazó en una tarjeta sigue rechazado: no lo intentes de nuevo salvo que te lo pida." : ""}`;
}
