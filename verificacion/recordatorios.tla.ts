// TLA-ts sobre el disparo REAL de los recordatorios (agent/src/due.ts) frente a cualquier mezcla de crear,
// borrar, revisar y paso del tiempo.
import { splitDue } from "../agent/src/due.ts";

type Id = 1 | 2;
type Rec = { id: Id; cuando: number };

let reloj = 0;
let pendientes: Rec[] = [];
let avisados: Array<{ id: Id; cuando: number; a: number }> = [];
let creados = 0;
let borrados = 0;
/** Los ids ya usados: cada recordatorio nuevo lleva uno nuevo (randomUUID), nunca se repite. */
let usados: Id[] = [];

/** Alfred programa un recordatorio (cada uno con su id, como randomUUID) para ahora o más tarde. */
export const crear = (id: Id, cuando: 1 | 2 | 3) => {
  if (cuando < reloj || usados.includes(id)) return;
  usados = [...usados, id];
  pendientes = [...pendientes, { id, cuando }];
  creados += 1;
};

export const borrar = (id: Id) => {
  if (!pendientes.some((r) => r.id === id)) return;
  pendientes = pendientes.filter((r) => r.id !== id);
  borrados += 1;
};

export const pasaElTiempo = () => {
  if (reloj >= 3) return;
  reloj += 1;
};

/** La revisión de cada 20 s (y al arrancar), con la función real. */
/** @fair */
export const revisar = () => {
  const { due, rest } = splitDue(pendientes, reloj);
  if (due.length === 0) return;
  pendientes = rest;
  avisados = [...avisados, ...due.map((r) => ({ id: r.id, cuando: r.cuando, a: reloj }))];
};

/** Nunca suena antes de su hora. */
export const nuncaAntes = () => avisados.every((r) => r.a >= r.cuando);
/** Cada uno suena una sola vez. */
export const unaSolaVez = () => avisados.length === new Set(avisados.map((r) => r.id)).size;
/** Ninguno se pierde: todo lo creado está pendiente, avisado o borrado por la persona. */
export const ningunoSePierde = () => creados === pendientes.length + avisados.length + borrados;

const sinVencidos = () => pendientes.every((r) => r.cuando > reloj);
/** Si uno ya tocó, tarde o temprano suena (con la revisión periódica). */
/** @leadsTo sinVencidos */
export const hayVencido = () => pendientes.some((r) => r.cuando <= reloj);
