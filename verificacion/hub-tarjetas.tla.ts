// TLA-ts sobre las tarjetas de permiso del hub (core/crates/server/src/hub.rs) cuando el PC y el móvil responden
// la misma tarjeta a la vez y el turno acaba en medio. Copia los pasos de Rust:
//   Hub::answer: quita la tarjeta de `pending` (con el candado) · luego avisa a Alfred y publica la respuesta
//   done:        con el candado: las tarjetas sin responder caducan · luego publica las caducadas
// Si cambias esas funciones del hub, cambia también este modelo.

type Card = 1 | 2;
type Device = "pc" | "movil";

let turno = false;
let pending: Card[] = [];
let pedidas: Card[] = [];
/** Respuestas que ya quitaron la tarjeta y aún no salieron. */
let respondiendo: Card[] = [];
/** Caducadas que el `done` aún no publicó. */
let caducando: Card[] = [];
/** `approval_answered` publicados (PC, móvil o «caducada»). */
let publicadas: Card[] = [];
/** `approval` que recibió Alfred. */
let aprobaciones: Card[] = [];
/** Respuestas que el hub rechazó (NotPending): la tarjeta ya no estaba. */
let rechazos = 0;

export const empiezaTurno = () => {
  if (turno || pedidas.length === 2) return;
  turno = true;
};

/** Alfred pide permiso en su turno. */
export const pidePermiso = (c: Card) => {
  if (!turno || pedidas.includes(c)) return;
  pedidas = [...pedidas, c];
  pending = [...pending, c];
};

/** El PC o el móvil responden (Hub::answer, primera mitad, con el candado). */
export const responde = (_d: Device, c: Card) => {
  if (!pedidas.includes(c) || rechazos > 2) return;
  if (!pending.includes(c)) {
    rechazos += 1;
    return;
  }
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

/** El turno acaba (`done`, con el candado): las que nadie respondió caducan. */
export const termina = () => {
  if (!turno) return;
  turno = false;
  caducando = [...caducando, ...pending];
  pending = [];
};

/** El `done` publica las caducadas. */
export const caducadaSale = (c: Card) => {
  if (!caducando.includes(c)) return;
  caducando = caducando.filter((p) => p !== c);
  publicadas = [...publicadas, c];
};

/** Cada tarjeta tiene una sola respuesta (la del PC, la del móvil o «caducada»), aunque respondan a la vez. */
export const unaRespuestaPorTarjeta = () => publicadas.length === new Set(publicadas).size;
/** Alfred recibe a lo sumo una respuesta por tarjeta, y nunca la de una caducada. */
export const alfredUnaVez = () =>
  aprobaciones.length === new Set(aprobaciones).size && aprobaciones.every((c) => !caducando.includes(c));
/** Cuando todo está quieto, cada tarjeta pedida tiene su respuesta. */
export const ningunaColgada = () =>
  turno || respondiendo.length > 0 || caducando.length > 0 || pedidas.every((c) => publicadas.includes(c));
