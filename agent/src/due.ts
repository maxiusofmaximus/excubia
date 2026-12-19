// La parte pura del disparo de recordatorios, sin disco: la usa reminders.ts y la verifica TLA-ts (verificacion/).
/** Los que tocan a esta hora y los que quedan. */
export function splitDue<T extends { cuando: number }>(list: T[], now: number): { due: T[]; rest: T[] } {
  return { due: list.filter((r) => r.cuando <= now), rest: list.filter((r) => r.cuando > now) };
}
