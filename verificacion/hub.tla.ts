// TLA-ts sobre el hub (core/crates/server/src/hub.rs): la cola de mensajes y las tarjetas de permiso cuando el
// PC y el móvil actúan a la vez. El hub es Rust, así que esto copia sus pasos uno a uno; cada `paso` es un
// trozo que corre sin que otro hilo se meta (entre dos pasos, cualquier otra cosa puede pasar):
//   prompt_shown: 0 lee la cola del historial · 1 marca «trabajando» (o Busy) · 2 publica `user` y manda a Alfred
//   send:         Busy → 3 publica `queued` · 4 send_when_complete (si hay cola y Alfred está libre, vacía)
//   answer:       quita la tarjeta de `pending` (con el candado) · luego avisa a Alfred y publica la respuesta
//   done:         con el candado: libre y tarjetas caducadas · luego send_when_complete
// Si cambias esas funciones del hub, cambia también este modelo.

type Ev = { k: "user"; t: number; lleva: number[] } | { k: "queued"; t: number };
type Op = { tipo: "enviar" | "vaciar"; t: number; paso: number; foto: number[] };
type Card = 1 | 2;

let historia: Ev[] = [];
let trabajando = false;
/** Alfred ya recibió el mensaje del turno abierto (solo entonces puede pedir permiso o terminar). */
let turnoEnviado = false;
let ops: Op[] = [];
let escritos: number[] = [];
/** Lo que le llegó a Alfred, en orden. */
let alfred: number[] = [];
let pending: Card[] = [];
let pedidas: Card[] = [];
let respondiendo: Card[] = [];
/** `approval_answered` publicados (incluye las caducadas). */
let publicadas: Card[] = [];
/** `approval` que recibió Alfred. */
let aprobaciones: Card[] = [];

/** queued_messages: lo que espera en cola según el historial (`user` quita solo los que llevó, `carried`). */
const cola = (h: Ev[]): number[] => h.reduce((out: number[], e: Ev) => (e.k === "user" ? out.slice(e.lleva.length) : [...out, e.t]), [] as number[]);

/** La persona escribe (desde el PC o el móvil): Hub::send. */
export const escribe = (t: 1 | 2 | 3) => {
  if (escritos.includes(t)) return;
  escritos = [...escritos, t];
  ops = [...ops, { tipo: "enviar", t, paso: 0, foto: [] }];
};

const quita = (i: number) => {
  ops = ops.filter((_, j) => j !== i);
};
const cambia = (i: number, op: Op) => {
  ops = ops.map((o, j) => (j === i ? op : o));
};

/** Un hilo del hub da su siguiente paso. */
export const avanza = (i: 0 | 1 | 2) => {
  if (i >= ops.length) return;
  const op = ops[i];
  if (op.paso === 0) {
    cambia(i, { ...op, paso: 1, foto: cola(historia) });
  } else if (op.paso === 1) {
    if (!trabajando) {
      trabajando = true;
      cambia(i, { ...op, paso: 2 });
    } else if (op.tipo === "enviar") {
      cambia(i, { ...op, paso: 3 });
    } else {
      quita(i);
    }
  } else if (op.paso === 2) {
    historia = [...historia, { k: "user", t: op.t, lleva: op.foto }];
    alfred = [...alfred, ...op.foto, ...(op.t > 0 ? [op.t] : [])];
    turnoEnviado = true;
    quita(i);
  } else if (op.paso === 3) {
    historia = [...historia, { k: "queued", t: op.t }];
    cambia(i, { ...op, paso: 4 });
  } else if (cola(historia).length > 0 && !trabajando) {
    cambia(i, { tipo: "vaciar", t: 0, paso: 0, foto: [] });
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

/** PC o móvil responden la tarjeta: Hub::answer, primera mitad (con el candado). */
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
  ops = [...ops, { tipo: "vaciar", t: 0, paso: 4, foto: [] }];
};

/** @constraint */
export const corta = () => ops.length <= 3;

/** Cuando todo está quieto y Alfred libre, todo lo escrito le llegó. */
export const nadaSePierde = () => trabajando || ops.length > 0 || escritos.every((t) => alfred.includes(t));
/** A Alfred no le llega dos veces el mismo mensaje. */
export const nadaDosVeces = () => alfred.length === new Set(alfred).size;
/** Cada tarjeta tiene una sola respuesta (la del PC, la del móvil o «caducada»), aunque respondan a la vez. */
export const unaRespuestaPorTarjeta = () => publicadas.length === new Set(publicadas).size;
/** Alfred recibe a lo sumo una respuesta por tarjeta. */
export const alfredUnaVez = () => aprobaciones.length === new Set(aprobaciones).size;
