// El pase de Google o Microsoft dura una hora y una tarjeta puede esperar más. Por eso los motores no lo reciben:
// llevan un pase propio de este proceso, y el servidor local pone el vigente (que pide a Excubia) en cada llamada.
import { randomBytes } from "node:crypto";
import type { Integration } from "./protocol.ts";

type Headers = Record<string, string>;
type Entry = { url: string; headers: Headers; at: number };

const PASS = randomBytes(32).toString("hex");
const PASS_HEADERS: Headers = { Authorization: `Bearer ${PASS}` };
const FRESH_MS = 60_000;
const entries = new Map<string, Entry>();
const waiting = new Map<string, { promise: Promise<Headers | undefined>; resolve: (h: Headers | null) => void }>();
let asker: ((id: string) => void) | undefined;

/** Cómo se pide a Excubia el pase vigente de una integración (la respuesta llega por `keyArrived`). */
export function onKeyNeeded(f: ((id: string) => void) | undefined): void {
  asker = f;
}

/** Guarda la dirección y el pase de una integración que caduca; el motor recibe la misma integración con el pase propio. */
export function guard(i: Integration, now = Date.now()): Integration {
  if (!i.renueva) return i;
  entries.set(i.id, { url: i.url, headers: i.headers, at: now });
  return { ...i, headers: PASS_HEADERS };
}

export const isPass = (authorization: string | undefined): boolean => authorization === PASS_HEADERS.Authorization;

export const guardedUrl = (id: string): string | undefined => entries.get(id)?.url;

/** Respuesta de Excubia: las cabeceras vigentes, o nada si la integración ya no está activa o no hay conexión. */
export function keyArrived(id: string, headers: Headers | null | undefined, now = Date.now()): void {
  const e = entries.get(id);
  if (e && headers) entries.set(id, { ...e, headers, at: now });
  waiting.get(id)?.resolve(headers ?? null);
}

/** Las cabeceras vigentes de una integración. Nada: hay que volver a conectarla (o no hay internet). */
export async function freshHeaders(id: string, timeoutMs = 20_000): Promise<Headers | undefined> {
  const e = entries.get(id);
  if (!e) return undefined;
  if (!asker || Date.now() - e.at < FRESH_MS) return e.headers;
  let w = waiting.get(id);
  if (!w) {
    let resolve!: (h: Headers | null) => void;
    const answer = new Promise<Headers | null>((r) => { resolve = r; });
    let timer: NodeJS.Timeout | undefined;
    // Si Excubia no contesta a tiempo, se prueba con el que había.
    const late = new Promise<Headers>((r) => { timer = setTimeout(() => r(e.headers), timeoutMs); });
    const promise = Promise.race([answer, late]).then((h) => h ?? undefined).finally(() => { clearTimeout(timer); waiting.delete(id); });
    w = { promise, resolve };
    waiting.set(id, w);
    asker(id);
  }
  return w.promise;
}

/** Igual, pero también recién abierta Excubia, cuando ningún turno ha traído aún esa cuenta (un correo programado). */
export async function wakeHeaders(id: string): Promise<Headers | undefined> {
  if (!entries.has(id)) entries.set(id, { url: "", headers: {}, at: 0 });
  const h = await freshHeaders(id);
  return h?.Authorization ? h : undefined;
}

/** La cabecera Authorization de verdad para lo que Excubia consulta por su cuenta (destinatarios, nombres de archivo). */
export async function authorization(id: string, list: Integration[] = []): Promise<string | undefined> {
  const h = list.find((i) => i.id === id)?.headers?.Authorization;
  return isPass(h) ? (await freshHeaders(id))?.Authorization : h;
}
