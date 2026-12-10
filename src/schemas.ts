import { z } from 'zod'

const Hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'hora HH:MM')
export const DateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'fecha YYYY-MM-DD')

/** Teléfono tal como lo escribe la gente: lo normalizamos después. */
export const Phone = z
  .string()
  .trim()
  .min(8)
  .max(30)
  .regex(/^[+\d\s().-]+$/, 'solo números')

export const Slug = z
  .string()
  .trim()
  .toLowerCase()
  .min(3, 'mínimo 3 letras')
  .max(40)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'solo letras, números y guiones')

export const Service = z.object({
  id: z.string().min(1).max(40),
  name: z.string().trim().min(1).max(60),
  minutes: z.number().int().min(5).max(600),
  price: z.number().int().min(0).max(100_000_000),
  note: z.string().trim().max(60).default(''),
  active: z.boolean().default(true),
})

export const DayHours = z
  .object({ open: z.boolean(), from: Hhmm, to: Hhmm })
  .refine((d) => !d.open || d.from < d.to, 'la hora de cierre tiene que ser después de la de apertura')

export const Settings = z.object({
  reminder: z.boolean().default(true),
  notifyNew: z.boolean().default(true),
  deposit: z.object({ on: z.boolean(), amount: z.number().int().min(0), fromMinutes: z.number().int().min(0) }).default({ on: false, amount: 0, fromMinutes: 60 }),
})

/** Lo que el profesional puede cambiar de su negocio. Todo opcional: se guarda lo que llega. */
export const BusinessUpdate = z
  .object({
    name: z.string().trim().min(2).max(60),
    slug: Slug,
    template: z.string().max(30),
    rubro: z.string().trim().max(60),
    address: z.string().trim().max(80),
    addressNote: z.string().trim().max(100),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    emoji: z.string().max(8),
    services: z.array(Service).min(1).max(30),
    hours: z.array(DayHours).length(7),
    slotStep: z.number().int().refine((n) => [10, 15, 20, 30, 45, 60].includes(n), 'intervalo inválido'),
    settings: Settings,
    waPhone: Phone.or(z.literal('')),
    published: z.boolean(),
  })
  .partial()

export const Register = z.object({
  email: z.string().trim().toLowerCase().email('email inválido').max(120),
  password: z.string().min(8, 'mínimo 8 caracteres').max(200),
})
export const Login = z.object({ email: z.string().trim().toLowerCase().max(120), password: z.string().max(200) })

export const Client = z.object({ name: z.string().trim().min(2, 'poné tu nombre').max(60), phone: Phone })

export const Booking = z.object({
  serviceId: z.string().min(1),
  date: DateStr,
  time: Hhmm,
  client: Client,
  note: z.string().trim().max(300).default(''),
  remind: z.boolean().default(true),
})

export const ManualBooking = Booking.extend({ force: z.boolean().default(false) })

export const Status = z.enum(['booked', 'confirmed', 'cancelled', 'done', 'noshow'])

export type ServiceT = z.infer<typeof Service>
export type DayHoursT = z.infer<typeof DayHours>
export type SettingsT = z.infer<typeof Settings>
export type StatusT = z.infer<typeof Status>
