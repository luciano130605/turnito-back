/** Recordatorios automáticos: cada minuto busca turnos de las próximas 24 h que todavía no se avisaron. */
import { reminderText } from './messages.js'
import type { Store } from './store.js'
import type { WhatsApp } from './wa.js'

export const REMIND_BEFORE_MS = 24 * 3_600_000
/** Si el turno se sacó con menos de esto de anticipación, no hace falta recordarlo. */
const SKIP_IF_BOOKED_WITHIN_MS = 3 * 3_600_000

export async function runReminders(store: Store, wa: WhatsApp, appUrl: string, now = new Date()) {
  const due = await store.dueReminders(now, new Date(+now + REMIND_BEFORE_MS))
  let sent = 0
  for (const a of due) {
    const b = await store.businessById(a.businessId)
    if (!b) continue
    if (!b.settings.reminder || +a.start - +a.createdAt < SKIP_IF_BOOKED_WITHIN_MS) {
      await store.updateAppt(a.id, { reminderAt: now }) // no corresponde: lo marcamos para no revisarlo de nuevo
      continue
    }
    if (wa.state(b.id).status !== 'open') continue // queda pendiente hasta que se vincule el WhatsApp
    const ok = await wa.send(b.id, a.client.phone, reminderText(b, a, `${appUrl}/mi-turno?t=${a.id}.${a.token}`, now))
    if (ok) {
      await store.updateAppt(a.id, { reminderAt: now })
      sent++
      await new Promise((r) => setTimeout(r, 1500)) // de a poco, para no parecer spam
    }
  }
  return sent
}

export function startReminders(store: Store, wa: WhatsApp, appUrl: string, log: (m: string) => void) {
  let running = false
  const tick = async () => {
    if (running) return
    running = true
    try {
      const n = await runReminders(store, wa, appUrl)
      if (n) log(`recordatorios enviados: ${n}`)
    } catch (e) {
      log(`error en recordatorios: ${(e as Error).message}`)
    } finally {
      running = false
    }
  }
  const t = setInterval(tick, 60_000)
  setTimeout(tick, 5_000)
  return () => clearInterval(t)
}
