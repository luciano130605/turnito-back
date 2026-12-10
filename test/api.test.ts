import { beforeEach, describe, expect, it } from 'vitest'
import { normalizePhone, prettyPhone } from '../src/phone.js'
import { parseReply } from '../src/messages.js'
import { runReminders } from '../src/reminders.js'
import { buildServer } from '../src/server.js'
import { MemoryStore } from '../src/store.js'
import { FakeWhatsApp } from '../src/wa.js'

// Jueves 10/12/2026, 08:40 en Argentina.
let clock = new Date('2026-12-10T11:40:00Z')
const URL = 'https://turnos.test'

const services = [
  { id: 'corte', name: 'Corte', minutes: 30, price: 12000, note: '', active: true },
  { id: 'barba', name: 'Corte + barba', minutes: 45, price: 16000, note: 'el más pedido', active: true },
  { id: 'off', name: 'Viejo', minutes: 30, price: 1, note: '', active: false },
]
const hours = [0, 1, 2, 3, 4, 5, 6].map((d) => ({ open: d !== 0, from: d === 6 ? '10:00' : '09:00', to: d === 6 ? '14:00' : '19:00' }))

let store: MemoryStore
let wa: FakeWhatsApp
let app: Awaited<ReturnType<typeof buildServer>>
let token: string
let bizId: string

async function setup() {
  clock = new Date('2026-12-10T11:40:00Z')
  store = new MemoryStore()
  wa = new FakeWhatsApp()
  app = await buildServer(store, wa, { jwtSecret: 'x'.repeat(40), origins: [URL], appUrl: URL, now: () => clock })
  const r = await app.inject({ method: 'POST', url: '/auth/register', payload: { email: 'tito@mail.com', password: 'clave-segura' } })
  token = r.json().token
  bizId = r.json().business.id
  const put = await app.inject({
    method: 'PUT',
    url: '/me/business',
    headers: { authorization: `Bearer ${token}` },
    payload: { name: 'Barbería Don Tito', slug: 'dontito', rubro: 'Barbería · Villa Crespo', address: 'Thames 1410', services, hours, slotStep: 15, waPhone: '11 4444-5555', published: true },
  })
  expect(put.statusCode).toBe(200)
}
const auth = () => ({ authorization: `Bearer ${token}` })
const book = (payload: object) => app.inject({ method: 'POST', url: '/p/dontito/bookings', payload })
const nico = { name: 'Nico Ferrari', phone: '11 5832-4417' }

describe('teléfonos', () => {
  it('normaliza los formatos argentinos', () => {
    for (const p of ['+54 9 11 5832-4417', '011 15 5832-4417', '11 5832 4417', '5491158324417', '1158324417'])
      expect(normalizePhone(p)).toBe('5491158324417')
    expect(normalizePhone('0351 15 555-1234')).toBe('5493515551234')
    expect(prettyPhone('5491158324417')).toBe('+54 9 11 5832-4417')
  })
  it('entiende las respuestas al recordatorio', () => {
    expect(parseReply('1')).toBe('confirm')
    expect(parseReply('Sí, ahí estaré')).toBe('confirm')
    expect(parseReply('2')).toBe('cancel')
    expect(parseReply('no puedo')).toBe('cancel')
    expect(parseReply('hola cómo andás')).toBeNull()
  })
})

describe('Turnito API', () => {
  beforeEach(setup)

  it('no deja usar un link ocupado ni reservado', async () => {
    const r = await app.inject({ method: 'POST', url: '/auth/register', payload: { email: 'otro@mail.com', password: 'clave-segura' } })
    const put = await app.inject({ method: 'PUT', url: '/me/business', headers: { authorization: `Bearer ${r.json().token}` }, payload: { slug: 'dontito' } })
    expect(put.statusCode).toBe(409)
    expect((await app.inject({ url: '/slug/dontito' })).json().available).toBe(false)
    expect((await app.inject({ url: '/slug/dontito', headers: auth() })).json().available).toBe(true)
    expect((await app.inject({ url: '/slug/panel' })).json().available).toBe(false)
    expect((await app.inject({ url: '/slug/nuevo-local' })).json().available).toBe(true)
  })

  it('muestra la página pública solo con servicios activos y el próximo lugar', async () => {
    const r = await app.inject({ url: '/p/dontito' })
    expect(r.statusCode).toBe(200)
    expect(r.json().business.services.map((s: { id: string }) => s.id)).toEqual(['corte', 'barba'])
    expect(r.json().business).not.toHaveProperty('email')
    expect(r.json().next).toEqual({ date: '2026-12-10', time: '09:15' }) // 08:40 + 30 min de margen → 09:15
    expect((await app.inject({ url: '/p/nadie' })).statusCode).toBe(404)
  })

  it('arma días y horarios, y no deja reservar dos veces el mismo horario', async () => {
    const days = (await app.inject({ url: '/p/dontito/days?serviceId=barba&count=7' })).json().days
    expect(days.find((d: { date: string }) => d.date === '2026-12-13').open).toBe(false) // domingo
    const slots = (await app.inject({ url: '/p/dontito/slots?serviceId=barba&date=2026-12-11' })).json().slots
    expect(slots[0]).toEqual({ time: '09:00', free: true })
    expect(slots.at(-1).time).toBe('18:15') // 18:15 + 45 min = 19:00

    const ok = await book({ serviceId: 'barba', date: '2026-12-11', time: '18:00', client: nico, note: 'Barba corta' })
    expect(ok.statusCode).toBe(201)
    expect(ok.json().appointment).toMatchObject({ serviceName: 'Corte + barba', date: '2026-12-11', time: '18:00', end: '18:45', price: 16000 })
    expect(ok.json().appointment.client.phone).toBe('5491158324417')

    const clash = await book({ serviceId: 'corte', date: '2026-12-11', time: '18:30', client: { name: 'Otro', phone: '1122223333' } })
    expect(clash.statusCode).toBe(409)
    const after = (await app.inject({ url: '/p/dontito/slots?serviceId=corte&date=2026-12-11' })).json().slots
    expect(after.filter((s: { free: boolean }) => !s.free).map((s: { time: string }) => s.time)).toEqual(['17:45', '18:00', '18:15', '18:30'])

    expect((await book({ serviceId: 'corte', date: '2026-12-10', time: '08:00', client: nico })).statusCode).toBe(409) // ya pasó
    expect((await book({ serviceId: 'off', date: '2026-12-11', time: '10:00', client: nico })).statusCode).toBe(400)
    expect((await book({ serviceId: 'corte', date: '2026-12-11', time: '10:00', client: { name: 'X', phone: '123' } })).statusCode).toBe(400)
  })

  it('con WhatsApp vinculado avisa al cliente y al profesional', async () => {
    await wa.connect(bizId)
    const r = await book({ serviceId: 'barba', date: '2026-12-11', time: '18:00', client: nico })
    expect(r.json().whatsappSent).toBe(true)
    expect(wa.sent.map((m) => m.phone)).toEqual(['5491158324417', '5491144445555'])
    expect(wa.sent[0]!.text).toContain('mañana viernes 11 a las 18:00')
    expect(wa.sent[0]!.text).toContain(`${URL}/mi-turno?t=`)
    expect(wa.sent[1]!.text).toContain('Nuevo turno')
  })

  it('el cliente confirma o cancela con el link del mensaje', async () => {
    const r = await book({ serviceId: 'corte', date: '2026-12-12', time: '11:00', client: nico })
    const t = r.json().token
    expect((await app.inject({ url: `/bookings?t=${t}` })).json().appointment.status).toBe('booked')
    expect((await app.inject({ url: '/bookings?t=malo.token' })).statusCode).toBe(404)
    expect((await app.inject({ method: 'POST', url: `/bookings/confirm?t=${t}` })).json().appointment.status).toBe('confirmed')
    expect((await app.inject({ method: 'POST', url: `/bookings/cancel?t=${t}` })).json().appointment.status).toBe('cancelled')
    // el horario vuelve a quedar libre
    const slots = (await app.inject({ url: '/p/dontito/slots?serviceId=corte&date=2026-12-12' })).json().slots
    expect(slots.find((s: { time: string }) => s.time === '11:00').free).toBe(true)
  })

  it('manda el recordatorio el día antes y entiende "1" y "2"', async () => {
    await wa.connect(bizId)
    const a = (await book({ serviceId: 'barba', date: '2026-12-12', time: '11:00', client: nico })).json().appointment
    const b = (await book({ serviceId: 'corte', date: '2026-12-12', time: '12:00', client: { name: 'Ana', phone: '11 2222-3333' } })).json().appointment
    wa.sent = []
    expect(await runReminders(store, wa, URL, clock)).toBe(0) // faltan más de 24 h

    clock = new Date('2026-12-11T15:00:00Z') // viernes 12:00, falta menos de un día
    // un mensaje cualquiera antes del recordatorio no se contesta
    await wa.receive({ businessId: bizId, phone: '5491158324417', text: '1' })
    expect(wa.sent).toHaveLength(0)

    expect(await runReminders(store, wa, URL, clock)).toBe(2)
    expect(wa.sent[0]!.text).toContain('mañana sábado 12 a las 11:00')
    expect(await runReminders(store, wa, URL, clock)).toBe(0) // no repite

    await wa.receive({ businessId: bizId, phone: '5491158324417', text: 'Sí! 1' })
    await wa.receive({ businessId: bizId, phone: '5491122223333', text: '2' })
    await wa.receive({ businessId: bizId, phone: '5491199999999', text: '1' }) // no tiene turno: silencio
    const list = (await app.inject({ url: '/me/appointments?from=2026-12-12&to=2026-12-12', headers: auth() })).json().appointments
    expect(list.find((x: { id: string }) => x.id === a.id).status).toBe('confirmed')
    expect(list.find((x: { id: string }) => x.id === b.id).status).toBe('cancelled')
    expect(wa.sent.slice(2).map((m) => m.text)).toEqual(['¡Genial! Te esperamos 🙌', `Listo, cancelamos tu turno. Si querés sacar otro, entrá acá: ${URL}/dontito`])
  })

  it('sin WhatsApp vinculado, "Recordar" devuelve el link para mandarlo a mano', async () => {
    const m = await app.inject({
      method: 'POST',
      url: '/me/appointments',
      headers: auth(),
      payload: { serviceId: 'corte', date: '2026-12-11', time: '10:00', client: { name: 'Lucas M.', phone: '1133334444' } },
    })
    expect(m.statusCode).toBe(201)
    expect(m.json().appointment.source).toBe('manual')
    const r = await app.inject({ method: 'POST', url: `/me/appointments/${m.json().appointment.id}/remind`, headers: auth() })
    expect(r.json().sent).toBe(false)
    expect(r.json().link).toMatch(/^https:\/\/wa\.me\/5491133334444\?text=/)
  })

  it('arma la lista de clientes y el estado de la agenda', async () => {
    await book({ serviceId: 'corte', date: '2026-12-10', time: '10:00', client: nico })
    const a = (await book({ serviceId: 'barba', date: '2026-12-10', time: '11:00', client: { name: 'Ana', phone: '1122223333' } })).json().appointment
    clock = new Date('2026-12-10T16:00:00Z')
    await app.inject({ method: 'PATCH', url: `/me/appointments/${a.id}`, headers: auth(), payload: { status: 'noshow' } })
    const clients = (await app.inject({ url: '/me/clients', headers: auth() })).json().clients
    expect(clients.find((c: { name: string }) => c.name === 'Nico Ferrari')).toMatchObject({ visits: 1, spent: 12000 })
    expect(clients.find((c: { name: string }) => c.name === 'Ana')).toMatchObject({ visits: 0, noshows: 1 })
    expect((await app.inject({ url: '/me/clients' })).statusCode).toBe(401)
  })
})
