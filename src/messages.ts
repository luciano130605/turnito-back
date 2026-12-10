/** Textos de WhatsApp. Cortos, en castellano rioplatense y con lo justo para no tener que preguntar. */
import { prettyPhone } from './phone.js'
import type { Appointment, Business } from './store.js'
import { addDays, longDate, shortTime, toLocal } from './time.js'

export const money = (n: number) => '$' + n.toLocaleString('es-AR')
const first = (name: string) => name.trim().split(/\s+/)[0] ?? name

export function whenText(a: Appointment, now = new Date()) {
  const { date, time } = toLocal(a.start)
  const t = toLocal(now).date
  const day = date === t ? 'hoy' : date === addDays(t, 1) ? `mañana ${longDate(date).split(' ').slice(0, 2).join(' ')}` : `el ${longDate(date)}`
  return `${day} a las ${shortTime(time)}`
}

const where = (b: Business) => (b.address ? `\n📍 ${b.address}${b.addressNote ? ` (${b.addressNote})` : ''}` : '')

export function confirmationText(b: Business, a: Appointment, manageUrl: string, now = new Date()) {
  return [
    `¡Hola ${first(a.client.name)}! Tu turno en *${b.name}* quedó reservado ✅`,
    '',
    `📅 ${whenText(a, now)}`,
    `${b.emoji || '•'} ${a.serviceName} · ${money(a.price)}${where(b)}`,
    '',
    `Te escribimos el día anterior para recordártelo. Para cambiarlo o cancelarlo: ${manageUrl}`,
  ].join('\n')
}

export function reminderText(b: Business, a: Appointment, manageUrl: string, now = new Date()) {
  return [
    `¡Hola ${first(a.client.name)}! Te recordamos tu turno de *${a.serviceName}* en ${b.name} ${whenText(a, now)}.${where(b)}`,
    '',
    '¿Venís? Respondé *1* para confirmar o *2* para cancelar.',
    `También podés cambiarlo acá: ${manageUrl}`,
  ].join('\n')
}

export function newBookingText(a: Appointment, now = new Date()) {
  return [
    '📅 *Nuevo turno en Turnito*',
    `${a.client.name} · ${a.serviceName}`,
    `${whenText(a, now).replace(/^el /, '')} · ${money(a.price)}`,
    `WhatsApp: ${prettyPhone(a.client.phone)}${a.note ? `\nNota: ${a.note}` : ''}`,
  ].join('\n')
}

export const confirmedReply = () => '¡Genial! Te esperamos 🙌'
export const cancelledReply = (bookUrl: string) => `Listo, cancelamos tu turno. Si querés sacar otro, entrá acá: ${bookUrl}`
export const unknownReply = () => 'Respondé *1* para confirmar tu turno o *2* para cancelarlo 🙂'

/** Link de WhatsApp para mandar el mensaje a mano, cuando el negocio no conectó su número. */
export const waLink = (phone: string, text: string) => `https://wa.me/${phone}?text=${encodeURIComponent(text)}`

/** Qué quiso decir el cliente al responder el recordatorio. */
export function parseReply(text: string): 'confirm' | 'cancel' | null {
  const t = text
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
  if (/^(1|si|sii+|confirmo|voy|ahi estare|dale|ok|okey|perfecto)\b/.test(t) || t === '👍' || t === '✅') return 'confirm'
  if (/^(2|no|cancelo|cancelar|no voy|no puedo)\b/.test(t) || t === '❌') return 'cancel'
  return null
}
