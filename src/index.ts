import { startReminders } from './reminders.js'
import { buildServer } from './server.js'
import { MemoryStore, MongoStore, type Store } from './store.js'
import { BaileysWhatsApp, FakeWhatsApp, type WhatsApp } from './wa.js'

const env = process.env
const prod = env.NODE_ENV === 'production'

function required(name: string, devDefault: string) {
  const v = env[name]
  if (v) return v
  if (prod) throw new Error(`Falta la variable ${name}`)
  return devDefault
}

// En producción la base es obligatoria: sin ella se perderían turnos y sesiones de WhatsApp.
const mongoUrl = prod ? required('MONGODB_URI', '') : env.MONGODB_URI
const store: Store = mongoUrl ? await MongoStore.connect(mongoUrl) : new MemoryStore()
// WA=fake para desarrollar sin vincular un número real.
const wa: WhatsApp = env.WA === 'fake' ? new FakeWhatsApp() : new BaileysWhatsApp(store)

const appUrl = (env.APP_URL ?? 'https://turnos.lucianodelapena.com').replace(/\/$/, '')
const origins: (string | RegExp)[] = (env.CORS_ORIGINS ?? appUrl).split(',').map((s) => s.trim()).filter(Boolean)
if (!prod) origins.push(/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/)

const app = await buildServer(store, wa, {
  jwtSecret: required('JWT_SECRET', 'dev-secret-no-usar-en-produccion-1234567890'),
  origins,
  appUrl,
})

const port = Number(env.PORT ?? 8080)
await app.listen({ port, host: '0.0.0.0' })
console.log(`turnito-back escuchando en :${port} (${mongoUrl ? 'MongoDB' : 'memoria'}, WhatsApp ${env.WA === 'fake' ? 'falso' : 'Baileys'})`)

const stopReminders = startReminders(store, wa, appUrl, (m) => console.log(m))
void wa.restoreAll().catch((e) => console.error('No se pudieron reconectar los WhatsApp:', e))

for (const sig of ['SIGTERM', 'SIGINT'] as const)
  process.on(sig, async () => {
    stopReminders()
    await wa.close()
    await app.close()
    await store.close()
    process.exit(0)
  })
