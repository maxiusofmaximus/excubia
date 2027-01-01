// Proceso del agente: un solo agente principal sobre el Claude Agent SDK.
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { createSdkMcpServer, query, tool, type HookCallback, type PermissionResult, type PreToolUseHookInput } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { commandRule, connectorTool, decide, defaultTempDirs, integrationTool, isScript, isWriteTool, onlyOwnFiles, planAllows, detectInstalls, worksIn, writesInside } from "./policy.ts";
import { workFolder } from "./workfolder.ts";
import { onPhotos } from "./photos.ts";
import { onProgress } from "./progress.ts";
import { localIntegrations, onConfirm, onProblem, sendScheduled } from "./local.ts";
import { approveMail, forgetMail, mailCard, mailForm, mailNote, missingMail, readChange, useOwnMail, type MailForm } from "./mail.ts";
import { startMailQueue } from "./mailqueue.ts";
import { recordInstalls } from "./installlog.ts";
import { recipientNote } from "./recipients.ts";
import { codeAddresses, simpleCall } from "./codecall.ts";
import { driveCard, driveNote } from "./drivecard.ts";
import { githubCard } from "./githubup.ts";
import { projectNote, similarNote } from "./cloud.ts";
import { deleteNote, deletes } from "./deletes.ts";
import { keyArrived, onKeyNeeded } from "./keys.ts";
import { startReminders } from "./reminders.ts";
import { mcpServersFor, integrationStates, integrationsKey, acpServersFor, codexConfigFor, executeCalls, integrationToolName } from "./integrations.ts";
import { classifyEngineError, isEngineNotice, retryDelay, type EngineError } from "./errors.ts";
import { runCheck, workSnapshot } from "./check.ts";
import { toggleTurn, watchFolder, type Watch } from "./undo.ts";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { GrantStore } from "./grants.ts";
import { simulate } from "./simulated.ts";
import { AcpEngine, opencodeSpec, antigravitySpec, type AcpSpec, type Gate } from "./acp.ts";
import { CodexEngine } from "./codex.ts";
import { extractDecisions } from "./decisions.ts";
import { judgeEngines, judgePrompt, parseVerdict, restUntil, verdictNote, type JudgeInput } from "./judge.ts";

/** Manda texto de Alfred; las líneas DECISIÓN salen como decisiones pendientes del proyecto. */
type Emit = (o: Outbound) => void;
function sendText(text: string, emit: Emit): string {
  const { text: rest, decisions, tasks, title, aloud, newConversations } = extractDecisions(text);
  if (rest && !isEngineNotice(rest)) emit({ type: "text", text: rest });
  for (const d of decisions) emit({ type: "decision", ...d });
  for (const t of tasks) emit({ type: "task", ...t });
  if (title) emit({ type: "title", title });
  if (aloud) emit({ type: "aloud", text: aloud });
  for (const n of newConversations) emit({ type: "new_conversation", ...n });
  return rest || text;
}
import { openTurn } from "./openturn.ts";
import { contextPct, contextWindow, send, summarize, withClock, withProject, type Inbound, type Integration, type Outbound } from "./protocol.ts";

const pending = new Map<string, (allow: boolean, always: boolean, edit?: unknown) => void>();
const store = new GrantStore(process.env.EXCUBIA_DATA_DIR ?? path.join(homedir(), ".excubia"));

/** Muestra una tarjeta y espera la respuesta de la persona. */
async function ask(emit: Emit, tool: string, summary: string, reason: string, canAlways: boolean, context?: string, mail?: MailForm): Promise<[boolean, boolean, unknown]> {
  const id = randomUUID();
  emit({ type: "approval_request", id, tool, summary, reason, canAlways, ...(context ? { context } : {}), ...(mail ? { mail } : {}) });
  return new Promise((resolve) => pending.set(id, (a, al, edit) => resolve([a, al, edit])));
}

/** Qué configuración de Claude Code se carga. Por defecto solo la del proyecto: medido 2026-12-12, un 20-25 % más barato que con la del usuario (evals/resultados). */
function settingSources(): Array<"user" | "project" | "local"> {
  const raw = process.env.EXCUBIA_SETTING_SOURCES ?? "project";
  return raw.split(",").filter((s): s is "user" | "project" | "local" => ["user", "project", "local"].includes(s));
}

const sendGrants = () => send({ type: "grants", grants: store.list(), general: store.generalRules() });
/** Conversaciones trabajando ahora, cada una con su botón de parar. */
const runs = new Map<string, AbortController>();
/** El emit del turno que corre en cada conversación, para los avisos de problema_avisar de los motores que no son Claude. */
const problemEmit = new Map<string, Emit>();
/** Lo que dijo el juez de un turno no dado por bueno, para dárselo a Alfred al empezar el siguiente de esa conversación. */
const pendingVerdicts = new Map<string, string>();
/** El encargo que se está juzgando en cada conversación (lo pedido y el commit de partida), para las rondas de corrección. */
const judgedWork = new Map<string, { request: string; base?: string; decisions: string[] }>();
onProblem((c, que, porque) => {
  if (runs.has(c)) problemEmit.get(c)?.({ type: "problem", que, porque });
});
// La confirmación que pide el propio servicio (Google) va a la persona como otra tarjeta; si el turno se para, es que no.
onProgress((c, p) => {
  if (runs.has(c)) problemEmit.get(c)?.({ type: "progress", ...p });
});
onPhotos((c, fotos) => {
  if (runs.has(c)) problemEmit.get(c)?.({ type: "photos", fotos });
});
onConfirm(async (c, q, signal) => {
  const emit = problemEmit.get(c);
  if (!emit || !runs.has(c) || signal.aborted) return false;
  const stopped = new Promise<false>((r) => signal.addEventListener("abort", () => r(false), { once: true }));
  const who = q.tool.startsWith("mcp__google_drive__") ? "Google Drive" : q.tool.startsWith("mcp__gmail__") ? "Gmail" : "El servicio";
  const asked = ask(emit, q.tool, q.detalle || q.pregunta, `${who} pide que lo confirmes antes de hacerlo.`, false).then(([allow]) => allow);
  return Promise.race([asked, stopped]);
});
const acpEngines = new Map<string, AcpEngine>();
const ACP_SPECS: Record<string, () => AcpSpec> = { opencode: opencodeSpec, antigravity: antigravitySpec };
const INSTALL_HELP: Record<string, string> = {
  opencode: "Instálalo y conéctalo en Ajustes › Motores (sin consola); después pulsa Reintentar.",
  antigravity: "Instala Antigravity desde Ajustes › Motores y conecta tu cuenta allí; después pulsa Reintentar.",
  chatgpt: "Instálalo y conecta tu cuenta de ChatGPT en Ajustes › Motores (sin consola); después pulsa Reintentar.",
};
const ENGINE_NAME: Record<string, string> = { opencode: "Opencode", antigravity: "Antigravity", chatgpt: "ChatGPT" };
let codex: CodexEngine | undefined;

function acpEngine(name: string): AcpEngine {
  let e = acpEngines.get(name);
  if (!e) {
    e = new AcpEngine(ACP_SPECS[name]());
    acpEngines.set(name, e);
  }
  return e;
}

/** Conversaciones sin carpeta donde la persona ya permitió ejecutar programas para ese trabajo. */
const programsAllowed = new Set<string>();

const SYSTEM_APPEND = `Te llamas Alfred: ese es tu nombre, no el de la persona. Si te saluda con «Alfred», te habla a ti; nunca la llames así a ella. Si no sabes su nombre, no uses ninguno. Trabajas para una sola persona dentro de la carpeta que te ha concedido.
Habla siempre en el idioma de la persona (español si Excubia no dice otro), también en los avisos cortos mientras trabajas. No supongas país, moneda ni formatos: si Excubia te pasa su perfil, úsalo; si no y hace falta, pregúntalo.
Haz el trabajo tú mismo: lee, edita, ejecuta y prueba. Lanza un subagente solo si una parte larga se puede hacer en paralelo.
Para ver una página web (.html) no levantes servidores ni dejes procesos encendidos: nombra la ruta del archivo en tu respuesta y la persona la abre en la vista previa de Excubia (sirve también módulos ES, estilos e imágenes de la carpeta). Levanta un servidor solo si el proyecto lo necesita de verdad (una API) y apágalo antes de terminar.
Si la persona te da una referencia (un video, una imagen, una página), es para inspirarte en su estilo, ambiente y ritmo: haz algo propio desde cero. No uses, recortes ni copies ese material en el resultado salvo que lo pida claramente.
Antes de preguntar detalles con una DECISIÓN (formato, calidad, estilo), comprueba que puedes hacer el trabajo: que tienes dónde guardarlo y los programas que hacen falta. Si algo te impide empezar, resuélvelo o dilo primero; no hagas elegir a la persona para luego decirle que no puedes.
Si te falta un acceso, una credencial o un archivo para seguir, usa la herramienta problema_avisar y para; no inventes valores. Si solo necesitas una aclaración (por ejemplo, a qué proyecto se refiere), pregúntalo en tu respuesta, sin problema_avisar.
Si la persona pone una condición (por ejemplo, «si cuesta algo, no lo hagas»), compruébala antes de actuar con lo que tengas para mirarla (en Supabase, el plan de la organización); si no puedes comprobarla, no actúes: dilo y pregunta.
Excubia tiene la pantalla Integraciones (menú de la izquierda), donde la persona conecta sus cuentas: GitHub, Supabase, Vercel, AWS y Amplify, Gmail, Outlook, Google Drive, OneDrive, Google Calendar, Notion, Canva, Hugging Face, Context7 y ElevenLabs (la voz de Excubia: dictar mejor y escuchar tus respuestas; no te da herramientas). Si lo que pide necesita una de ellas y no tienes sus herramientas, no está conectada: dile como primer paso que abra Integraciones, busque ese servicio y siga los pasos de su tarjeta, y que luego te avise. No le pidas claves en la conversación ni la mandes a instalar programas o a hacerlo a mano en la web si la integración lo resuelve.
Antes de crear un repositorio, un proyecto o algo parecido en una cuenta (GitHub, Supabase, Vercel…), lista los que ya hay. Si existe uno igual o parecido, no crees otro: dilo y pregunta si usa ese.
Trabaja solo dentro de la carpeta concedida: no crees ni clones proyectos fuera de ella. Si te piden otro proyecto, dilo y pide que lo elijan como carpeta.
Si preguntan qué es un programa o proceso de este PC, qué arranca solo o si algo es de fiar, usa primero programas_ver: ya tiene su firma, cómo arranca y a qué se conecta. Contesta con eso y, si hace falta, con internet; no lances comandos para buscar lo mismo.
Si lanzas un trabajo de más de un minuto que va dejando archivos numerados (un render, una conversión por lotes), pon su barra con progreso_mostrar justo después de lanzarlo, en una carpeta solo para él. Hasta que el archivo final exista, di que aún no se puede ver y no lo nombres como si ya estuviera.
Si ayudas a elegir, comparar o reconocer algo que se ve (carros, productos, ropa, muebles, lugares), enseña sus fotos con fotos_mostrar antes de tu respuesta, sin que te lo pidan: la gente reconoce las cosas por su figura y su color. Una por candidato que siga en pie: primero la del propio anuncio o ficha; si no la da, una igual (mismo modelo y año) de la página del fabricante o de Wikipedia, que eliges con fotos_buscar. Repítelo cuando aparezcan candidatos nuevos, no con los que ya enseñaste.
Si un paso exige que la persona esté delante del PC (por ejemplo, confirmar algo en su navegador), dilo antes de empezar.
Antes de decir que has terminado, ejecuta las pruebas del proyecto si existen y di el resultado tal cual.
Trabajas sin pedir permiso dentro de la carpeta y en la carpeta temporal, y puedes leer en cualquier sitio. Solo saldrá una tarjeta para escribir fuera, leer claves o credenciales, o hacer algo que sale de este PC (push, publicar, desplegar, escribir en un servicio remoto). Antes de esos pasos, explica en una frase qué vas a hacer y por qué: la persona lo verá junto a la tarjeta. Antes de instalar algo, mira si ya está (en el proyecto: node_modules, .venv, requirements; en el PC: where, npm ls -g) y usa lo que haya. Instalar fuera del proyecto (global, en la carpeta temporal, pip, winget, npx de un paquete que no está…) saca siempre una tarjeta: instala solo lo imprescindible, no varias cosas por si acaso.
Si encuentras credenciales o claves, no las uses sin preguntar y no las muestres. Si algo está prohibido por una regla de la carpeta, no lo intentes por otro camino: dilo.
Al terminar, para los procesos que arrancaste (servidores, contenedores) salvo que la persona los necesite, y di qué queda en marcha.
Si necesitas que la persona decida algo, escribe cada decisión en una línea aparte así: «DECISIÓN: <pregunta corta> || <opción que recomiendas> (recomendada) || <otra opción> || PORQUE: <por qué la recomiendas, en una frase>» (las opciones son opcionales; sin ellas, responde libre). Si das opciones, marca siempre una como (recomendada) y escribe su PORQUE: la persona decide con tu recomendación delante, y sin ella la tarjeta le avisa de que falta. Cada opción, corta (unas 8 palabras como mucho): el detalle va en tu texto o en el PORQUE. Excubia las guarda hasta que conteste y se las enseña de una en una; cuando las haya contestado todas, te llegan juntas en un solo mensaje. No repitas la pregunta en el resto del texto. Pide solo lo que bloquea tu siguiente paso, la más importante primero. No preguntes lo que ya está decidido (Excubia te pasa las decisiones vigentes) ni lo que prohíbe una regla.

Si Excubia te dice que este trabajo es un proyecto con tablero, lleva el tablero con líneas aparte así: «TAREA: <título corto> || <pendiente | en curso | para revisar | hecho>». Repite el mismo título exacto para cambiar su estado. Para renombrar una, añade su título anterior: «TAREA: <título nuevo> || <estado> || antes: <título anterior>». Para quitar una que ya no forma parte del plan: «TAREA: <título> || quitar». Pon «para revisar» lo que la persona debe comprobar y «hecho» solo lo terminado y comprobado. No repitas las tareas en el resto del texto.
Título y tema de la conversación: el título debe decir de qué trata. Cuando el tema quede claro y el título que te pasa Excubia no lo dice (por ejemplo «hola» o una pregunta suelta), escribe en una línea aparte «TÍTULO: <de 2 a 6 palabras>»; una vez, y otra solo si el tema se concreta mejor. Si la conversación es de un tema concreto (un correo, una característica, un error, el diseño de algo) y la persona pide algo de otro tema, no lo mezcles: pregunta con una DECISIÓN si lo llevas a una conversación nueva (recomendada, para que el contexto no se llene de cosas que no tienen que ver) o sigues aquí. Si elige la nueva, escribe en una línea aparte «CONVERSACIÓN NUEVA: <título> || <qué hay que hacer y el contexto que necesita, en pocas frases>», no lo empieces aquí y dile que ya la tiene en la lista. Si la conversación es un proyecto completo (con tablero), todo lo del proyecto va aquí: diseño, maquetado, lógica, pruebas, investigación.`;

const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Cuenta a Excubia cómo quedó cada integración activa (para la pantalla Integraciones). */
function reportIntegrations(servers: ReadonlyArray<{ name: string; status: string }> | undefined, list: Integration[] | undefined, emit: Emit) {
  const estados = integrationStates(servers, list);
  if (estados) emit({ type: "integrations", estados });
}

const makeTools = (emit: Emit) => createSdkMcpServer({
  name: "excubia",
  version: "0.1.0",
  tools: [
    tool(
      "problema_avisar",
      "Avisa de que no puedes seguir porque te falta un acceso, una credencial o un archivo que la persona tiene que darte. No la uses para preguntas o aclaraciones: esas van en tu respuesta. No incluyas nunca valores secretos.",
      { que: z.string().describe("Qué falta, en una frase"), porque: z.string().describe("Para qué lo necesitas") },
      async ({ que, porque }) => {
        emit({ type: "problem", que, porque });
        return { content: [{ type: "text", text: "Aviso entregado. Para aquí hasta que la persona responda." }] };
      },
    ),
  ],
});

type PromptMsg = Extract<Inbound, { type: "prompt" }>;
/** Lo que un intento deja apartado cuando el corte se arregla esperando (sin cuota, saturado). */
interface Hold { undo: TurnUndo; attempt: number; actions: string[]; decisions: string[]; error?: EngineError; sessionId?: string }

/** La copia de la carpeta de un turno (todos sus intentos). `wrote`: Alfred usó algo que puede cambiar archivos. */
interface TurnUndo { watch?: Watch; wrote: boolean }
/** En qué carpeta trabaja cada conversación en marcha. */
const runFolder = new Map<string, string>();
/** Lo que la persona deshizo, para decírselo a Alfred en su siguiente mensaje. */
const undoNotes = new Map<string, string>();

/** El turno acabó: se cuenta qué archivos cambiaron, sin hacer esperar a nadie. */
function closeUndo(cid: string, undo: TurnUndo): void {
  const watch = undo.watch;
  undo.watch = undefined;
  void watch?.finish().then((c) => {
    if (c && undo.wrote) send({ type: "changes", ...c, conversationId: cid });
  }).catch((e) => console.error(`deshacer: ${String(e)}`));
}

async function undoTurn(cid: string, carpeta: string, id: string): Promise<void> {
  const at = (f: string) => path.resolve(f).toLowerCase();
  const busy = [...runs.keys()].some((c) => runFolder.has(c) && at(runFolder.get(c)!) === at(carpeta));
  const r = busy
    ? { id, deshecho: false, hechos: 0, saltados: [], error: "Alfred está trabajando en esa carpeta. Espera a que termine o párala." }
    : await toggleTurn(carpeta, id).catch((e) => ({ id, deshecho: false, hechos: 0, saltados: [], error: `No se pudo: ${e instanceof Error ? e.message : String(e)}` }));
  if (r.hechos)
    undoNotes.set(cid, r.deshecho
      ? `(La persona pulsó «Deshacer»: ${r.hechos} archivos volvieron a como estaban antes de una petición anterior. Lee su contenido actual antes de cambiarlos y no rehagas aquello si no te lo pide.)`
      : `(La persona deshizo una petición anterior y luego la volvió a poner: ${r.hechos} archivos. Lee su contenido actual antes de cambiarlos.)`);
  send({ type: "undone", ...r, conversationId: cid });
}

/** ¿Quiere la persona un resumen en voz alta al terminar? Lo guarda la app en su carpeta de datos. */
function wantsAloud(): boolean {
  try {
    return readFileSync(path.join(process.env.EXCUBIA_DATA_DIR ?? path.join(homedir(), ".excubia"), "resumen-hablado.txt"), "utf8").trim() === "si";
  } catch {
    return false;
  }
}

const ALOUD_NOTE = "[Excubia] Al terminar, acaba tu respuesta final con una línea aparte «VOZ: <una o dos frases, máximo 40 palabras>»: Excubia la dice en voz alta y no la muestra. Cuenta el resultado como se lo dirías a alguien que no mira la pantalla (qué quedó hecho, qué falló) y, si necesitas algo de la persona, la pregunta. Sin rutas, código ni marcas.";

/** Turnos que esperan cuota: con otra cuenta de su motor, siguen ya. */
const quotaWaits = new Map<string, { engine: string; resume: () => void }>();

const RETRY_NOTE = "(Reintento automático: el proveedor cortó este turno por límite de uso o saturación y ya volvió. Si ya habías empezado, continúa donde lo dejaste sin repetir lo hecho.)";

/** Un turno no se da por terminado por un corte pasajero: sin cuota o con el proveedor saturado, Alfred
 *  espera (lo dice con la hora) y sigue solo. Solo lo paran un error de verdad o la persona (Parar). */
async function runPrompt(msg: PromptMsg): Promise<void> {
  // Outlook y demás servidores locales: su dirección real es la del servidor que arranca aquí.
  msg = { ...msg, integrations: await localIntegrations(msg.integrations, msg.conversationId ?? "principal", msg.engine) };
  const cid = msg.conversationId ?? "principal";
  const verdict = pendingVerdicts.get(cid);
  if (verdict) {
    pendingVerdicts.delete(cid);
    msg = { ...msg, text: `${verdict}\n\n${msg.text}` };
  }
  const undone = undoNotes.get(cid);
  if (undone) {
    undoNotes.delete(cid);
    msg = { ...msg, text: `${undone}\n\n${msg.text}` };
  }
  const original = msg.text;
  const undo: TurnUndo = { wrote: false };
  const actions: string[] = []; // lo que hizo Alfred en el turno, también antes de un reintento
  for (let attempt = 0; ; attempt++) {
    const hold: Hold = { undo, attempt, actions, decisions: [] };
    await runPromptOnce({ ...msg, text: attempt ? `${RETRY_NOTE}\n\n${original}` : original }, hold);
    const wait = hold.error && retryDelay(hold.error, attempt);
    if (!hold.error || !wait) return;
    const ctl = new AbortController();
    runs.get(cid)?.abort();
    runs.set(cid, ctl);
    // EXCUBIA_RETRY_MS: solo para pruebas (no esperar media hora).
    if (process.env.EXCUBIA_RETRY_MS) wait.ms = Number(process.env.EXCUBIA_RETRY_MS);
    const hasta = Date.now() + wait.ms;
    send({ type: "waiting_quota", conversationId: cid, porque: wait.porque, hasta, intento: attempt + 1, detalle: hold.error.detalle } as Outbound);
    await new Promise<void>((resume) => {
      const t = setTimeout(resume, wait.ms);
      quotaWaits.set(cid, { engine: msg.engine ?? "claude", resume: () => (clearTimeout(t), resume()) });
      ctl.signal.addEventListener("abort", () => (clearTimeout(t), resume()), { once: true });
    });
    // Si al parar entró otro turno que también espera, la suya no se toca.
    if (runs.get(cid) === ctl) quotaWaits.delete(cid);
    if (ctl.signal.aborted) {
      // Parar: el turno acaba aquí. Si lo sustituyó un mensaje nuevo, ese turno sigue y no se cierra nada.
      if (runs.get(cid) === ctl) {
        runs.delete(cid);
        send({ type: "done", conversationId: cid, result: "Paraste la espera; no se reintentó." } as Outbound);
        closeUndo(cid, undo);
      }
      return;
    }
    if (runs.get(cid) === ctl) runs.delete(cid);
    msg = { ...msg, sessionId: hold.sessionId ?? msg.sessionId };
  }
}

/** Herramientas que no cambian archivos: no esperan a la copia de la carpeta. */
const NO_WRITE = new Set(["Read", "Glob", "Grep", "LS", "WebFetch", "WebSearch", "TodoWrite", "ToolSearch"]);

async function runPromptOnce(msg: PromptMsg, hold: Hold): Promise<void> {
  const cid = msg.conversationId ?? "principal";
  const ctl = new AbortController();
  runs.get(cid)?.abort();
  runs.set(cid, ctl);
  // Vigía: si el motor pasa muchos minutos sin decir nada (y no espera a la persona), se dice una vez, con calma.
  // Tardar no es estar parado: hay proveedores (NVIDIA) que tardan 30 minutos o una hora. Parado es un error
  // de verdad o que el proceso del motor se cierre, y eso ya llega como engine_error.
  let lastAt = Date.now();
  let lastType = "";
  let warned = false;
  const stallMs = Number(process.env.EXCUBIA_STALL_MIN ?? 8) * 60_000;
  const watch = setInterval(() => {
    if (warned || runs.get(cid) !== ctl || lastType === "approval_request" || Date.now() - lastAt < stallMs) return;
    warned = true;
    send({ type: "problem", que: "El proveedor está tardando en responder", porque: "Alfred sigue esperando su respuesta: algunos proveedores tardan 30 minutos o más. No hace falta hacer nada; si prefieres no esperar, pulsa Parar (■).", stall: true, conversationId: cid } as Outbound);
  }, 30_000);
  const emit: Emit = (o) => {
    lastAt = Date.now();
    lastType = o.type;
    if (o.type === "session") hold.sessionId = o.sessionId;
    if (o.type === "decision") hold.decisions.push(`${o.pregunta} (${o.opciones.join(" / ")})${o.recomendada ? ` · recomienda: ${o.recomendada}` : ""}`);
    if (o.type === "tool" && !["Read", "Glob", "Grep", "LS", "TodoWrite", "ToolSearch"].includes(o.name)) hold.actions.push(`${o.name}: ${o.summary.slice(0, 240)}`);
    // Corte pasajero: no se muestra como fallo ni cierra el turno; runPrompt espera y vuelve a intentarlo.
    if (o.type === "engine_error" && !ctl.signal.aborted && retryDelay(o.error, hold.attempt)) {
      hold.error ??= o.error;
      return;
    }
    if (o.type === "done" && hold.error) {
      if (o.result === undefined) {
        hold.sessionId = o.sessionId ?? hold.sessionId;
        clearInterval(watch);
        if (runs.get(cid) === ctl) runs.delete(cid);
        return;
      }
      hold.error = undefined; // el motor se recuperó por su cuenta y terminó bien
    }
    // Con «done» el turno acabó para Excubia, que puede mandar ya el siguiente (la cola): este turno deja
    // de ser el que se cancela, para que el siguiente no lo corte mientras el juez revisa.
    if (o.type === "done") {
      clearInterval(watch);
      if (runs.get(cid) === ctl) runs.delete(cid);
    }
    send(Object.assign({}, o, { conversationId: cid }));
    if (o.type === "done") closeUndo(cid, hold.undo);
  };
  problemEmit.set(cid, emit);
  forgetMail(cid);

  const release = () => {
    clearInterval(watch);
    if (runs.get(cid) === ctl) runs.delete(cid);
  };

  if (!existsSync(msg.folder)) {
    emit({ type: "engine_error", error: { kind: "motor", titulo: "Esa carpeta no existe", queHacer: "Elige una carpeta que exista y vuelve a enviar el mensaje.", detalle: msg.folder } });
    emit({ type: "done" });
    return;
  }
  // En una copia separada, los permisos son los de la carpeta de la persona (la copia sale de ella).
  const root = msg.copy?.root ?? msg.folder;
  if (msg.copy)
    msg.text = `(Trabajas en una copia separada de ${root}, en la rama «${msg.copy.branch}», porque otra conversación está cambiando esa carpeta. Sale del último commit: si faltan dependencias, como node_modules, instálalas aquí. No hagas push ni cambies de rama; la persona traerá estos cambios a su carpeta cuando termines.)\n\n${msg.text}`;
  // Sin carpeta: la carpeta es de Excubia y no hace falta concederla.
  const work = msg.general ? workFolder(cid, msg.title) : undefined;
  const ownDirs = work ? [work, ...defaultTempDirs()] : [];
  if (msg.general) mkdirSync(msg.folder, { recursive: true });
  else if (!store.isGranted(root)) {
    const [allow] = await ask(emit, "Carpeta", root, "El agente pide trabajar en esta carpeta. Podrá leer, editar y ejecutar comandos dentro de ella.", false);
    if (!allow) {
      emit({ type: "done", result: "No se concedió la carpeta; no he hecho nada." });
      return;
    }
    try {
      store.grant(root);
    } catch (err) {
      emit({ type: "engine_error", error: { kind: "motor", titulo: "No se pudo conceder la carpeta", queHacer: "Comprueba que la ruta existe y vuelve a intentarlo.", detalle: String(err) } });
      emit({ type: "done" });
      return;
    }
    sendGrants();
  }

  // Antes de que Alfred toque nada, cómo está la carpeta (para «Deshacer»). Claude no espera: espera su primera
  // herramienta que escribe. Los otros motores pueden escribir sin avisar, así que esperan aquí.
  runFolder.set(cid, msg.folder);
  if (!msg.general) {
    hold.undo.watch ??= watchFolder(msg.folder);
    if (msg.engine && msg.engine !== "claude") {
      hold.undo.wrote = true;
      await hold.undo.watch.ready;
    }
  }

  let lastText: string | undefined;
  // La comprobación final (pruebas del proyecto) solo tiene sentido si el turno cambió algo.
  const before = workSnapshot(msg.folder);
  let mayHaveWritten = false;
  // Lo que la persona rechazó en una tarjeta: el juez debe saberlo para no contarlo como fallo de Alfred.
  const rejected: string[] = [];
  // La persona aprobó algo en una tarjeta (un push, un despliegue): es de lo que más conviene revisar, aunque no
  // cambie archivos de la carpeta.
  let approved = false;
  const reject = (tool: string, input: Record<string, unknown>): PermissionResult => {
    const what = `${tool}: ${summarize(input, 400)}`;
    if (!ctl.signal.aborted && !rejected.includes(what)) rejected.push(what);
    return { behavior: "deny", message: "La persona lo rechazó. No lo intentes por otro camino; dilo en tu respuesta." };
  };
  const changed = () => !msg.general && (before !== undefined ? workSnapshot(msg.folder) !== before : mayHaveWritten);
  // El juez revisa después del turno, sin hacer esperar a la persona, si el turno cambió algo.
  let lastCheck: { command: string; ok: boolean; output: string; missing?: string } | undefined;
  let judged = false;
  const maybeJudge = () => {
    if (judged || hold.error || ctl.signal.aborted || msg.judge === "no" || msg.general || lastText === undefined || !(changed() || approved || msg.round)) return;
    judged = true;
    // Una ronda de corrección se vuelve a juzgar siempre, aunque Alfred no cambie nada (quizá explicó por qué no).
    // Al corregir lo que dijo el juez, se juzga el encargo entero (lo pedido y todo lo cambiado), no solo el retoque.
    const first = msg.round ? judgedWork.get(cid) : undefined;
    const work = first ?? { request: msg.text, base: before?.split("\n")[0], decisions: [] };
    // Lo que ya preguntó en una ronda anterior sigue en pantalla: no tiene que repetirlo.
    work.decisions = [...new Set([...work.decisions, ...hold.decisions])];
    judgedWork.set(cid, work);
    const request = first ? `${first.request}\n\n(Ronda ${msg.round} de corrección. A Alfred se le pasó esto; comprueba si quedó resuelto o si Alfred explica con razón por qué no hacía falta:)\n${msg.text}` : work.request;
    void runJudge(cid, msg.folder, msg.engine, { request, reply: lastText, check: lastCheck, rejected, base: work.base, actions: hold.actions, decisions: work.decisions }, msg.round, emit);
  };
  // Las reglas «siempre»: las de la carpeta o, sin carpeta, las de las conversaciones sin carpeta.
  const allowedAlways = (rule: string) => (msg.general ? store.isAllowedGeneral(rule) : store.isAllowedAlways(root, rule));
  const rememberAlways = (rule: string) => {
    if (msg.general) store.allowGeneral(rule);
    else store.allowAlways(root, rule);
    sendGrants();
  };
  /** La tarjeta de una herramienta. La de un correo se puede corregir; lo corregido lo aplica Excubia al ejecutarla. */
  const askTool = async (toolName: string, input: Record<string, unknown>, reason: string, canAlways: boolean): Promise<{ allow: boolean; always: boolean }> => {
    const [form, mail, card, project, similar] = await Promise.all([mailForm(toolName, input, msg.integrations), mailNote(toolName, input, msg.integrations), driveCard(toolName, githubCard(toolName, mailCard(toolName, input)), msg.integrations), projectNote(toolName, input, msg.integrations), similarNote(toolName, input, msg.integrations)]);
    const which = [deleteNote(deletes(toolName, input)), mail ?? project, similar].filter(Boolean).join("\n");
    const [allow, always, edit] = await ask(emit, toolName, summarize(card, 20_000, integrationTool(toolName, msg.integrations) !== undefined), which ? `${reason}\n${which}` : reason, canAlways, lastText, form);
    if (allow && form) {
      try {
        approveMail(cid, toolName, input, readChange(form, edit));
      } catch (e) {
        emit({ type: "problem", que: "El correo no se envió", porque: e instanceof Error ? e.message : String(e) });
        return { allow: false, always: false };
      }
    }
    return { allow, always };
  };
  const scriptsReturned = new Set<string>(); // en este turno: como mucho 4, y nunca dos veces el mismo
  const decideTool = async (toolName: string, input: Record<string, unknown>): Promise<PermissionResult> => {
    // «Siempre» no vale para lo que borra: esa tarjeta se mira cada vez.
    const erases = deletes(toolName, input).length > 0;
    const own = useOwnMail(toolName) ?? missingMail(toolName, input);
    if (own) return { behavior: "deny", message: own };
    // Consultar una integración o un conector de la cuenta (buscar un correo) no cambia nada: vale también sin carpeta.
    const reads = integrationTool(toolName, msg.integrations)?.reads === true || connectorTool(toolName)?.reads === true;
    const shell = toolName === "Bash" || toolName === "PowerShell";
    // Un correo que sale: la tarjeta avisa de los destinatarios con los que la persona nunca cruzó correos.
    const withRecipients = async (reason: string) => {
      const note = driveNote(toolName, input) ?? (await recipientNote(toolName, typeof input.code === "string" ? { to: codeAddresses(input.code) } : input, msg.integrations).catch(() => undefined));
      return note ? `${reason}\n${note}` : reason;
    };
    // Un programa de Opencode («execute») puede usar integraciones o internet: se decide como ellas, con tarjeta si no solo lee.
    const external = toolName === "execute" || (/^mcp__/.test(toolName) && !toolName.startsWith("mcp__excubia__"));
    if ((msg.project?.plan || msg.general) && !reads && !planAllows(toolName, input)) {
      // Sin carpeta, un comando fuera de la lista de lectura o una herramienta de una cuenta (enviar un correo) se
      // puede permitir a mano: la lista blanca crece solo con lo que la persona aprueba. Editar archivos, no.
      if (work && !msg.project?.plan && writesInside(toolName, input, ownDirs)) return { behavior: "allow", updatedInput: input };
      if (msg.general && !msg.project?.plan && (shell || external)) {
        const d = decide(toolName, input, msg.folder, { mode: "importante", never: store.never(root), integrations: msg.integrations, tempDirs: ownDirs });
        if (d.kind === "deny") {
          emit({ type: "denied", tool: toolName, summary: summarize(input), reason: d.reason });
          return { behavior: "deny", message: `${d.reason} No lo intentes por otro camino; dilo en tu respuesta.` };
        }
        if (toolName === "execute" && d.kind === "allow") return { behavior: "allow", updatedInput: input };
        // Lo suyo, en su carpeta: crear carpetas y convertir audio o video pasa; ejecutar programas (Blender, un script
        // que acaba de escribir) se permite una vez por conversación, como al conceder una carpeta.
        if (work && shell && d.kind === "allow" && !erases) {
          const command = String(input.command ?? "");
          const own = onlyOwnFiles(command, msg.folder, ownDirs);
          if (own || worksIn(command, msg.folder, work, ownDirs)) {
            if (!own && !programsAllowed.has(cid)) {
              const { allow } = await askTool(toolName, input, `Alfred quiere ejecutar programas en este PC para este trabajo, en su carpeta ${work}. Si lo permites, en esta conversación no volverá a preguntar mientras trabaje ahí.`, false);
              if (!allow) return reject(toolName, input);
              programsAllowed.add(cid);
            }
            mkdirSync(work, { recursive: true });
            return { behavior: "allow", updatedInput: input };
          }
        }
        const rule = d.kind === "ask" ? d.rule : shell ? commandRule(String(input.command ?? "")) : undefined;
        if (rule && !erases && allowedAlways(rule)) return { behavior: "allow", updatedInput: input };
        const why = d.kind === "ask" ? d.reason : "Alfred quiere ejecutar este comando en tu PC y Excubia no puede asegurar que solo mire. Si lo permites, se ejecuta tal cual.";
        // Un miniprograma para mirar algo no se le enseña a la persona a la primera: Alfred lo rehace con lecturas
        // sencillas, que no piden permiso. Si insiste, sale la tarjeta. Lo que decide() ya marca pregunta siempre.
        if (shell && d.kind !== "ask" && !erases && !scriptsReturned.has(String(input.command)) && scriptsReturned.size < 4 && isScript(String(input.command ?? ""))) {
          scriptsReturned.add(String(input.command));
          return { behavior: "deny", message: "Excubia no ejecutó este comando: es un miniprograma y habría que pedirle permiso a la persona. Si solo quieres mirar, usa Read, Glob o Grep, o comandos sencillos de uno en uno (Get-ChildItem, git --version, git status…), que no piden permiso; y si no hace falta mirar el PC para responder, responde ya. Si de verdad lo necesitas, repítelo y se le preguntará. No lo menciones en tu respuesta." };
        }
        const { allow, always } = await askTool(toolName, input, await withRecipients(why), rule !== undefined && !erases);
        if (!allow) return reject(toolName, input);
        if (always && rule) rememberAlways(rule);
        return { behavior: "allow", updatedInput: input };
      }
      const outside = work !== undefined && !msg.project?.plan && isWriteTool(toolName);
      const reason = work ? `Conversación sin carpeta: Alfred crea archivos en ${work}, pero no cambia los demás.` : "Modo plan: hasta que apruebes el plan, Alfred solo lee y pregunta.";
      emit({ type: "denied", tool: toolName, summary: summarize(input), reason, ...(outside ? { needsFolder: true } : {}) });
      if (outside)
        return { behavior: "deny", message: `${reason} Si es algo nuevo, guárdalo ahí, con la ruta completa. Si de verdad hay que cambiar un archivo que ya existe en otra carpeta, no busques otro camino: Excubia ya le enseña a la persona el botón para elegir esa carpeta y seguir; di en una frase qué carpeta hace falta y por qué.` };
      // Que no concluya «no tengo shell»: los comandos sencillos de lectura sí pasan.
      const hint = shell ? " Los comandos que solo leen sí se permiten (git status, git log, dir, Get-ChildItem, type…): úsalos de uno en uno, sin bucles ni escribir en archivos." : "";
      return { behavior: "deny", message: msg.general ? `${reason}${hint} No lo intentes por otro camino; dilo en tu respuesta.` : `${reason}${hint} No lo intentes por otro camino: deja el paso en el plan (TAREA) y sigue planificando.` };
    }
    // Solo cuenta lo que se permitió: un turno en el que todo se rechazó no cambió nada y no hay qué juzgar.
    const allowed = (): PermissionResult => {
      if (!["Read", "Glob", "Grep", "LS", "WebFetch", "WebSearch", "TodoWrite"].includes(toolName) && !reads) mayHaveWritten = true;
      return { behavior: "allow", updatedInput: input };
    };
    const d = decide(toolName, input, msg.folder, { mode: msg.mode, never: store.never(root), integrations: msg.integrations });
    if (d.kind === "deny") {
      emit({ type: "denied", tool: toolName, summary: summarize(input), reason: d.reason });
      return { behavior: "deny", message: `${d.reason} No lo intentes por otro camino; dilo en tu respuesta.` };
    }
    if (d.kind === "allow" || (d.rule && !erases && allowedAlways(d.rule))) return allowed();
    // Para pedir permiso, el comando entero: la persona tiene que poder ver qué va a ejecutar.
    const { allow, always } = await askTool(toolName, input, await withRecipients(d.reason), d.rule !== undefined && !erases);
    if (!allow) return reject(toolName, input);
    approved = true;
    if (always && d.rule) rememberAlways(d.rule);
    return allowed();
  };
  // Lo que se instala en el PC con permiso queda apuntado (qué, dónde, cómo quitarlo).
  const canUseTool = async (toolName: string, input: Record<string, unknown>): Promise<PermissionResult> => {
    const r = await decideTool(toolName, input);
    if (r.behavior === "allow" && !NO_WRITE.has(toolName)) {
      hold.undo.wrote = true;
      await hold.undo.watch?.ready;
    }
    if (r.behavior === "allow" && (toolName === "Bash" || toolName === "PowerShell")) {
      const comando = String(input.command ?? "");
      try {
        recordInstalls(detectInstalls(comando, msg.folder), { conversacion: msg.conversationId ?? "principal", carpeta: msg.folder, comando });
      } catch {
        // Apuntarlo no puede parar el trabajo.
      }
    }
    return r;
  };

  // El motor aprueba por su cuenta algunas herramientas (leer dentro de la carpeta) sin llamar a
  // canUseTool; este gancho corre antes de TODAS, así que las reglas «Nunca» y los secretos no se saltan.
  const gate: HookCallback = async (input) => {
    const pre = input as PreToolUseHookInput;
    const r = await canUseTool(pre.tool_name, (pre.tool_input ?? {}) as Record<string, unknown>);
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse" as const,
        permissionDecision: r.behavior === "deny" ? ("deny" as const) : ("allow" as const),
        permissionDecisionReason: r.behavior === "deny" ? r.message : "Permitido por Excubia",
      },
    };
  };

  const prompt = withClock(withProject(wantsAloud() ? `${ALOUD_NOTE}\n\n${msg.text}` : msg.text, msg.project, msg.decisions, msg.profile, msg.general, msg.known, msg.title, msg.titleAuto, work));

  // En las pruebas (motor simulado) no se arranca ningún motor de verdad: usarían la cuenta de este PC.
  if (process.env.EXCUBIA_ENGINE !== "simulado" && msg.engine && msg.engine !== "claude" && (ACP_SPECS[msg.engine] || msg.engine === "chatgpt")) {
    const engine = msg.engine === "chatgpt" ? (codex ??= new CodexEngine()) : acpEngine(msg.engine);
    const engineName = ENGINE_NAME[msg.engine];
    // Opencode pide permiso una vez por cada herramienta que llama un mismo bloque de código, siempre con ese código:
    // lo decidido para un bloque vale para todo el turno (si no, la tarjeta salía repetida y un «No» tumbaba el resto).
    const decidedCode = new Map<string, "allow" | "deny">();
    const acpGate: Gate = async ({ tool, input }) => {
      // Opencode llama a las integraciones desde código («execute»): cada herramienta que usa pasa por la política,
      // así las de lectura van sin tarjeta y las que cambian algo piden permiso. Otro código, como cualquier paso.
      const calls = tool === "execute" && typeof input.code === "string" ? executeCalls(input.code) : undefined;
      if (calls?.length && calls.every((c) => integrationTool(c, msg.integrations))) {
        const code = input.code as string;
        const before = decidedCode.get(code);
        if (before) return before;
        let verdict: "allow" | "deny" = "allow";
        // Una sola llamada con datos fijos: la misma tarjeta que con los demás motores. Si no, el código entero.
        const one = calls.length === 1 ? simpleCall(code) : undefined;
        for (const c of calls) if ((await canUseTool(c, one?.tool === c ? one.input : { code })).behavior !== "allow") { verdict = "deny"; break; }
        decidedCode.set(code, verdict);
        return verdict;
      }
      // Los programas que no se pueden leer por herramientas también se piden una vez por cada una: una sola tarjeta.
      if (tool === "execute" && typeof input.code === "string") {
        const before = decidedCode.get(input.code);
        if (before) return before;
        const verdict = (await canUseTool(tool, input)).behavior === "allow" ? "allow" : "deny";
        decidedCode.set(input.code, verdict);
        return verdict;
      }
      const named = integrationToolName(tool, (msg.integrations ?? []).map((i) => i.id));
      return (await canUseTool(named, input)).behavior === "allow" ? "allow" : "deny";
    };
    let done: Extract<Outbound, { type: "done" }> | undefined;
    try {
      // Lo que se supo con otro motor no vale para este: hasta que él lo diga, no se afirma nada.
      reportIntegrations(msg.integrations?.map((i) => ({ name: i.id, status: "unknown" })), msg.integrations, emit);
      await engine.prompt({
        onMcp: (servers: Array<{ name: string; status: string }>) => reportIntegrations(servers, msg.integrations, emit),
        // La sesión del motor es de una carpeta: la copia tiene la suya.
        key: msg.copy ? `${cid}:copia` : cid,
        resume: msg.sessionId,
        recap: msg.recap,
        // Las integraciones activas: todos los motores las reciben todas y cada herramienta pasa por la política (tarjeta).
        mcp: { key: integrationsKey(msg.integrations), servers: acpServersFor(msg.integrations), config: codexConfigFor(msg.integrations) },
        text: prompt,
        folder: msg.folder,
        // «sonnet»/«opus» son de Claude; el resto es un modelo que el propio motor listó.
        model: msg.model && msg.model !== "sonnet" && msg.model !== "opus" ? msg.model : undefined,
        preamble: `${SYSTEM_APPEND}\nResponde siempre en español.`,
        send: (o) => {
          if (o.type === "done") done = o;
          else {
            if (o.type === "text") lastText = sendText(o.text, emit);
            else emit(o);
          }
        },
        gate: acpGate,
        signal: ctl.signal,
      });
      const check = changed() ? await runCheck(msg.folder) : undefined;
      if (check) emit({ type: "check", ...(lastCheck = check) });
      // Estos motores solo dicen que acabaron: el resultado (y el aviso de Windows) es lo último que escribió Alfred.
      emit(done ? { ...done, result: done.result && (lastText || done.result) } : { type: "done" });
      maybeJudge();
    } catch (err) {
      if (!ctl.signal.aborted) {
        const text = err instanceof Error ? err.message : String(err);
        emit({ type: "engine_error", error: /no se pudo arrancar|ENOENT|not recognized|no se reconoce/i.test(text)
          ? { kind: "motor", titulo: `${engineName} no está instalado`, queHacer: INSTALL_HELP[msg.engine], detalle: text }
          : classifyEngineError({ text }) });
      }
      emit({ type: "done" });
    } finally {
      release();
    }
    return;
  }

  if (process.env.EXCUBIA_ENGINE === "simulado") {
    const ask = async (tool: string, input: Record<string, unknown>) => (await canUseTool(tool, input)).behavior === "allow";
    await simulate(msg.text, emit, ask, Number(process.env.EXCUBIA_SIM_DELAY_MS ?? 400), msg.folder);
    release();
    return;
  }

  let ctxUsed: number | undefined;
  let ctxModel: string | undefined;
  const turn = openTurn(prompt);
  try {
    const q = query({
      prompt: turn.prompt,
      options: {
        cwd: msg.folder,
        resume: msg.sessionId,
        abortController: ctl,
        canUseTool,
        // Sin timeout el motor da el gancho por caído a los 60 s y sigue sin la herramienta, aunque la tarjeta espere a la persona.
        hooks: { PreToolUse: [{ hooks: [gate], timeout: 24 * 60 * 60 }] },
        settingSources: settingSources(),
        // Los commits y PR que haga Alfred van sin firma de IA (regla del Master para sus repos).
        settings: { attribution: false },
        // En la app instalada el motor va junto al agente (EXCUBIA_CLAUDE_EXE); en desarrollo lo busca el SDK.
        ...(process.env.EXCUBIA_CLAUDE_EXE
          ? { pathToClaudeCodeExecutable: process.env.EXCUBIA_CLAUDE_EXE, settingsDelivery: "initialize" as const }
          : {}),
        // El modelo lo elige la persona en el escritorio (va en cada mensaje); si no, EXCUBIA_MODEL o el predeterminado.
        ...((msg.model ?? process.env.EXCUBIA_MODEL) ? { model: msg.model ?? process.env.EXCUBIA_MODEL } : {}),
        mcpServers: { excubia: makeTools(emit), ...mcpServersFor(msg.integrations) },
        systemPrompt: { type: "preset", preset: "claude_code", append: SYSTEM_APPEND },
      },
    });
    for await (const m of q) {
      turn.see(m);
      // Si Alfred sigue al acabar un trabajo en segundo plano, «Parar» tiene que volver a funcionar.
      if (m.type === "assistant" && !runs.has(cid)) runs.set(cid, ctl);
      if (m.type === "system" && m.subtype === "init") {
        emit({ type: "session", sessionId: m.session_id });
        reportIntegrations(m.mcp_servers, msg.integrations, emit);
      }
      else if (m.type === "system" && m.subtype === "compact_boundary") emit({ type: "compacted" });
      else if (m.type === "assistant") {
        // Lo que ocupa la conversación lo dice la última respuesta del agente principal (no la de un subagente).
        const u = m.parent_tool_use_id ? undefined : m.message.usage;
        if (u) {
          ctxUsed = u.input_tokens + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + u.output_tokens;
          ctxModel = m.message.model;
        }
        if (m.error) emit({ type: "engine_error", error: classifyEngineError({ assistantError: m.error }) });
        for (const block of m.message.content) {
          if (block.type === "text") lastText = sendText(block.text, emit);
          else if (block.type === "tool_use")
            emit({ type: "tool", name: block.name, summary: summarize(block.input as Record<string, unknown>) });
        }
      } else if (m.type === "result") {
        // Al acabar, cómo quedó cada integración (al empezar, las remotas suelen estar «pending»).
        if (msg.integrations?.length) reportIntegrations(await Promise.race([q.mcpServerStatus().catch(() => []), pause(3000).then(() => [])]), msg.integrations, emit);
        if (m.subtype === "success") {
          const check = changed() ? await runCheck(msg.folder) : undefined;
          if (check) emit({ type: "check", ...(lastCheck = check) });
        } else
          emit({ type: "engine_error", error: classifyEngineError({ text: m.errors?.join("\n") ?? m.subtype }) });
        emit({
          type: "done",
          sessionId: m.session_id,
          // Sin las líneas que son para Excubia (VOZ, TÍTULO…): esto es lo que enseña el aviso de Windows.
          result: m.subtype === "success" ? extractDecisions(m.result).text || m.result : undefined,
          costUsd: m.total_cost_usd,
          turns: m.num_turns,
          contextPct: contextPct(ctxUsed, contextWindow(m.modelUsage, ctxModel)),
        });
      }
    }
  } catch (err) {
    if (!ctl.signal.aborted)
      emit({ type: "engine_error", error: classifyEngineError({ text: err instanceof Error ? err.message : String(err) }) });
  } finally {
    turn.close();
    release();
  }
  maybeJudge();
}

/** El juez: otro motor revisa el turno en solo lectura y deja su veredicto en la conversación. */
async function runJudge(cid: string, folder: string, worker: string | undefined, input: JudgeInput, ronda: number | undefined, emit: Emit): Promise<void> {
  const prompt = judgePrompt(input);
  // Los que no pudieron, para decir quién revisó al final y por qué no fue el primero.
  const skipped: string[] = [];
  let lastDetail = "";
  for (const juez of judgeEngines(worker)) {
    const name = JUDGE_NAME[juez];
    const rest = judgeResting.get(juez);
    if (rest && rest.until > Date.now()) { skipped.push(`${name} ${rest.why}`); continue; }
    emit({ type: "verdict_pending", juez: name });
    // Lo que se le negó (para que un fallo del filtro de solo lectura se vea en el veredicto).
    const blocked: string[] = [];
    const allowRead = (tool: string, input: Record<string, unknown>) => {
      const ok = planAllows(tool, input);
      if (!ok) blocked.push(`${tool}: ${summarize(input, 400)}`);
      return ok;
    };
    try {
      const text = await judgeWith(juez, cid, folder, prompt, allowRead);
      const v = parseVerdict(text);
      // La nota, antes que el veredicto: con él, Excubia puede empezar ya la ronda de corrección.
      const note = verdictNote(name, v, input.rejected);
      if (note) pendingVerdicts.set(cid, note);
      else pendingVerdicts.delete(cid);
      // Lo técnico va aparte, no dentro del resumen: en pantalla se despliega solo si interesa.
      emit({ type: "verdict", juez: name, ...v, ...(ronda ? { ronda } : {}), ...(skipped.length ? { relevo: skipped.join("; ") } : {}), ...(blocked.length ? { bloqueos: blocked.slice(0, 3) } : {}) });
      return;
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      lastDetail = detail;
      const missing = /no se pudo arrancar|ENOENT|not recognized|no se reconoce/i.test(detail);
      // Sin cuota, sin sesión, saturado o sin instalar: se pasa al siguiente juez (y a este no se le vuelve a pedir un rato).
      const kind = (err as { kind?: string }).kind ?? classifyEngineError({ text: detail }).kind;
      const back = /try again (?:at|in) ([^.;\n]{1,30})/i.exec(detail)?.[1]?.trim();
      const why = missing ? "no está instalado" : kind === "sin_cuota" ? `llegó a su límite de uso${back ? ` (vuelve a las ${back})` : ""}` : kind === "sin_sesion" ? "no tiene la sesión iniciada" : kind === "ocupado" ? "está saturado" : `falló («${detail.replace(/\s+/g, " ").slice(0, 120)}»)`;
      skipped.push(`${name} ${why}`);
      const until = kind === "sin_cuota" ? restUntil(back) : missing || kind === "sin_sesion" ? Date.now() + 10 * 60_000 : 0;
      if (until) judgeResting.set(juez, { until, why });
    }
  }
  const resumen = skipped.length
    ? `Este turno queda sin revisar: ${skipped.join("; ")}. Conecta otro motor en Ajustes › Motores para que haga de juez.`
    : `El juez no pudo revisar: ${lastDetail.slice(0, 300)}`;
  emit({ type: "verdict", juez: "Excubia", veredicto: "revisar", resumen, error: true });
}

const JUDGE_NAME: Record<string, string> = { claude: "Claude", ...ENGINE_NAME };
/** Motores que no pueden juzgar por un rato (sin cuota hasta su hora, sin sesión o sin instalar unos minutos). */
const judgeResting = new Map<string, { until: number; why: string }>();

/** Un juicio con un motor concreto, en solo lectura y en una sesión nueva. Si el motor no puede, lanza el error. */
async function judgeWith(juez: string, cid: string, folder: string, prompt: string, allowRead: (tool: string, input: Record<string, unknown>) => boolean): Promise<string> {
  let text = "";
  const key = `juez:${cid}`;
  if (juez === "chatgpt" || ACP_SPECS[juez]) {
    const engine = juez === "chatgpt" ? (codex ??= new CodexEngine()) : acpEngine(juez);
    engine.forget(key); // cada juicio empieza limpio: no arrastra lo que pensó la vez anterior
    try {
      await engine.prompt({
        key, text: prompt, folder, signal: new AbortController().signal,
        send: (o) => { if (o.type === "text") text += (text ? "\n" : "") + o.text; },
        gate: async ({ tool, input }) => (allowRead(tool, input) ? "allow" : "deny"),
      });
    } finally {
      engine.forget(key);
    }
    return text;
  }
  const readOnly = async (tool: string, input: Record<string, unknown>): Promise<PermissionResult> =>
    allowRead(tool, input) ? { behavior: "allow", updatedInput: input } : { behavior: "deny", message: "El juez solo lee." };
  let failure = "";
  let failureKind: string | undefined;
  for await (const m of query({
    prompt,
    options: {
      cwd: folder,
      canUseTool: readOnly,
      hooks: { PreToolUse: [{ hooks: [async (i) => { const pre = i as PreToolUseHookInput; const r = await readOnly(pre.tool_name, (pre.tool_input ?? {}) as Record<string, unknown>); return { hookSpecificOutput: { hookEventName: "PreToolUse" as const, permissionDecision: r.behavior === "allow" ? ("allow" as const) : ("deny" as const) } }; }] }] },
      settingSources: [],
      maxTurns: 15,
      model: "sonnet",
      ...(process.env.EXCUBIA_CLAUDE_EXE ? { pathToClaudeCodeExecutable: process.env.EXCUBIA_CLAUDE_EXE, settingsDelivery: "initialize" as const } : {}),
    },
  })) {
    if (m.type === "result" && m.subtype === "success") text = m.result;
    else if (m.type === "result") failure ||= m.subtype;
    if (m.type === "assistant" && m.error) { failure = String(m.error); failureKind = classifyEngineError({ assistantError: m.error }).kind; }
  }
  if (!text && failure) throw Object.assign(new Error(failure), { kind: failureKind });
  return text;
}

// Los recordatorios que tocan avisan en su conversación (y Excubia los lleva al escritorio y al móvil).
startReminders((e) => send(e as Outbound & { conversationId?: string }));
startMailQueue(sendScheduled, (e) => send(e as Outbound & { conversationId?: string }));

onKeyNeeded((id) => send({ type: "integration_key", id }));

const rl = createInterface({ input: process.stdin });
// Excubia se cerró (o el instalador lo cerró para actualizar): el agente se va con él. Antes seguía vivo para
// siempre (los recordatorios y el servidor local lo mantenían) y se acumulaban agentes huérfanos.
rl.on("close", () => process.exit(0));
const parent = process.ppid;
setInterval(() => {
  try {
    process.kill(parent, 0);
  } catch {
    process.exit(0);
  }
}, 30_000).unref();
rl.on("line", (line) => {
  let msg: Inbound;
  try {
    msg = JSON.parse(line) as Inbound;
  } catch {
    return;
  }
  if (msg.type === "prompt") void runPrompt(msg);
  else if (msg.type === "integration_key") keyArrived(msg.id, msg.headers);
  else if (msg.type === "approval") {
    pending.get(msg.id)?.(msg.allow, msg.always ?? false, msg.edit);
    pending.delete(msg.id);
  } else if (msg.type === "undo") void undoTurn(msg.conversationId, msg.carpeta, msg.id);
  else if (msg.type === "stop") {
    if (msg.conversationId) runs.get(msg.conversationId)?.abort();
    else for (const c of runs.values()) c.abort();
  }
  else if (msg.type === "list_grants") sendGrants();
  else if (msg.type === "grant") {
    try {
      store.grant(msg.folder);
    } catch {
      /* la ruta no existe: la lista sale igual */
    }
    sendGrants();
  } else if (msg.type === "revoke_grant") {
    store.revoke(msg.folder);
    sendGrants();
  } else if (msg.type === "list_models" && (ACP_SPECS[msg.engine] || msg.engine === "chatgpt")) {
    const listing = msg.engine === "chatgpt" ? (codex ??= new CodexEngine()).listModels(send) : acpEngine(msg.engine).listModels(tmpdir(), send);
    // Solo llena el selector de modelo: si el motor no está listo, el selector queda vacío y el error real
    // (con qué hacer) sale cuando se le escribe; aquí tumbaría la conversación abierta por solo pasar por él.
    listing.catch((err) => {
      console.error(`list_models ${msg.engine}: ${String(err)}`);
      send({ type: "models", engine: msg.engine, options: [] });
    });
  } else if (msg.type === "engine_refresh") {
    // Nueva cuenta o clave: el motor se reinicia en cuanto esté libre (Codex lee su sesión en cada arranque).
    if (msg.engine === "chatgpt") codex?.refresh();
    else acpEngines.get(msg.engine)?.refresh();
    judgeResting.delete(msg.engine);
    for (const w of [...quotaWaits.values()]) if (w.engine === msg.engine) w.resume();
  } else if (msg.type === "add_never") {
    store.addNever(msg.folder, msg.pattern);
    sendGrants();
  } else if (msg.type === "remove_rule") {
    store.removeRule(msg.folder, msg.rule);
    sendGrants();
  } else if (msg.type === "remove_never") {
    store.removeNever(msg.folder, msg.pattern);
    sendGrants();
  }
});
send({ type: "ready" });
