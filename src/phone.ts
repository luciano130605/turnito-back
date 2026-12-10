/**
 * Teléfonos argentinos → formato internacional de WhatsApp (549 + área + número, sin el 15).
 * Acepta "+54 9 11 5832-4417", "011 15 5832-4417", "11 5832 4417", "5491158324417"…
 * Números de otros países: si empiezan con + se dejan como vienen.
 */
export function normalizePhone(input: string): string {
  const raw = input.trim()
  let d = raw.replace(/\D/g, '')
  if (raw.startsWith('+') && !d.startsWith('54')) return d // otro país
  if (d.startsWith('00')) d = d.slice(2)
  if (d.startsWith('54')) d = d.slice(2)
  if (d.startsWith('9')) d = d.slice(1)
  if (d.startsWith('0')) d = d.slice(1)
  // "11 15 5832-4417" → saca el 15 después del código de área (2 a 4 dígitos)
  if (d.length === 12) {
    for (const area of [2, 3, 4]) {
      if (d.slice(area, area + 2) === '15') {
        d = d.slice(0, area) + d.slice(area + 2)
        break
      }
    }
  }
  return `549${d}`
}

/** Para mostrar: 5491158324417 → +54 9 11 5832-4417 */
export function prettyPhone(n: string) {
  const m = /^549(11|\d{3,4})(\d{3,4})(\d{4})$/.exec(n)
  return m ? `+54 9 ${m[1]} ${m[2]}-${m[3]}` : `+${n}`
}

export const isValidAr = (n: string) => /^549\d{10}$/.test(n)
