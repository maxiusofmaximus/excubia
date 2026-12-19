// TLA-ts sobre el hub (core/crates/server/src/hub.rs): la cola de mensajes, las respuestas a decisiones y las
// tarjetas de permiso cuando el PC y el móvil actúan a la vez. El hub es Rust, así que esto copia sus pasos uno
// a uno; cada `paso` es un trozo que corre sin que otro hilo se meta (entre dos, cualquier otra cosa puede pasar):
//   prompt_shown: 0 marca «trabajando» (o Busy) · 1 lee cola y respuestas · 2 publica `user` y manda a Alfred
//   send:         Busy → 3 publica `queued` · 4 send_when_complete (si hay algo y Alfred está libre, lo manda)
//   decide:       publica `decision_answered` · luego send_when_complete
//   answer:       quita la tarjeta de `pending` (con el candado) · luego avisa a Alfred y publica la respuesta
//   done:         con el candado: libre y tarjetas caducadas · luego send_when_complete
// Si cambias esas funciones del hub, cambia también este modelo.
//
// Encontró dos fallos (arreglados): un mensaje que entraba en cola mientras arrancaba el turno se perdía, y con
// la cola leída antes de marcar el turno un mensaje podía llegarle dos veces a Alfred.

type Ev = { k: "user"; lleva: number; llevaR: number } | { k: "queued"; t: number } | { k: "respuesta"; t: number };
type Op = { tipo: "enviar" | "vaciar"; t: number; paso: number; foto: number[]; fotoR: number[] };
type Card = 1 | 2;

let historia: Ev[] = [];
let trabajando = false;
/** Alfred ya recibió el mensaje del turno abierto (solo entonces puede pedir permiso o terminar). */
let turnoEnviado = false;
let ops: Op[] = [];
let escritos: number[] = [];
let decididas: number[] = [];
/** Lo que le llegó a Alfred (mensajes y respuestas), en orden. */
let alfred: number[] = [];
let pending: Card[] = [];
let pedidas: Card[] = [];
let respondiendo: Card[] = [];
/** `approval_answered` publicados (incluye las caducadas). */
let publicadas: Card[] = [];
/** `approval` que recibió Alfred. */
let aprobaciones: Card[] = [];

/** queued_messages: lo que espera en cola (`user` quita solo los que llevó, `carried`). */
const cola = (h: Ev[]): number[] =>
  h.reduce((out: number[], e: Ev) => (e.k === "user" ? out.slice(e.lleva) : e.k === "queued" ? [...out, e.t] : out), [] as number[]);
/** unsent_answers: respuestas aún sin mandar (`user` quita las que llevó, `answersCarried`). */
const respuestas = (h: Ev[]): number[] =>
  h.reduce((out: number[], e: Ev) => (e.k === "user" ? out.slice(e.llevaR) : e.k === "respuesta" ? [...out, e.t] : out), [] as number[]);

const quita = (i: number) => {
  ops = ops.filter((_, j) => j !== i);
};
const cambia = (i: number, op: Op) => {
  ops = ops.map((o, j) => (j === i ? op : o));
};
const siCompleto = () => ({ tipo: "vaciar" as const, t: 0, paso: 4, foto: [] as number[], fotoR: [] as number[] });

/** La persona escribe (desde el PC o el móvil): Hub::send. */
export const escribe = (t: 1 | 2 | 3) => {
  if (escritos.includes(t)) return;
  escritos = [...escritos, t];
  ops = [...ops, { tipo: "enviar", t, paso: 0, foto: [], fotoR: [] }];
};

/** La persona contesta una decisión de Alfred: Hub::decide. */
export const decide = (d: 11 | 12) => {
  if (decididas.includes(d)) return;
  decididas = [...decididas, d];
  historia = [...historia, { k: "respuesta", t: d }];
  ops = [...ops, siCompleto()];
};

/** Un hilo del hub da su siguiente paso. */
export const avanza = (i: 0 | 1 | 2) => {
  if (i >= ops.length) return;
  const op = ops[i];
  if (op.paso === 0) {
    if (!trabajando) {
      trabajando = true;
      cambia(i, { ...op, paso: 1 });
    } else if (op.tipo === "enviar") {
      cambia(i, { ...op, paso: 3 });
    } else {
      quita(i);
    }
  } else if (op.paso === 1) {
    cambia(i, { ...op, paso: 2, foto: cola(historia), fotoR: respuestas(historia) });
  } else if (op.paso === 2) {
    historia = [...historia, { k: "user", lleva: op.foto.length, llevaR: op.fotoR.length }];
    alfred = [...alfred, ...op.fotoR, ...op.foto, ...(op.t > 0 ? [op.t] : [])];
    turnoEnviado = true;
    quita(i);
  } else if (op.paso === 3) {
    historia = [...historia, { k: "queued", t: op.t }];
    cambia(i, { ...op, paso: 4 });
  } else if ((cola(historia).length > 0 || respuestas(historia).length > 0) && !trabajando) {
    cambia(i, { ...op, tipo: "vaciar", t: 0, paso: 0 });
  } else {
    quita(i);
  }
};

/** Alfred pide permiso en su turno. */
export const pidePermiso = (c: Card) => {
  if (!turnoEnviado || pedidas.includes(c)) return;
  pedidas = [...pedidas, c];
  pending = [...pending, c];
};

/** PC o móvil responden la tarjeta: Hub::answer, primera mitad (con el candado). El segundo que responde no la
 * encuentra (NotPending). */
export const responde = (c: Card) => {
  if (!pending.includes(c)) return;
  pending = pending.filter((p) => p !== c);
  respondiendo = [...respondiendo, c];
};

/** Hub::answer, segunda mitad: a Alfred y al historial. */
export const respuestaSale = (c: Card) => {
  if (!respondiendo.includes(c)) return;
  respondiendo = respondiendo.filter((p) => p !== c);
  aprobaciones = [...aprobaciones, c];
  publicadas = [...publicadas, c];
};

/** El turno acaba (`done`): libre, las tarjetas sin responder caducan y luego send_when_complete. */
export const termina = () => {
  if (!trabajando || !turnoEnviado) return;
  trabajando = false;
  turnoEnviado = false;
  publicadas = [...publicadas, ...pending];
  pending = [];
  ops = [...ops, siCompleto()];
};

/** @constraint */
export const corta = () => ops.length <= 3;

/** Cuando todo está quieto y Alfred libre, todo lo escrito y decidido le llegó. */
export const nadaSePierde = () =>
  trabajando || ops.length > 0 || (escritos.every((t) => alfred.includes(t)) && decididas.every((d) => alfred.includes(d)));
/** A Alfred no le llega dos veces el mismo mensaje ni la misma respuesta. */
export const nadaDosVeces = () => alfred.length === new Set(alfred).size;
/** Cada tarjeta tiene una sola respuesta (la del PC, la del móvil o «caducada»), aunque respondan a la vez. */
export const unaRespuestaPorTarjeta = () => publicadas.length === new Set(publicadas).size;
/** Alfred recibe a lo sumo una respuesta por tarjeta. */
export const alfredUnaVez = () => aprobaciones.length === new Set(aprobaciones).size;
