import type { Area, Hallazgo, Veredicto } from "./judge.ts";
import type { MailForm } from "./mail.ts";
// Mensajes entre el núcleo (Tauri) y este proceso: una línea JSON por mensaje, por stdin/stdout.
import type { EngineError } from "./errors.ts";
import type { Photo } from "./photos.ts";
import type { Progress } from "./progress.ts";
import type { ChangesEvent, UndoResult } from "./undo.ts";
import { personalFolders, windowsRegion } from "./folders.ts";

/** Una integración activa (servidor MCP oficial). Las cabeceras llevan la clave: no se guardan ni se publican. */
export interface Integration {
  id: string;
  url: string;
  headers: Record<string, string>;
  /** El proveedor la abre en solo lectura: todas sus herramientas pasan sin tarjeta. */
  lectura: boolean;
  /** Si no es de solo lectura, las herramientas que solo leen (el resto pide permiso). */
  libres: string[];
  /** El pase caduca (Google, Microsoft): el servidor local pone el vigente en cada llamada. */
  renueva?: boolean;
}

/** El proyecto de la carpeta: objetivo con las palabras de la persona y su tablero. */
export interface ProjectContext {
  goal: string;
  tasks: { titulo: string; estado: string }[];
  /** Modo plan: el proyecto acaba de empezar y la persona aún no aprobó el plan. */
  plan?: boolean;
}

/** Una decisión que la persona ya tomó en esta carpeta (Excubia las registra al contestar). */
export interface DecidedContext {
  pregunta: string;
  respuesta: string;
  fecha: string;
}

/** Una carpeta en la que la persona ya trabajó con Excubia (para las conversaciones sin carpeta). */
export interface KnownFolder {
  folder: string;
  last?: string;
  goal?: string;
  done?: number;
  total?: number;
}

/**
 * Lo que Alfred lee antes del mensaje: el proyecto (objetivo y tablero) y las decisiones vigentes de la
 * carpeta. Va en cada turno, así que siempre está al día sin reiniciar el motor ni la app.
 */
/** La hora del PC para Alfred: sin ella, «recuérdamelo en dos horas» o «el viernes» no se pueden programar bien. */
export function withClock(text: string, d = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `[Excubia] Ahora: ${["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"][d.getDay()]} ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())} (hora del PC).\n\n${text}`;
}

export function withProject(text: string, p?: ProjectContext, decided: DecidedContext[] = [], profile?: Record<string, string>, general = false, folders: KnownFolder[] = [], title?: string, titleAuto = false, work?: string): string {
  const blocks: string[] = [];
  if (title)
    blocks.push(
      titleAuto
        ? `[Excubia] Título de esta conversación: «${title}» (lo puso Excubia con el primer mensaje). Si ya sabes de qué trata y ese título no lo dice, termina tu respuesta con una línea aparte «TÍTULO: <de 2 a 6 palabras>».`
        : `[Excubia] Título de esta conversación: «${title}».`,
    );
  const known = Object.entries(profile ?? {}).filter(([, v]) => v);
  if (known.length) {
    const label: Record<string, string> = { pais: "País", ciudad: "Ciudad", moneda: "Moneda", idioma: "Idioma", notas: "Más" };
    blocks.push(`[Excubia] Sobre la persona (úsalo para no suponer: moneda, formatos, idioma, contexto): ${known.map(([k, v]) => `${label[k] ?? k}: ${v}`).join(" · ")}.`);
  }
  if (p) {
    const board = p.tasks.length ? p.tasks.map((t) => `- [${t.estado}] ${t.titulo}`).join("\n") : "(todavía sin tareas)";
    blocks.push(`[Excubia] Este trabajo es un proyecto con tablero. Objetivo, con las palabras de la persona: «${p.goal}».\nTablero actual:\n${board}\nMantén el tablero con líneas TAREA cuando cambie algo.`);
    if (p.plan)
      blocks.push(
        "[Excubia] MODO PLAN: el proyecto está empezando y la persona aún no aprobó el plan. Lee e investiga lo que haga falta, pero no cambies nada (Excubia bloquea editar, escribir y ejecutar lo que no sea mirar). Deja el plan como tareas del tablero y pregunta con líneas DECISIÓN, todas juntas, cada una con tu recomendada y su porqué, lo que haya que definir para empezar. Cuando no quede nada por definir, dilo: la persona pulsará «Aprobar plan» y entonces empiezas.",
      );
  }
  const region = general && !profile?.pais ? windowsRegion() : undefined;
  if (region)
    blocks.push(
      `[Excubia] Región de Windows de la persona${region.pais ? `: ${region.pais}` : ""}${region.formato ? ` (formato ${region.formato})` : ""}. Mientras no diga otra cosa, habla el español de allí (si no es España, sin «vosotros» ni expresiones de España) y usa su moneda y formatos.`,
    );
  if (general) {
    const f = personalFolders();
    blocks.push(`[Excubia] Carpetas de la persona (no hace falta buscarlas con comandos): Escritorio ${f.escritorio} · Documentos ${f.documentos} · Descargas ${f.descargas}.`);
  }
  if (general) blocks.push("[Excubia] Conversación sin carpeta: la persona quiere hablar, preguntar o pedirte algo suelto, no trabajar en un proyecto. Responde y conversa; puedes leer y buscar en el PC y en internet." + (work ? ` Si pide crear algo (una imagen, un video, una página, un script), hazlo tú: guarda todo en «${work}», con la ruta completa; ahí creas y cambias archivos sin pedir permiso, y para ejecutar programas (Blender, Python…) saldrá una sola tarjeta. Mejor un comando corto que nombre esa carpeta que un miniprograma. No le pidas que elija carpeta para eso. No borres nada para limpiar (borrar siempre pregunta): para repetir una prueba usa otro nombre u otra subcarpeta. Al terminar, comprueba que el resultado existe y se ve bien, y di su ruta completa: la persona lo abre desde ahí. Los archivos de otras carpetas puedes leerlos, no cambiarlos.` : "") + " Para las cosas del día a día tienes herramientas: leer y crear documentos Word, libros de Excel y PDF (documentos: word_leer, word_nuevo para uno desde cero, word_crear a partir de otro, excel_leer, excel_nuevo para uno desde cero, excel_crear a partir de otro, pdf_leer, pdf_crear, que dejan lo nuevo en Documentos\\Excubia), y en el correo, leer (en Gmail, Spam y Papelera solo con search_mail de gmail_excubia: «in:spam»), descargar adjuntos a Documentos\\Excubia\\Adjuntos y preparar borradores con archivos adjuntos (en Gmail, con gmail_excubia: el servidor oficial no adjunta archivos del PC). Cada correo leído trae (o se pide con check_message) una revisión de seguridad: si no es «limpio», díselo a la persona antes de seguir un enlace, abrir un adjunto o responder. Si algo tiene fecha (lo que pide un correo, una entrega, una reunión), propón un recordatorio y prográmalo con recordatorio_crear si te dice que sí. Crear, enviar o cambiar algo saca una tarjeta para que la persona lo apruebe: úsalas y no le pidas que abra una carpeta para eso. Solo para trabajar en un proyecto que ya existe en otra carpeta (cambiar su código o sus archivos), dile que pulse «Seguir en una carpeta», debajo del mensaje, y elija la carpeta: esta misma conversación sigue allí, sin empezar de cero.");
  if (general && folders.length) {
    const list = folders
      .map((f) => `- ${f.folder}${f.goal ? ` · proyecto: «${f.goal}»${f.total ? ` (${f.done ?? 0} de ${f.total} tareas hechas)` : ""}` : ""}${f.last ? ` · última conversación: «${f.last}»` : ""}`)
      .join("\n");
    blocks.push(`[Excubia] Carpetas en las que la persona ya trabajó con Excubia (la más reciente primero). Si pregunta por sus proyectos, empieza por aquí en vez de pedirle rutas; puedes mirarlas solo leyendo:\n${list}`);
  }
  if (decided.length) {
    const list = decided.map((d) => `- ${d.fecha} · «${d.pregunta}» → ${d.respuesta}`).join("\n");
    blocks.push(`[Excubia] Decisiones vigentes de la persona en esta carpeta (mandan sobre lo que digan los documentos; no las vuelvas a preguntar):\n${list}\nSi una deja viejo un documento, un plan o una regla de esta carpeta, no lo ignores: propón actualizarlo${p ? " con una línea TAREA" : ""}.`);
  }
  return blocks.length ? `${blocks.join("\n\n")}\n\n${text}` : text;
}

export type Inbound =
  | { type: "prompt"; text: string; folder: string; integrations?: Integration[]; sessionId?: string; model?: string; mode?: "importante" | "libre"; engine?: "claude" | "opencode" | "antigravity" | "chatgpt"; conversationId?: string; project?: ProjectContext; decisions?: DecidedContext[]; profile?: Record<string, string>; judge?: "auto" | "avisar" | "no"; /** Ronda de corrección tras el juez (1, 2…); sin ella, es un encargo de la persona. */ round?: number; general?: boolean; known?: KnownFolder[]; title?: string; titleAuto?: boolean; copy?: { root: string; branch: string }; recap?: string }
  /** `edit`: lo que la persona corrigió en la tarjeta de un correo (cuenta y campos). */
  | { type: "approval"; id: string; allow: boolean; always?: boolean; edit?: unknown }
  | { type: "stop"; conversationId?: string }
  /** Deshacer (o volver a poner) lo que cambió una petición. */
  | { type: "undo"; conversationId: string; carpeta: string; id: string }
  | { type: "list_grants" }
  | { type: "grant"; folder: string }
  | { type: "revoke_grant"; folder: string }
  | { type: "list_models"; engine: "opencode" | "antigravity" | "chatgpt" }
  | { type: "engine_refresh"; engine: "opencode" | "antigravity" | "chatgpt" }
  | { type: "add_never"; folder: string; pattern: string }
  | { type: "remove_never"; folder: string; pattern: string }
  | { type: "remove_rule"; folder?: string; rule: string }
  /** Respuesta a `integration_key`: el pase vigente, o null si ya no está conectada. */
  | { type: "integration_key"; id: string; headers: Record<string, string> | null };

export type Outbound =
  | { type: "ready" }
  /** Pide el pase vigente de una integración; lo contesta la app y no llega a ninguna pantalla. */
  | { type: "integration_key"; id: string }
  | { type: "integrations"; estados: Record<string, string> }
  | { type: "session"; sessionId: string }
  | { type: "text"; text: string }
  | { type: "tool"; name: string; summary: string }
  /** Fotos de lo que se compara. `archivo` está en la carpeta «imagenes» de los datos de Excubia. */
  | { type: "photos"; fotos: Photo[] }
  /** Un trabajo largo que deja archivos: la ventana los cuenta sola. */
  | ({ type: "progress" } & Progress)
  | { type: "approval_request"; id: string; tool: string; summary: string; reason: string; canAlways: boolean; context?: string; mail?: MailForm }
  | { type: "denied"; tool: string; summary: string; reason: string; /** Hace falta que la persona elija la carpeta de ese archivo. */ needsFolder?: boolean }
  | { type: "decision"; id: string; pregunta: string; opciones: string[]; recomendada?: string; porque?: string }
  | { type: "task"; titulo: string; estado: "pendiente" | "en curso" | "para revisar" | "hecho" | "quitar"; antes?: string }
  | { type: "models"; engine: string; current?: string; options: Array<{ value: string; name: string }> }
  | { type: "title"; title: string }
  /** Resumen de una o dos frases para decirlo en voz alta al terminar. */
  | { type: "aloud"; text: string }
  /** Qué archivos cambiaron en esta petición (llega después de `done`). */
  | ({ type: "changes" } & ChangesEvent)
  | ({ type: "undone" } & UndoResult)
  | { type: "new_conversation"; titulo: string; mensaje: string }
  | { type: "grants"; grants: Array<{ folder: string; grantedAt: string; rules: string[]; never: string[] }>; general: string[] }
  | { type: "problem"; que: string; porque: string; stall?: boolean }
  | { type: "reminder"; texto: string; mensaje: string; cuando: number; atrasado: boolean }
  /** Corte pasajero (sin cuota, saturado): Alfred espera hasta `hasta` (ms) y sigue solo; Parar lo cancela. */
  | { type: "waiting_quota"; porque: string; hasta: number; intento: number; detalle?: string }
  | { type: "done"; sessionId?: string; result?: string; costUsd?: number; turns?: number; contextPct?: number }
  /** El motor resumió la conversación por su cuenta para seguir con espacio. */
  | { type: "compacted" }
  | { type: "engine_error"; error: EngineError }
  | { type: "check"; command: string; ok: boolean; output: string; missing?: string }
  | { type: "verdict_pending"; juez: string }
  | { type: "verdict"; juez: string; veredicto: "bien" | "revisar" | "mal"; resumen: string; error?: boolean; areas?: Partial<Record<Area, Veredicto>>; hallazgos?: Hallazgo[]; sinComprobar?: string; ronda?: number; relevo?: string; bloqueos?: string[] };

/** Cuánto de la memoria de la conversación (ventana de contexto) está ocupado, en %. */
export function contextPct(used: number | undefined, size: number | undefined | null): number | undefined {
  if (!used || !size || used < 0 || size <= 0) return undefined;
  return Math.min(100, Math.round((used / size) * 100));
}

/** Ventana de contexto del modelo que contestó (el resultado trae también los modelos auxiliares). */
export function contextWindow(usage: Record<string, { contextWindow: number }> | undefined, model?: string): number | undefined {
  if (!usage) return undefined;
  const own = model ? Object.entries(usage).find(([k]) => k === model || k.startsWith(model) || model.startsWith(k)) : undefined;
  return own?.[1].contextWindow ?? (Math.max(0, ...Object.values(usage).map((u) => u.contextWindow ?? 0)) || undefined);
}

/** Cada evento de una conversación lleva su identificador: varias pueden trabajar a la vez. */
export function send(msg: Outbound & { conversationId?: string }): void {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

/** Qué hace una herramienta, en una línea legible: el comando, el archivo, lo que busca y dónde… `all`: todos los campos. */
export function summarize(input: Record<string, unknown>, max = 200, all = false): string {
  const s = (k: string) => (typeof input[k] === "string" && input[k] ? (input[k] as string) : undefined);
  const pattern = s("pattern");
  const search = pattern ? `«${pattern}»${s("path") ? ` en ${s("path")}` : ""}${s("glob") ? ` (${s("glob")})` : ""}` : undefined;
  const v = s("command") ?? search ?? s("file_path") ?? s("notebook_path") ?? s("path") ?? s("url") ?? s("query") ?? s("description") ?? s("skill") ?? "";
  if (v && !all) return v.slice(0, max);
  // Una herramienta de una cuenta (enviar un correo, crear un evento): qué va a hacer, campo a campo, para que la
  // tarjeta diga a quién va y qué dice.
  // Una hoja de excel_nuevo: su nombre y sus filas como tabla («Fecha | Concepto | Valor»).
  const sheet = (x: { nombre?: unknown; filas: unknown[] }) => `\n  ${x.nombre ? `${String(x.nombre)}: ` : ""}${x.filas.length} filas${x.filas.map((r) => `\n    ${Array.isArray(r) ? r.map((c) => String(c ?? "")).join(" | ") : String(r)}`).join("")}`;
  const item = (x: any) => (x && typeof x === "object" ? ("buscar" in x ? `\n  «${x.buscar}» → «${x.poner ?? ""}»` : "celda" in x ? `\n  ${x.hoja ? `${x.hoja}!` : ""}${x.celda} = «${x.valor}»` : Array.isArray(x.filas) ? sheet(x) : JSON.stringify(x)) : String(x));
  const fmt = (x: unknown) => (Array.isArray(x) ? x.map(item).join(x.some((y) => y && typeof y === "object") ? "" : ", ") : x && typeof x === "object" ? JSON.stringify(x) : String(x));
  const known = Object.keys(FIELD_LABEL).filter((k) => k in input);
  const rest = Object.keys(input).filter((k) => !(k in FIELD_LABEL));
  const text = [...known, ...rest]
    .filter((k) => input[k] !== undefined && input[k] !== null && input[k] !== "")
    .map((k) => `${FIELD_LABEL[k] ?? k}: ${fmt(input[k])}`)
    .join("\n");
  // Quien aprueba tiene que saber que no lo está viendo todo.
  return all && text.length > max ? `ATENCIÓN: es tan largo que faltan ${text.length - max} caracteres por mostrar.\n${text.slice(0, max)}` : text.slice(0, max);
}

const FIELD_LABEL: Record<string, string> = { archivos: "Archivos", carpeta_repo: "Carpeta del repositorio", project_id: "Proyecto", organization_id: "Organización", name: "Nombre", region: "Región", method: "Acción", description: "Descripción", query: "Consulta", code: "Programa", branch: "Rama", path: "Ruta", message: "Mensaje", labels: "Etiquetas", issue_number: "Número del issue", owner: "Dueño", repo: "Repositorio", fileId: "Archivo", to: "Para", cc: "CC", bcc: "CCO", subject: "Asunto", summary: "Título", title: "Título", start: "Empieza", end: "Termina", attendees: "Invitados", body: "Texto", text: "Texto", content: "Texto", contenido: "Contenido", attachments: "Adjuntos", cuando: "Enviar el", reply_to: "En respuesta al correo", hojas: "Hojas", plantilla: "A partir de", origen: "De", destino: "Archivo nuevo", cambios: "Cambios", celdas: "Celdas", reemplazar: "Sobrescribir si existe", textContent: "Texto", base64Content: "Contenido", contentMimeType: "Tipo", parentId: "Carpeta", emailAddress: "Con", permissionId: "Con", chatSpaceId: "Con el espacio de Chat", role: "Permiso", expirationTime: "Caduca", emailMessage: "Mensaje", replyContent: "Respuesta", disableConversionToGoogleType: "Sin convertir a formato de Google" };
