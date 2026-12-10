/**
 * Fechas en hora argentina (UTC-3 todo el año, sin horario de verano).
 * Las fechas viajan como "YYYY-MM-DD" y las horas como "HH:MM", siempre en hora local del negocio.
 */
const OFFSET_MIN = -180

export const DAY_MS = 86_400_000

/** "2026-12-11" + "18:30" → instante UTC. */
export function toInstant(date: string, time: string): Date {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number]
  const [hh, mm] = time.split(':').map(Number) as [number, number]
  return new Date(Date.UTC(y, m - 1, d, hh, mm) - OFFSET_MIN * 60_000)
}

/** Instante → { date, time, weekday } en hora argentina. weekday: 0 = domingo. */
export function toLocal(at: Date) {
  const l = new Date(at.getTime() + OFFSET_MIN * 60_000)
  const date = l.toISOString().slice(0, 10)
  const time = l.toISOString().slice(11, 16)
  return { date, time, weekday: l.getUTCDay() }
}

export const today = (now = new Date()) => toLocal(now).date

export function addDays(date: string, n: number) {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
}

export function weekdayOf(date: string) {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay()
}

export const toMinutes = (t: string) => {
  const [h, m] = t.split(':').map(Number) as [number, number]
  return h * 60 + m
}
export const fromMinutes = (n: number) => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`

const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']

/** "viernes 11 de diciembre" */
export function longDate(date: string) {
  const [, m, d] = date.split('-').map(Number) as [number, number, number]
  return `${DIAS[weekdayOf(date)]} ${d} de ${MESES[m - 1]}`
}

/** "18:30" → "18:30", "09:00" → "9:00" */
export const shortTime = (t: string) => t.replace(/^0/, '')
