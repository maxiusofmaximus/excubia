// Solo en desarrollo (?demo): una conversación de ejemplo para revisar el aspecto sin gastar motor.
import type { AgentEvent } from "./session";

export const DEMO_FOLDER = "D:\\Documentos\\Projects\\tienda";

export const DEMO_EVENTS: AgentEvent[] = [
  { type: "user", text: "Las pruebas fallan: encuentra el fallo y arréglalo" },
  { type: "text", text: "Voy a ejecutar las pruebas para ver qué falla." },
  { type: "tool", name: "Bash", summary: "pnpm test" },
  { type: "tool", name: "Read", summary: "src/descuento.js" },
  { type: "text", text: "El fallo está en aplicarDescuento: multiplica por el porcentaje en vez de por lo que queda (100 − porcentaje). Lo corrijo y vuelvo a probar." },
  { type: "tool", name: "Edit", summary: "src/descuento.js" },
  { type: "approval_request", id: "demo", tool: "Bash", summary: "git push origin main", reason: "El comando sube cambios a un repositorio remoto.", canAlways: true },
];

/** Demos de la espera (?demo=arrancando, ?demo=pensando): el mensaje enviado y, en la segunda, el motor ya arrancado. */
export const DEMO_WAITING: Record<string, AgentEvent[]> = {
  arrancando: [{ type: "user", text: "Agrega edición de productos con sus pruebas" }],
  adjuntos: [
    { type: "user", text: "Revisa esta factura y la captura del error, por favor.\n\n📎 Adjuntos (léelos antes de responder):\n- C:\\Users\\demo\\AppData\\Roaming\\dev.excubia.app\\adjuntos\\19a\\factura-diciembre.pdf\n- C:\\Users\\demo\\AppData\\Roaming\\dev.excubia.app\\adjuntos\\19b\\captura.png" },
    { type: "session", sessionId: "demo" },
  ],
  pensando: [{ type: "user", text: "Agrega edición de productos con sus pruebas" }, { type: "session", sessionId: "demo" }],
};
