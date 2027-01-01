// Motor simulado (EXCUBIA_ENGINE=simulado): un guion fijo que recorre el mismo camino que el
// motor real (eventos, política de permisos, tarjetas) sin llamar a ningún modelo.
// Sirve para probar la fontanería (escritorio, móvil, aprobaciones) gratis y siempre igual.
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { classifyEngineError } from "./errors.ts";
import type { Outbound } from "./protocol.ts";

export type Ask = (tool: string, input: Record<string, unknown>) => Promise<boolean>;

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function simulate(text: string, send: (m: Outbound) => void, ask: Ask, delayMs = 0, folder = "."): Promise<void> {
  const sessionId = `sim-${randomUUID()}`;
  send({ type: "session", sessionId });
  // «sin cuota»: falla el primer intento; el reintento automático (lleva la nota) ya pasa.
  if (/sin cuota/i.test(text) && !/Reintento automático/.test(text)) {
    send({ type: "engine_error", error: classifyEngineError({ assistantError: "billing_error" }) });
    send({ type: "done", sessionId, costUsd: 0, turns: 0 });
    return;
  }
  send({ type: "text", text: "Voy a mirar el proyecto." });
  await pause(delayMs);
  send({ type: "tool", name: "Read", summary: "README.md" });
  await pause(delayMs);
  if (/falta/i.test(text)) {
    send({ type: "problem", que: "Falta la variable API_TOKEN", porque: "para llamar al servicio de estadísticas (simulado)" });
    send({ type: "done", sessionId, costUsd: 0, turns: 1 });
    return;
  }
  // «escribe <archivo>»: un cambio de verdad en la carpeta, para probar «Deshacer» sin gastar cuota.
  const file = /escribe ([\w.-]+)/i.exec(text)?.[1];
  if (file) {
    if (await ask("Write", { file_path: path.join(folder, file), content: "de Alfred" })) writeFileSync(path.join(folder, file), "de Alfred");
    send({ type: "done", sessionId, result: "simulado", costUsd: 0, turns: 1 });
    return;
  }
  // «guarda en <ruta>» y «ejecuta: <comando>»: para probar los permisos de una conversación sin carpeta.
  const target = /guarda en (.+)$/i.exec(text)?.[1];
  const order = /ejecuta: (.+)$/i.exec(text)?.[1];
  if (target || order) {
    const ok = target ? await ask("Write", { file_path: target, content: "x" }) : await ask("PowerShell", { command: order });
    send({ type: "done", sessionId, result: ok ? "permitido" : "negado", costUsd: 0, turns: 1 });
    return;
  }
  const command = "git push origin main";
  if (await ask("Bash", { command })) {
    send({ type: "tool", name: "Bash", summary: command });
    await pause(delayMs);
    send({ type: "text", text: "Hecho: los cambios están subidos (simulado)." });
  } else {
    send({ type: "text", text: "Has rechazado la subida, así que no he subido nada." });
  }
  send({ type: "done", sessionId, result: "simulado", costUsd: 0, turns: 2 });
}
