import { describe, expect, it } from "vitest";
import { waitingSteps } from "@/components/Waiting";
import { checkMissingText, initialSession, reduce, retryText, toolLabel, type AgentEvent } from "./session";

const run = (events: AgentEvent[]) => events.reduce(reduce, initialSession);

describe("reduce: el estado de la sesión sale de los eventos del agente", () => {
  it("texto y herramientas se añaden al hilo y el agente pasa a trabajando", () => {
    const s = run([{ type: "user", text: "hola" }, { type: "text", text: "Miro el repo" }, { type: "tool", name: "Read", summary: "README.md" }]);
    expect(s.status).toBe("working");
    expect(s.thread.map((e) => e.kind)).toEqual(["user", "agent", "tool"]);
  });

  it("una petición de permiso bloquea hasta que se responde", () => {
    let s = run([{ type: "user", text: "sube" }, { type: "approval_request", id: "a1", tool: "Bash", summary: "git push", reason: "sube", canAlways: true }]);
    expect(s.status).toBe("blocked");
    expect(s.approvals).toHaveLength(1);
    s = reduce(s, { type: "approval_answered", id: "a1" });
    expect(s.status).toBe("working");
    expect(s.approvals).toHaveLength(0);
  });

  it("un error del motor se ve como fallo, nunca como final normal", () => {
    const s = run([
      { type: "user", text: "x" },
      { type: "engine_error", error: { kind: "sin_cuota", titulo: "El motor se quedó sin cuota", queHacer: "Recarga." } },
      { type: "done", sessionId: "s1" },
    ]);
    expect(s.status).toBe("failed");
    expect(s.engineError?.kind).toBe("sin_cuota");
  });

  it("al terminar guarda la sesión y el coste", () => {
    const s = run([{ type: "user", text: "x" }, { type: "session", sessionId: "s1" }, { type: "done", sessionId: "s1", costUsd: 0.12, turns: 3 }]);
    expect(s).toMatchObject({ status: "done", sessionId: "s1", lastCostUsd: 0.12 });
  });

  it("un problema avisado queda en avisos y bloquea", () => {
    const s = run([{ type: "user", text: "x" }, { type: "problem", que: "Falta API_TOKEN", porque: "para llamar al servicio" }]);
    expect(s.problems).toHaveLength(1);
    expect(s.status).toBe("blocked");
  });

  it("si la comprobación final falla, no se da por terminado", () => {
    const s = run([{ type: "user", text: "x" }, { type: "check", command: "pnpm test", ok: false, output: "1 failed" }, { type: "done" }]);
    expect(s.status).toBe("failed");
    expect(s.check?.ok).toBe(false);
  });

  it("la lista de carpetas concedidas llega del agente", () => {
    const s = run([{ type: "grants", grants: [{ folder: "D:\\a", grantedAt: "x", rules: ["Bash:push"] }] }]);
    expect(s.grants[0].rules).toEqual(["Bash:push"]);
    expect(s.status).toBe("idle");
  });

  it("la carpeta de la conversación llega con cada mensaje, también desde el móvil", () => {
    const s = run([{ type: "user", text: "sube", origin: "movil", folder: "D:\\tienda" }]);
    expect(s.folder).toBe("D:\\tienda");
  });

  it("responder a un aviso lo quita; si no, «Te necesita» se queda para siempre", () => {
    const s = run([
      { type: "user", text: "ve a otro" },
      { type: "problem", que: "No existe", porque: "dime cuál" },
      { type: "done" },
      { type: "user", text: "entonces créalo" },
      { type: "text", text: "Hecho" },
      { type: "done" },
    ]);
    expect(s.problems).toHaveLength(0);
    expect(s.status).toBe("done");
  });

  it("descargar el motor muestra la barra pero no bloquea", () => {
    let s = run([{ type: "engine_download", percent: 40 }]);
    expect(s).toMatchObject({ status: "idle", downloadPercent: 40 });
    s = reduce(s, { type: "engine_download", percent: 100 });
    expect(s).toMatchObject({ status: "idle", downloadPercent: undefined });
  });
});

describe("conversaciones y decisiones", () => {
  it("abrir otra conversación empieza de cero, conservando las carpetas", () => {
    let s = [
      { type: "grants", grants: [{ folder: "D:\\a", grantedAt: "x", rules: [] }] },
      { type: "user", text: "hola", folder: "D:\\a" },
      { type: "decision", id: "d1", pregunta: "¿Sigo?", opciones: ["Sí"] },
    ].reduce((acc, e) => reduce(acc, e as AgentEvent), initialSession);
    expect(s.decisions).toHaveLength(1);
    s = reduce(s, { type: "reset" });
    expect([s.thread.length, s.decisions.length, s.grants.length]).toEqual([0, 0, 1]);
  });

  it("una decisión respondida desaparece", () => {
    let s = reduce(initialSession, { type: "decision", id: "d1", pregunta: "¿Sigo?", opciones: [] });
    s = reduce(s, { type: "decision_answered", id: "d1", respuesta: "Sí" });
    expect(s.decisions).toEqual([]);
  });

  it("cuenta las respuestas guardadas hasta que salen hacia Alfred", () => {
    let s = reduce(initialSession, { type: "decision", id: "d1", pregunta: "¿Correo?", opciones: ["Brevo"], recomendada: "Brevo", porque: "ya está pagado" });
    expect(s.decisions[0].recomendada).toBe("Brevo");
    s = reduce(s, { type: "decision", id: "d2", pregunta: "¿IA?", opciones: [] });
    s = reduce(s, { type: "decision", id: "d3", pregunta: "¿Storage?", opciones: [] });
    s = reduce(s, { type: "decision_answered", id: "d1", respuesta: "Brevo" });
    s = reduce(s, { type: "decision_answered", id: "d2", descartada: true });
    expect(s.ready).toBe(1);
    s = reduce(s, { type: "user", text: "Mi decisión: …" });
    expect(s.ready).toBe(0);
  });
});

describe("tarjetas de permiso", () => {
  it("una tarjeta que llega dos veces (en directo y con el historial) se ve una vez", () => {
    const a = { type: "approval_request" as const, id: "a1", tool: "Carpeta", summary: "D:\\x", reason: "r", canAlways: false };
    const s = reduce(reduce(initialSession, a), a);
    expect(s.approvals).toHaveLength(1);
  });
});

describe("el juez", () => {
  it("mientras revisa se sabe, y su veredicto queda en el hilo", () => {
    let s = reduce(initialSession, { type: "verdict_pending", juez: "ChatGPT" });
    expect(s.judging).toBe("ChatGPT");
    s = reduce(s, { type: "verdict", juez: "ChatGPT", veredicto: "revisar", resumen: "Falta la prueba de 0." });
    expect(s.judging).toBeUndefined();
    expect(s.thread[s.thread.length - 1]).toMatchObject({ kind: "verdict", veredicto: "revisar" });
  });
});

describe("cola", () => {
  it("lo escrito mientras Alfred trabaja espera hasta que le llega o se retira", () => {
    const run = (events: AgentEvent[]) => events.reduce(reduce, initialSession);
    let s = run([{ type: "user", text: "haz la tienda" }, { type: "queued", text: "y un carrito" }, { type: "queued", text: "en pesos" }]);
    expect(s.queued).toEqual(["y un carrito", "en pesos"]);
    expect(s.thread).toHaveLength(1);
    s = reduce(s, { type: "user", text: "y un carrito\n\nen pesos" });
    expect(s.queued).toEqual([]);
    s = reduce(reduce(s, { type: "queued", text: "mejor no" }), { type: "queue_cleared" });
    expect(s.queued).toEqual([]);
    // Lo que entró en cola mientras arrancaba el turno sigue esperando (`carried`: cuántos llevó).
    s = run([{ type: "queued", text: "a" }, { type: "queued", text: "b" }, { type: "user", text: "a", carried: 1 }]);
    expect(s.queued).toEqual(["b"]);
  });
});

describe("copia separada", () => {
  it("se ve mientras existe y avisa al traer los cambios", () => {
    let s = [{ type: "user", text: "carrito" }, { type: "worktree", branch: "excubia/carrito-1", root: "D:\\t", cwd: "x", path: "x" }].reduce((a, e) => reduce(a, e as AgentEvent), initialSession);
    expect(s.copy?.branch).toBe("excubia/carrito-1");
    s = reduce(s, { type: "worktree_done", merged: true });
    expect(s.copy).toBeUndefined();
    expect(s.copyBrought).toBe(true);
    expect(reduce(s, { type: "user", text: "otra" }).copyBrought).toBe(false);
  });
});

describe("retryText", () => {
  it("reenvía el encargo y lo añadido en cola si Alfred no contestó", () => {
    expect(retryText([{ kind: "user", text: "Haz la app" }, { kind: "user", text: "Y el CSV con ;" }])).toBe("Haz la app\n\nY el CSV con ;");
  });
  it("si Alfred ya contestó, solo lo último", () => {
    expect(retryText([{ kind: "user", text: "a" }, { kind: "agent", text: "hecho" }, { kind: "user", text: "b" }])).toBe("b");
    expect(retryText([{ kind: "user", text: "a" }, { kind: "agent", text: "hecho" }])).toBe("a");
  });
});

describe("memoria de la conversación", () => {
  it("el turno deja el porcentaje y el resumen del motor se ve en el hilo", () => {
    let s = reduce(initialSession, { type: "user", text: "hola" });
    s = reduce(s, { type: "done", contextPct: 84 });
    expect(s.contextPct).toBe(84);
    s = reduce(s, { type: "done" });
    expect(s.contextPct).toBe(84);
    s = reduce(s, { type: "compacted" });
    expect(s.contextPct).toBeUndefined();
    expect(s.thread[s.thread.length - 1]).toMatchObject({ kind: "tool", name: "Resumen" });
  });
});

describe("pruebas que no se pudieron ejecutar", () => {
  it("sin el programa de las pruebas el turno no queda como fallido", () => {
    const check = { command: "node --test", ok: false, output: "", missing: "node" };
    const s = run([{ type: "user", text: "haz" }, { type: "check", ...check }, { type: "done" }]);
    expect(s.status).toBe("done");
    expect(checkMissingText(check)).toContain("«node» no está instalado");
    expect(run([{ type: "user", text: "haz" }, { type: "check", command: "node --test", ok: false, output: "1 falló" }, { type: "done" }]).status).toBe("failed");
  });
});

describe("mientras Alfred no contesta", () => {
  it("«Preparando» solo mientras el motor arranca; si ya arrancó y tarda, tranquiliza (tardar no es estar parado)", () => {
    expect(run([{ type: "user", text: "x" }]).started).toBe(false);
    expect(run([{ type: "user", text: "x" }, { type: "session", sessionId: "s" }]).started).toBe(true);
    const arrancando = waitingSteps(false, 30);
    expect(arrancando.map((s) => s.state)).toEqual(["done", "active", "pending"]);
    expect(arrancando[1].note).toContain("primera vez");
    expect(waitingSteps(false, 3)[1].note).toBeUndefined();
    const pensando = waitingSteps(true, 30);
    expect(pensando.map((s) => s.state)).toEqual(["done", "done", "active"]);
    expect(pensando[2].note).toBeUndefined();
    expect(waitingSteps(true, 120)[2].note).toContain("Alfred sigue esperando");
  });
});

describe("el aviso del vigía", () => {
  it("no bloquea: se va si el motor contesta o el turno acaba (antes dejaba «TE NECESITA» tras Parar)", () => {
    const stall = { type: "problem" as const, que: "Alfred lleva 8 minutos sin dar señales", porque: "…", stall: true };
    let s = run([{ type: "user", text: "x" }, stall]);
    expect(s.status).toBe("working");
    expect(s.problems).toHaveLength(1);
    expect(reduce(s, { type: "text", text: "sigo" }).problems).toHaveLength(0);
    s = reduce(s, { type: "done" });
    expect(s.status).toBe("done");
    expect(s.problems).toHaveLength(0);
    expect(run([{ type: "user", text: "x" }, { type: "problem", que: "la clave", porque: "falta" }, { type: "done" }]).status).toBe("blocked");
  });
});

describe("corte pasajero: Alfred espera la cuota y sigue solo", () => {
  it("la espera no es un fallo y se quita cuando el motor vuelve a hablar", () => {
    let s = run([{ type: "user", text: "x" }, { type: "waiting_quota", porque: "El motor llegó a su límite de uso", hasta: 1_000_000, intento: 1 }]);
    expect(s.status).toBe("working");
    expect(s.engineError).toBeUndefined();
    expect(s.waiting).toMatchObject({ intento: 1 });
    s = reduce(s, { type: "text", text: "sigo" });
    expect(s.waiting).toBeUndefined();
  });
});

describe("recordatorios", () => {
  it("un recordatorio aparece como mensaje de Alfred y no cambia el estado", () => {
    const s = run([{ type: "user", text: "x" }, { type: "done" }, { type: "reminder", texto: "Enviar la bitácora 10", mensaje: "⏰ **Recordatorio:** Enviar la bitácora 10", cuando: 0, atrasado: false }]);
    expect(s.thread[s.thread.length - 1]).toEqual({ kind: "agent", text: "⏰ **Recordatorio:** Enviar la bitácora 10" });
    expect(s.status).toBe("done");
  });
});

describe("toolLabel", () => {
  it("pone en palabras las herramientas de las integraciones y deja el resto igual", () => {
    expect(toolLabel("mcp__gmail_excubia__create_draft")).toBe("Gmail · create draft");
    expect(toolLabel("mcp__claude_ai_Google_Calendar__list_events")).toBe("Google Calendar · list events");
    expect(toolLabel("mcp__github__list_issues")).toBe("GitHub · list issues");
    expect(toolLabel("Bash")).toBe("Bash");
  });
});

it("las fotos de Alfred quedan en la conversación, en su sitio", () => {
  const foto = { archivo: `${"a1".repeat(16)}.jpg`, titulo: "Cruze 2012", fuente: "Wikimedia Commons", enlace: "https://commons.wikimedia.org/x", referencia: true };
  const s = reduce(reduce(initialSession, { type: "photos", fotos: [foto] }), { type: "text", text: "Compara" });
  expect(s.thread.map((e) => e.kind)).toEqual(["photos", "agent"]);
});
