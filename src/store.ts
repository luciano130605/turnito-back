/**
 * Dónde se guardan los datos.
 * - MongoStore: producción (MongoDB Atlas, base "turnito").
 * - MemoryStore: tests y desarrollo local.
 */
import { MongoClient, type Collection } from 'mongodb'
import type { DayHoursT, ServiceT, SettingsT, StatusT } from './schemas.js'

export interface Business {
  id: string
  email: string
  salt: string
  passHash: string
  slug: string | null
  name: string
  template: string
  rubro: string
  address: string
  addressNote: string
  color: string
  emoji: string
  services: ServiceT[]
  hours: DayHoursT[] // índice 0 = domingo
  slotStep: number
  settings: SettingsT
  waPhone: string // el WhatsApp del profesional, para avisarle los turnos nuevos
  published: boolean
  createdAt: Date
}

export interface Appointment {
  id: string
  businessId: string
  serviceId: string
  serviceName: string
  minutes: number
  price: number
  start: Date
  end: Date
  client: { name: string; phone: string }
  note: string
  status: StatusT
  remind: boolean
  token: string
  source: 'web' | 'manual'
  reminderAt: Date | null
  createdAt: Date
}

export interface Store {
  createBusiness(b: Business): Promise<boolean>
  businessById(id: string): Promise<Business | null>
  businessByEmail(email: string): Promise<Business | null>
  businessBySlug(slug: string): Promise<Business | null>
  updateBusiness(id: string, patch: Partial<Business>): Promise<boolean> // false si el slug ya está usado
  listWaBusinesses(): Promise<string[]>
  insertAppt(a: Appointment): Promise<void>
  apptById(id: string): Promise<Appointment | null>
  updateAppt(id: string, patch: Partial<Appointment>): Promise<void>
  apptsBetween(businessId: string, from: Date, to: Date): Promise<Appointment[]>
  apptsByBusiness(businessId: string): Promise<Appointment[]>
  /** Turnos activos que empiezan antes de `until` y todavía no tienen recordatorio. */
  dueReminders(now: Date, until: Date): Promise<Appointment[]>
  latestOpenApptByPhone(businessId: string, phone: string, now: Date): Promise<Appointment | null>
  // Sesión de WhatsApp (Baileys) por negocio
  waGet(businessId: string, key: string): Promise<string | null>
  waSet(businessId: string, entries: Record<string, string | null>): Promise<void>
  waClear(businessId: string): Promise<void>
  ping(): Promise<void>
  close(): Promise<void>
}

const ACTIVE: StatusT[] = ['booked', 'confirmed']
const clone = <T>(x: T): T => structuredClone(x)

export class MemoryStore implements Store {
  private biz = new Map<string, Business>()
  private appts = new Map<string, Appointment>()
  private wa = new Map<string, Map<string, string>>()

  async createBusiness(b: Business) {
    if ([...this.biz.values()].some((x) => x.email === b.email)) return false
    this.biz.set(b.id, clone(b))
    return true
  }
  async businessById(id: string) {
    const b = this.biz.get(id)
    return b ? clone(b) : null
  }
  async businessByEmail(email: string) {
    const b = [...this.biz.values()].find((x) => x.email === email)
    return b ? clone(b) : null
  }
  async businessBySlug(slug: string) {
    const b = [...this.biz.values()].find((x) => x.slug === slug)
    return b ? clone(b) : null
  }
  async updateBusiness(id: string, patch: Partial<Business>) {
    if (patch.slug && [...this.biz.values()].some((x) => x.slug === patch.slug && x.id !== id)) return false
    const b = this.biz.get(id)
    if (b) Object.assign(b, clone(patch))
    return true
  }
  async listWaBusinesses() {
    return [...this.wa.entries()].filter(([, m]) => m.has('creds')).map(([k]) => k)
  }
  async insertAppt(a: Appointment) {
    this.appts.set(a.id, clone(a))
  }
  async apptById(id: string) {
    const a = this.appts.get(id)
    return a ? clone(a) : null
  }
  async updateAppt(id: string, patch: Partial<Appointment>) {
    const a = this.appts.get(id)
    if (a) Object.assign(a, clone(patch))
  }
  async apptsBetween(businessId: string, from: Date, to: Date) {
    return [...this.appts.values()]
      .filter((a) => a.businessId === businessId && a.start < to && a.end > from)
      .sort((a, b) => +a.start - +b.start)
      .map(clone)
  }
  async apptsByBusiness(businessId: string) {
    return [...this.appts.values()].filter((a) => a.businessId === businessId).map(clone)
  }
  async dueReminders(now: Date, until: Date) {
    return [...this.appts.values()]
      .filter((a) => ACTIVE.includes(a.status) && a.remind && !a.reminderAt && a.start > now && a.start <= until)
      .map(clone)
  }
  async latestOpenApptByPhone(businessId: string, phone: string, now: Date) {
    const list = [...this.appts.values()]
      .filter((a) => a.businessId === businessId && a.client.phone === phone && ACTIVE.includes(a.status) && a.start > now)
      .sort((a, b) => +a.start - +b.start)
    return list[0] ? clone(list[0]) : null
  }
  async waGet(businessId: string, key: string) {
    return this.wa.get(businessId)?.get(key) ?? null
  }
  async waSet(businessId: string, entries: Record<string, string | null>) {
    let m = this.wa.get(businessId)
    if (!m) this.wa.set(businessId, (m = new Map()))
    for (const [k, v] of Object.entries(entries)) v === null ? m.delete(k) : m.set(k, v)
  }
  async waClear(businessId: string) {
    this.wa.delete(businessId)
  }
  async ping() {}
  async close() {}
}

type BizDoc = Omit<Business, 'id'> & { _id: string }
type ApptDoc = Omit<Appointment, 'id'> & { _id: string }
type WaDoc = { _id: string; businessId: string; key: string; value: string }

const fromBiz = ({ _id, ...rest }: BizDoc): Business => ({ id: _id, ...rest })
const fromAppt = ({ _id, ...rest }: ApptDoc): Appointment => ({ id: _id, ...rest })
const isDuplicate = (e: unknown) => typeof e === 'object' && e !== null && (e as { code?: number }).code === 11000

export class MongoStore implements Store {
  private constructor(
    private client: MongoClient,
    private biz: Collection<BizDoc>,
    private appts: Collection<ApptDoc>,
    private wa: Collection<WaDoc>,
  ) {}

  static async connect(url: string) {
    const client = new MongoClient(url, { maxPoolSize: 5, serverSelectionTimeoutMS: 10_000 })
    await client.connect()
    const path = new URL(url.replace(/^mongodb(\+srv)?:/, 'http:')).pathname.slice(1)
    const db = client.db(path || 'turnito')
    const s = new MongoStore(client, db.collection('businesses'), db.collection('appointments'), db.collection('wa_auth'))
    await Promise.all([
      s.biz.createIndex({ email: 1 }, { unique: true }),
      s.biz.createIndex({ slug: 1 }, { unique: true, partialFilterExpression: { slug: { $type: 'string' } } }),
      s.appts.createIndex({ businessId: 1, start: 1 }),
      s.appts.createIndex({ status: 1, remind: 1, reminderAt: 1, start: 1 }),
      s.appts.createIndex({ businessId: 1, 'client.phone': 1, start: 1 }),
      s.wa.createIndex({ businessId: 1 }),
    ])
    return s
  }

  async createBusiness(b: Business) {
    const { id, ...rest } = b
    try {
      await this.biz.insertOne({ _id: id, ...rest })
      return true
    } catch (e) {
      if (isDuplicate(e)) return false
      throw e
    }
  }
  async businessById(id: string) {
    const d = await this.biz.findOne({ _id: id })
    return d ? fromBiz(d) : null
  }
  async businessByEmail(email: string) {
    const d = await this.biz.findOne({ email })
    return d ? fromBiz(d) : null
  }
  async businessBySlug(slug: string) {
    const d = await this.biz.findOne({ slug })
    return d ? fromBiz(d) : null
  }
  async updateBusiness(id: string, patch: Partial<Business>) {
    const { id: _ignore, ...rest } = patch
    try {
      await this.biz.updateOne({ _id: id }, { $set: rest })
      return true
    } catch (e) {
      if (isDuplicate(e)) return false
      throw e
    }
  }
  async listWaBusinesses() {
    return (await this.wa.find({ key: 'creds' }, { projection: { businessId: 1 } }).toArray()).map((d) => d.businessId)
  }
  async insertAppt(a: Appointment) {
    const { id, ...rest } = a
    await this.appts.insertOne({ _id: id, ...rest })
  }
  async apptById(id: string) {
    const d = await this.appts.findOne({ _id: id })
    return d ? fromAppt(d) : null
  }
  async updateAppt(id: string, patch: Partial<Appointment>) {
    const { id: _ignore, ...rest } = patch
    await this.appts.updateOne({ _id: id }, { $set: rest })
  }
  async apptsBetween(businessId: string, from: Date, to: Date) {
    return (await this.appts.find({ businessId, start: { $lt: to }, end: { $gt: from } }).sort({ start: 1 }).toArray()).map(fromAppt)
  }
  async apptsByBusiness(businessId: string) {
    return (await this.appts.find({ businessId }).toArray()).map(fromAppt)
  }
  async dueReminders(now: Date, until: Date) {
    return (
      await this.appts.find({ status: { $in: ACTIVE }, remind: true, reminderAt: null, start: { $gt: now, $lte: until } }).limit(200).toArray()
    ).map(fromAppt)
  }
  async latestOpenApptByPhone(businessId: string, phone: string, now: Date) {
    const d = await this.appts.findOne({ businessId, 'client.phone': phone, status: { $in: ACTIVE }, start: { $gt: now } }, { sort: { start: 1 } })
    return d ? fromAppt(d) : null
  }
  async waGet(businessId: string, key: string) {
    return (await this.wa.findOne({ _id: `${businessId}:${key}` }))?.value ?? null
  }
  async waSet(businessId: string, entries: Record<string, string | null>) {
    const ops = Object.entries(entries).map(([key, value]) =>
      value === null
        ? { deleteOne: { filter: { _id: `${businessId}:${key}` } } }
        : { replaceOne: { filter: { _id: `${businessId}:${key}` }, replacement: { _id: `${businessId}:${key}`, businessId, key, value }, upsert: true } },
    )
    if (ops.length) await this.wa.bulkWrite(ops, { ordered: false })
  }
  async waClear(businessId: string) {
    await this.wa.deleteMany({ businessId })
  }
  async ping() {
    await this.client.db('admin').command({ ping: 1 })
  }
  async close() {
    await this.client.close()
  }
}
