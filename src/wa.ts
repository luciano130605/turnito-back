/**
 * WhatsApp de cada negocio con Baileys (WhatsApp Web, no oficial).
 * Cada profesional vincula su propio número (QR o código de 8 letras) y los mensajes salen desde ahí.
 * La sesión se guarda en la base, así sobrevive a reinicios del servidor.
 *
 * Ojo: Baileys no es la API oficial de Meta. Mandamos pocos mensajes y solo a gente que sacó turno,
 * pero WhatsApp puede bloquear números que usen clientes no oficiales.
 */
import {
  Browsers,
  BufferJSON,
  DisconnectReason,
  initAuthCreds,
  makeCacheableSignalKeyStore,
  makeWASocket,
  proto,
  type AuthenticationCreds,
  type SignalDataTypeMap,
  type WASocket,
} from 'baileys'
import pino from 'pino'
import QRCode from 'qrcode'
import type { Store } from './store.js'

export type WaStatus = 'off' | 'connecting' | 'qr' | 'open'

export interface WaState {
  status: WaStatus
  qr: string | null // data URL del QR, cuando hay que escanear
  pairingCode: string | null
  phone: string | null // número vinculado
}

export interface Incoming {
  businessId: string
  phone: string // 549…
  text: string
}

/** Lo que el resto del servidor necesita de WhatsApp. En los tests se reemplaza por uno falso. */
export interface WhatsApp {
  state(businessId: string): WaState
  connect(businessId: string, pairPhone?: string): Promise<WaState>
  logout(businessId: string): Promise<void>
  send(businessId: string, phone: string, text: string): Promise<boolean>
  onIncoming(handler: (m: Incoming) => Promise<void>): void
  restoreAll(): Promise<void>
  close(): Promise<void>
}

const OFF: WaState = { status: 'off', qr: null, pairingCode: null, phone: null }

/** Estado de autenticación de Baileys guardado en la base (en vez de archivos). */
async function dbAuthState(store: Store, businessId: string) {
  const read = async (key: string) => {
    const raw = await store.waGet(businessId, key)
    return raw ? JSON.parse(raw, BufferJSON.reviver) : null
  }
  const creds: AuthenticationCreds = (await read('creds')) ?? initAuthCreds()
  return {
    state: {
      creds,
      keys: {
        get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
          const out: { [id: string]: SignalDataTypeMap[T] } = {}
          await Promise.all(
            ids.map(async (id) => {
              let value = await read(`${type}-${id}`)
              if (type === 'app-state-sync-key' && value) value = proto.Message.AppStateSyncKeyData.fromObject(value)
              if (value) out[id] = value
            }),
          )
          return out
        },
        set: async (data: Partial<Record<string, Record<string, unknown>>>) => {
          const entries: Record<string, string | null> = {}
          for (const [type, byId] of Object.entries(data))
            for (const [id, value] of Object.entries(byId ?? {}))
              entries[`${type}-${id}`] = value ? JSON.stringify(value, BufferJSON.replacer) : null
          await store.waSet(businessId, entries)
        },
      },
    },
    saveCreds: () => store.waSet(businessId, { creds: JSON.stringify(creds, BufferJSON.replacer) }),
  }
}

const jidToPhone = (jid?: string | null) => (jid && jid.endsWith('@s.whatsapp.net') ? jid.split('@')[0]!.split(':')[0]! : null)

export class BaileysWhatsApp implements WhatsApp {
  private socks = new Map<string, WASocket>()
  private states = new Map<string, WaState>()
  private handler: ((m: Incoming) => Promise<void>) | null = null
  private logger = pino({ level: process.env.WA_LOG ?? 'silent' })
  private stopping = false

  constructor(private store: Store) {}

  state(businessId: string): WaState {
    return this.states.get(businessId) ?? OFF
  }

  onIncoming(handler: (m: Incoming) => Promise<void>) {
    this.handler = handler
  }

  private set(businessId: string, patch: Partial<WaState>) {
    this.states.set(businessId, { ...this.state(businessId), ...patch })
  }

  async connect(businessId: string, pairPhone?: string): Promise<WaState> {
    const cur = this.state(businessId)
    if (cur.status === 'open') return cur
    if (this.socks.has(businessId) && !pairPhone) return cur
    this.socks.get(businessId)?.end(undefined)
    this.socks.delete(businessId)
    this.set(businessId, { status: 'connecting', qr: null, pairingCode: null })

    const { state, saveCreds } = await dbAuthState(this.store, businessId)
    const sock = makeWASocket({
      auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, this.logger) },
      logger: this.logger,
      browser: Browsers.macOS('Turnito'),
      markOnlineOnConnect: false,
      syncFullHistory: false,
      shouldSyncHistoryMessage: () => false,
    })
    this.socks.set(businessId, sock)
    sock.ev.on('creds.update', saveCreds)

    let pairingAsked = false
    sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
      if (this.socks.get(businessId) !== sock) return
      if (qr) {
        if (pairPhone && !state.creds.registered && !pairingAsked) {
          pairingAsked = true
          try {
            const code = await sock.requestPairingCode(pairPhone)
            this.set(businessId, { status: 'qr', pairingCode: code, qr: null })
          } catch {
            this.set(businessId, { status: 'qr', qr: await QRCode.toDataURL(qr, { margin: 1, width: 320 }) })
          }
        } else if (!pairPhone) {
          this.set(businessId, { status: 'qr', qr: await QRCode.toDataURL(qr, { margin: 1, width: 320 }) })
        }
      }
      if (connection === 'open') {
        this.set(businessId, { status: 'open', qr: null, pairingCode: null, phone: jidToPhone(sock.user?.id) })
      }
      if (connection === 'close') {
        const code = (lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode
        this.socks.delete(businessId)
        if (code === DisconnectReason.loggedOut) {
          await this.store.waClear(businessId)
          this.states.set(businessId, OFF)
        } else if (!this.stopping && (state.creds.registered || code === DisconnectReason.restartRequired)) {
          // Se cortó (reinicio, red): reconecta solo.
          this.set(businessId, { status: 'connecting' })
          setTimeout(() => void this.connect(businessId).catch(() => {}), code === DisconnectReason.restartRequired ? 0 : 3000)
        } else {
          this.states.set(businessId, OFF) // venció el QR sin escanear
        }
      }
    })

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify' || !this.handler) return
      for (const m of messages) {
        if (m.key.fromMe) continue
        const k = m.key as typeof m.key & { remoteJidAlt?: string }
        const phone = jidToPhone(k.remoteJid) ?? jidToPhone(k.remoteJidAlt)
        const text = m.message?.conversation ?? m.message?.extendedTextMessage?.text
        if (phone && text) await this.handler({ businessId, phone, text }).catch(() => {})
      }
    })

    // Espera unos segundos a tener el QR o el código para devolverlo en la misma respuesta.
    for (let i = 0; i < 40; i++) {
      const s = this.state(businessId)
      if (s.status !== 'connecting' || (pairPhone ? s.pairingCode : s.qr)) break
      await new Promise((r) => setTimeout(r, 250))
    }
    return this.state(businessId)
  }

  async logout(businessId: string) {
    const sock = this.socks.get(businessId)
    this.socks.delete(businessId)
    try {
      await sock?.logout()
    } catch {
      sock?.end(undefined)
    }
    await this.store.waClear(businessId)
    this.states.set(businessId, OFF)
  }

  async send(businessId: string, phone: string, text: string) {
    const sock = this.socks.get(businessId)
    if (!sock || this.state(businessId).status !== 'open') return false
    try {
      const [hit] = (await sock.onWhatsApp(phone)) ?? []
      if (!hit?.exists) return false
      await sock.sendMessage(hit.jid, { text })
      return true
    } catch {
      return false
    }
  }

  /** Al arrancar, reconecta los negocios que ya tenían su WhatsApp vinculado. */
  async restoreAll() {
    for (const id of await this.store.listWaBusinesses()) await this.connect(id).catch(() => {})
  }

  async close() {
    this.stopping = true
    for (const s of this.socks.values()) s.end(undefined)
    this.socks.clear()
  }
}

/** WhatsApp de mentira para tests y para correr sin vincular nada: anota lo que se "mandó". */
export class FakeWhatsApp implements WhatsApp {
  sent: { businessId: string; phone: string; text: string }[] = []
  connected = new Set<string>()
  private handler: ((m: Incoming) => Promise<void>) | null = null
  state(businessId: string): WaState {
    return this.connected.has(businessId) ? { status: 'open', qr: null, pairingCode: null, phone: '5491100000000' } : OFF
  }
  async connect(businessId: string) {
    this.connected.add(businessId)
    return this.state(businessId)
  }
  async logout(businessId: string) {
    this.connected.delete(businessId)
  }
  async send(businessId: string, phone: string, text: string) {
    if (!this.connected.has(businessId)) return false
    this.sent.push({ businessId, phone, text })
    return true
  }
  onIncoming(handler: (m: Incoming) => Promise<void>) {
    this.handler = handler
  }
  async receive(m: Incoming) {
    await this.handler?.(m)
  }
  async restoreAll() {}
  async close() {}
}
