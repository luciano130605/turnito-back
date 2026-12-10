import type { ServiceT } from './schemas.js'
import type { Appointment, Business } from './store.js'
import { addDays, fromMinutes, toInstant, toMinutes, weekdayOf } from './time.js'

/** No se puede reservar con menos de esta anticipación. */
export const MIN_LEAD_MS = 30 * 60_000
/** Hasta cuántos días adelante se puede reservar. */
export const MAX_DAYS = 45

export interface Slot {
  time: string
  free: boolean
}

const ACTIVE = new Set(['booked', 'confirmed'])

/** Todos los horarios del día para ese servicio, marcando cuáles están libres. */
export function slotsFor(b: Business, s: ServiceT, date: string, appts: Appointment[], now: Date): Slot[] {
  const h = b.hours[weekdayOf(date)]
  if (!h?.open) return []
  const busy = appts.filter((a) => ACTIVE.has(a.status))
  const out: Slot[] = []
  for (let m = toMinutes(h.from); m + s.minutes <= toMinutes(h.to); m += b.slotStep) {
    const time = fromMinutes(m)
    const start = toInstant(date, time)
    const end = new Date(+start + s.minutes * 60_000)
    const past = +start < +now + MIN_LEAD_MS
    const taken = busy.some((a) => a.start < end && a.end > start)
    out.push({ time, free: !past && !taken })
  }
  return out
}

export function isBookable(b: Business, s: ServiceT, date: string, time: string, appts: Appointment[], now: Date) {
  return slotsFor(b, s, date, appts, now).some((x) => x.time === time && x.free)
}

/** Días desde `from`, con cuántos lugares libres tiene cada uno. */
export function daysFor(b: Business, s: ServiceT, from: string, count: number, appts: Appointment[], now: Date) {
  return Array.from({ length: count }, (_, i) => {
    const date = addDays(from, i)
    const h = b.hours[weekdayOf(date)]
    const free = slotsFor(b, s, date, appts, now).filter((x) => x.free).length
    return { date, open: !!h?.open, free }
  })
}
