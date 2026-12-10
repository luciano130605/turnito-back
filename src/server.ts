import cors from '@fastify/cors'
import jwt from '@fastify/jwt'
import rateLimit from '@fastify/rate-limit'
import Fastify, { type FastifyRequest } from 'fastify'
import { randomBytes, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { checkPassword, hashPassword } from './auth.js'
import { cancelledReply, confirmationText, confirmedReply, newBookingText, parseReply, reminderText, waLink } from './messages.js'
import { isValidAr, normalizePhone } from './phone.js'
import { Booking, BusinessUpdate, DateStr, Login, ManualBooking, Register, Slug, Status } from './schemas.js'
import { MAX_DAYS, daysFor, isBookable, slotsFor } from './slots.js'
import type { Appointment, Business, Store } from './store.js'
import { DAY_MS, addDays, toInstant, toLocal, today } from './time.js'
import type { WhatsApp } from './wa.js'

export interface Config {
  jwtSecret: string
  origins: (string | RegExp)[]
  /** Dirección pública de la web, para armar los links de los mensajes. */
  appUrl: string
  now?: () => Date
}

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: { sub: string }
    user: { sub: string }
  }
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data)
  if (!r.success) throw new HttpError(400, r.error.issues.map((i) => `${i.path.join('.') || 'datos'}: ${i.message}`).join('; '))
  return r.data
}

const DEFAULT_HOURS = [0, 1, 2, 3, 4, 5, 6].map((d) => ({ open: d >= 1 && d <= 5, from: '09:00', to: '18:00' }))

export function newBusiness(id: string, email: string, salt: string, passHash: string, now: Date): Business {
  return {
    id,
    email,
    salt,
    passHash,
    slug: null,
    name: '',
    template: '',
    rubro: '',
    address: '',
    addressNote: '',
    color: '#7B61FF',
    emoji: '✨',
    services: [],
    hours: DEFAULT_HOURS,
    slotStep: 30,
    settings: { reminder: true, notifyNew: true, deposit: { on: false, amount: 0, fromMinutes: 60 } },
    waPhone: '',
    published: false,
    createdAt: now,
  }
}

/** Lo que ve el dueño de su negocio (sin contraseña). */
const ownView = ({ salt: _s, passHash: _p, ...b }: Business) => b

/** Lo que ve cualquiera en la página pública. */
const publicView = (b: Business) => ({
  slug: b.slug,
  name: b.name,
  rubro: b.rubro,
  address: b.address,
  addressNote: b.addressNote,
  color: b.color,
  emoji: b.emoji,
  template: b.template,
  services: b.services.filter((s) => s.active),
  hours: b.hours,
  deposit: b.settings.deposit,
})

const apptView = (a: Appointment) => {
  const s = toLocal(a.start)
  return {
    id: a.id,
    serviceId: a.serviceId,
    serviceName: a.serviceName,
    minutes: a.minutes,
    price: a.price,
    date: s.date,
    time: s.time,
    end: toLocal(a.end).time,
    start: a.start.toISOString(),
    client: a.client,
    note: a.note,
    status: a.status,
    source: a.source,
    reminded: !!a.reminderAt,
    createdAt: a.createdAt.toISOString(),
  }
}

export async function buildServer(store: Store, wa: WhatsApp, cfg: Config) {
  const now = cfg.now ?? (() => new Date())
  const app = Fastify({ logger: process.env.NODE_ENV === 'production', bodyLimit: 200_000, trustProxy: true })
  await app.register(cors, { origin: cfg.origins, methods: ['GET', 'PUT', 'POST', 'PATCH', 'DELETE'] })
  await app.register(jwt, { secret: cfg.jwtSecret, sign: { expiresIn: '60d' } })
  await app.register(rateLimit, { global: false })

  app.setErrorHandler((err: Error, _req, reply) => {
    if (err instanceof HttpError) return reply.status(err.status).send({ error: err.message })
    const status = (err as { statusCode?: number }).statusCode
    if (status && status < 500) return reply.status(status).send({ error: status === 429 ? 'Demasiados intentos. Probá en un minuto.' : err.message })
    app.log.error(err)
    return reply.status(500).send({ error: 'Error del servidor' })
  })

  const manageUrl = (a: Appointment) => `${cfg.appUrl}/mi-turno?t=${a.id}.${a.token}`
  const bookUrl = (b: Business) => `${cfg.appUrl}/${b.slug}`

  const owner = async (req: FastifyRequest) => {
    try {
      await req.jwtVerify()
    } catch {
      throw new HttpError(401, 'Sesión vencida. Entrá de nuevo.')
    }
    const b = await store.businessById(req.user.sub)
    if (!b) throw new HttpError(401, 'La cuenta ya no existe.')
    return b
  }
  const published = async (slug: string) => {
    const b = await store.businessBySlug(slug.toLowerCase())
    if (!b || !b.published) throw new HttpError(404, 'No encontramos esa página.')
    return b
  }
  const service = (b: Business, id: string) => {
    const s = b.services.find((x) => x.id === id && x.active)
    if (!s) throw new HttpError(400, 'Ese servicio ya no está disponible.')
    return s
  }
  const apptsOfDay = (b: Business, date: string) => store.apptsBetween(b.id, toInstant(date, '00:00'), toInstant(addDays(date, 1), '00:00'))
  const phoneOf = (raw: string) => {
    const p = normalizePhone(raw)
    if (!raw.trim().startsWith('+') && !isValidAr(p)) throw new HttpError(400, 'Revisá el WhatsApp: código de área y número, por ejemplo 11 5832-4417.')
    return p
  }

  /** Crea el turno y avisa por WhatsApp (al cliente y al profesional) si el negocio tiene su número vinculado. */
  async function createAppointment(b: Business, input: z.infer<typeof Booking>, source: 'web' | 'manual', force = false) {
    const s = service(b, input.serviceId)
    const date = input.date
    const max = addDays(today(now()), MAX_DAYS)
    if (source === 'web' && (date < today(now()) || date > max)) throw new HttpError(400, 'Elegí una fecha dentro de los próximos días.')
    if (!force && !isBookable(b, s, date, input.time, await apptsOfDay(b, date), now()))
      throw new HttpError(409, 'Ese horario se acaba de ocupar. Elegí otro.')
    const start = toInstant(date, input.time)
    const a: Appointment = {
      id: randomUUID(),
      businessId: b.id,
      serviceId: s.id,
      serviceName: s.name,
      minutes: s.minutes,
      price: s.price,
      start,
      end: new Date(+start + s.minutes * 60_000),
      client: { name: input.client.name, phone: phoneOf(input.client.phone) },
      note: input.note,
      status: 'booked',
      remind: input.remind,
      token: randomBytes(9).toString('base64url'),
      source,
      reminderAt: null,
      createdAt: now(),
    }
    await store.insertAppt(a)
    let clientNotified = false
    if (source === 'web') {
      clientNotified = await wa.send(b.id, a.client.phone, confirmationText(b, a, manageUrl(a), now()))
      if (b.settings.notifyNew && b.waPhone) await wa.send(b.id, normalizePhone(b.waPhone), newBookingText(a, now()))
    }
    return { a, clientNotified }
  }

  // Respuestas de los clientes al recordatorio ("1" confirma, "2" cancela).
  wa.onIncoming(async ({ businessId, phone, text }) => {
    const intent = parseReply(text)
    const a = await store.latestOpenApptByPhone(businessId, phone, now())
    // Solo contestamos a quien tiene un turno y ya recibió el recordatorio: el resto son charlas del profesional.
    if (!a || !a.reminderAt || +now() - +a.reminderAt > 2 * DAY_MS || !intent) return
    const b = await store.businessById(businessId)
    if (!b) return
    if (intent === 'confirm') {
      await store.updateAppt(a.id, { status: 'confirmed' })
      await wa.send(businessId, phone, confirmedReply())
    } else {
      await store.updateAppt(a.id, { status: 'cancelled' })
      await wa.send(businessId, phone, cancelledReply(bookUrl(b)))
    }
  })

  app.get('/health', async () => {
    await store.ping()
    return { ok: true }
  })

  // ---------- cuenta ----------
  const authLimit = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }

  app.post('/auth/register', authLimit, async (req, reply) => {
    const body = parse(Register, req.body)
    const { salt, passHash } = await hashPassword(body.password)
    const b = newBusiness(randomUUID(), body.email, salt, passHash, now())
    if (!(await store.createBusiness(b))) throw new HttpError(409, 'Ya hay una cuenta con ese email. Probá entrar.')
    return reply.status(201).send({ token: app.jwt.sign({ sub: b.id }), business: ownView(b) })
  })

  app.post('/auth/login', authLimit, async (req) => {
    const body = parse(Login, req.body)
    const b = await store.businessByEmail(body.email)
    if (!b || !(await checkPassword(body.password, b.salt, b.passHash))) throw new HttpError(401, 'Email o contraseña incorrectos.')
    return { token: app.jwt.sign({ sub: b.id }), business: ownView(b) }
  })

  app.get('/me', async (req) => {
    const b = await owner(req)
    return { business: ownView(b), wa: wa.state(b.id) }
  })

  app.put('/me/business', async (req) => {
    const b = await owner(req)
    const patch = parse(BusinessUpdate, req.body)
    if (patch.waPhone) patch.waPhone = normalizePhone(patch.waPhone)
    if (patch.published && !(patch.slug ?? b.slug)) throw new HttpError(400, 'Elegí tu link antes de publicar.')
    if (!(await store.updateBusiness(b.id, patch))) throw new HttpError(409, 'Ese link ya lo usa otro negocio. Probá con otro.')
    return { business: ownView({ ...b, ...patch }) }
  })

  app.get('/slug/:slug', async (req) => {
    const r = Slug.safeParse((req.params as { slug: string }).slug)
    if (!r.success) return { available: false, reason: r.error.issues[0]?.message }
    const reserved = ['panel', 'ingresar', 'registro', 'reservar', 'mi-turno', 'api', 'admin', 'turnito', 'ayuda']
    if (reserved.includes(r.data)) return { available: false, reason: 'ese link está reservado' }
    const other = await store.businessBySlug(r.data)
    let mine = false
    try {
      await req.jwtVerify()
      mine = other?.id === req.user.sub
    } catch {
      /* sin sesión */
    }
    return { available: !other || mine }
  })

  // ---------- agenda del profesional ----------
  app.get('/me/appointments', async (req) => {
    const b = await owner(req)
    const q = parse(z.object({ from: DateStr, to: DateStr }), req.query)
    const list = await store.apptsBetween(b.id, toInstant(q.from, '00:00'), toInstant(addDays(q.to, 1), '00:00'))
    return { appointments: list.map(apptView) }
  })

  app.post('/me/appointments', async (req, reply) => {
    const b = await owner(req)
    const body = parse(ManualBooking, req.body)
    const { a } = await createAppointment(b, body, 'manual', body.force)
    return reply.status(201).send({ appointment: apptView(a) })
  })

  app.patch('/me/appointments/:id', async (req) => {
    const b = await owner(req)
    const { status } = parse(z.object({ status: Status }), req.body)
    const a = await store.apptById((req.params as { id: string }).id)
    if (!a || a.businessId !== b.id) throw new HttpError(404, 'No encontramos ese turno.')
    await store.updateAppt(a.id, { status })
    return { appointment: apptView({ ...a, status }) }
  })

  /** Recordar ahora. Si el WhatsApp no está vinculado, devuelve el link para mandarlo a mano. */
  app.post('/me/appointments/:id/remind', async (req) => {
    const b = await owner(req)
    const a = await store.apptById((req.params as { id: string }).id)
    if (!a || a.businessId !== b.id) throw new HttpError(404, 'No encontramos ese turno.')
    const text = reminderText(b, a, manageUrl(a), now())
    const sent = await wa.send(b.id, a.client.phone, text)
    await store.updateAppt(a.id, { reminderAt: now() })
    return { sent, link: sent ? null : waLink(a.client.phone, text) }
  })

  app.get('/me/clients', async (req) => {
    const b = await owner(req)
    const all = await store.apptsByBusiness(b.id)
    const map = new Map<string, { name: string; phone: string; visits: number; noshows: number; last: Date | null; next: Date | null; spent: number }>()
    const t = now()
    for (const a of all) {
      const c = map.get(a.client.phone) ?? { name: a.client.name, phone: a.client.phone, visits: 0, noshows: 0, last: null, next: null, spent: 0 }
      if (a.status === 'noshow') c.noshows++
      else if (a.status !== 'cancelled' && a.start <= t) {
        c.visits++
        c.spent += a.price
        if (!c.last || a.start > c.last) c.last = a.start
      } else if (a.status !== 'cancelled' && a.start > t && (!c.next || a.start < c.next)) c.next = a.start
      c.name = a.client.name
      map.set(a.client.phone, c)
    }
    const clients = [...map.values()]
      .sort((x, y) => +(y.last ?? y.next ?? 0) - +(x.last ?? x.next ?? 0))
      .map((c) => ({ ...c, last: c.last?.toISOString() ?? null, next: c.next?.toISOString() ?? null }))
    return { clients }
  })

  // ---------- WhatsApp del negocio ----------
  app.get('/me/wa', async (req) => {
    const b = await owner(req)
    return wa.state(b.id)
  })
  app.post('/me/wa/connect', async (req) => {
    const b = await owner(req)
    const { phone } = parse(z.object({ phone: z.string().optional() }), req.body ?? {})
    return wa.connect(b.id, phone ? normalizePhone(phone) : undefined)
  })
  app.post('/me/wa/logout', async (req) => {
    const b = await owner(req)
    await wa.logout(b.id)
    return wa.state(b.id)
  })

  // ---------- página pública y reservas ----------
  app.get('/p/:slug', async (req) => {
    const b = await published((req.params as { slug: string }).slug)
    const firstFree = await nextFree(b)
    return { business: publicView(b), next: firstFree }
  })

  /** El primer lugar libre de cualquier servicio en los próximos 7 días ("Próximo lugar: hoy 17:30"). */
  async function nextFree(b: Business) {
    const s = b.services.filter((x) => x.active).sort((x, y) => x.minutes - y.minutes)[0]
    if (!s) return null
    const from = today(now())
    for (let i = 0; i < 7; i++) {
      const date = addDays(from, i)
      const slot = slotsFor(b, s, date, await apptsOfDay(b, date), now()).find((x) => x.free)
      if (slot) return { date, time: slot.time }
    }
    return null
  }

  app.get('/p/:slug/days', async (req) => {
    const b = await published((req.params as { slug: string }).slug)
    const q = parse(z.object({ serviceId: z.string(), from: DateStr.optional(), count: z.coerce.number().int().min(1).max(31).default(14) }), req.query)
    const s = service(b, q.serviceId)
    const from = q.from && q.from > today(now()) ? q.from : today(now())
    const appts = await store.apptsBetween(b.id, toInstant(from, '00:00'), toInstant(addDays(from, q.count), '00:00'))
    return { days: daysFor(b, s, from, q.count, appts, now()) }
  })

  app.get('/p/:slug/slots', async (req) => {
    const b = await published((req.params as { slug: string }).slug)
    const q = parse(z.object({ serviceId: z.string(), date: DateStr }), req.query)
    const s = service(b, q.serviceId)
    return { slots: slotsFor(b, s, q.date, await apptsOfDay(b, q.date), now()) }
  })

  app.post('/p/:slug/bookings', { config: { rateLimit: { max: 8, timeWindow: '1 minute' } } }, async (req, reply) => {
    const b = await published((req.params as { slug: string }).slug)
    const body = parse(Booking, req.body)
    const { a, clientNotified } = await createAppointment(b, body, 'web')
    return reply.status(201).send({ appointment: apptView(a), manageUrl: manageUrl(a), token: `${a.id}.${a.token}`, whatsappSent: clientNotified })
  })

  // ---------- "mi turno" (el cliente, con el link del mensaje) ----------
  const byToken = async (t: unknown) => {
    const [id, token] = String(t ?? '').split('.')
    const a = id ? await store.apptById(id) : null
    if (!a || !token || a.token !== token) throw new HttpError(404, 'No encontramos ese turno. Revisá el link.')
    const b = await store.businessById(a.businessId)
    if (!b) throw new HttpError(404, 'El negocio ya no existe.')
    return { a, b }
  }
  app.get('/bookings', async (req) => {
    const { a, b } = await byToken((req.query as { t?: string }).t)
    return { appointment: apptView(a), business: publicView(b) }
  })
  app.post('/bookings/confirm', async (req) => {
    const { a, b } = await byToken((req.query as { t?: string }).t)
    if (a.status === 'cancelled') throw new HttpError(409, 'Ese turno está cancelado.')
    await store.updateAppt(a.id, { status: 'confirmed' })
    return { appointment: apptView({ ...a, status: 'confirmed' }), business: publicView(b) }
  })
  app.post('/bookings/cancel', async (req) => {
    const { a, b } = await byToken((req.query as { t?: string }).t)
    if (a.start <= now()) throw new HttpError(409, 'Ese turno ya pasó.')
    await store.updateAppt(a.id, { status: 'cancelled' })
    if (b.settings.notifyNew && b.waPhone)
      await wa.send(b.id, normalizePhone(b.waPhone), `❌ ${a.client.name} canceló su turno de ${a.serviceName} (${apptView(a).date} ${apptView(a).time}).`)
    return { appointment: apptView({ ...a, status: 'cancelled' }), business: publicView(b) }
  })

  return app
}
