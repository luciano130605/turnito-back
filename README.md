# turnito-back

API de **Turnito**: turnos para profesionales chicos (peluquería, kinesiología, clases particulares…).
El profesional arma su página con una plantilla, comparte su link, el cliente reserva solo y le llega
el recordatorio por WhatsApp el día antes.

**Fastify 5 · Zod · JWT · MongoDB · Baileys (WhatsApp) · TypeScript**

## Correrlo

```bash
npm install
npm run dev          # WhatsApp falso + datos en memoria (para desarrollar)
npm run dev:wa       # con WhatsApp real (Baileys)
npm test             # 10 tests: reservas, horarios, link "mi turno", recordatorios, respuestas 1/2
npm run build && npm start
```

## Variables

| Variable | Para qué |
| --- | --- |
| `MONGODB_URI` | MongoDB Atlas, base `turnito`. Obligatoria en producción. |
| `JWT_SECRET` | Firma de las sesiones (largo y al azar). |
| `APP_URL` | Dirección de la web (`https://turnos.lucianodelapena.com`), para los links de los mensajes. |
| `CORS_ORIGINS` | Desde dónde se puede llamar a la API (por defecto, `APP_URL`). |
| `WA` | `fake` para no conectar WhatsApp de verdad. |

## Cómo funciona WhatsApp

- Cada profesional vincula **su propio número** desde la app (QR o código de 8 letras, como WhatsApp Web).
- La sesión se guarda en MongoDB (`wa_auth`), así que sobrevive a reinicios.
- Al reservar: confirmación al cliente y aviso al profesional.
- Cada minuto se buscan los turnos de las próximas 24 h sin recordatorio y se manda uno, de a poco.
- Si el cliente responde **1** se confirma; **2** lo cancela. Solo se contesta a quien ya recibió el recordatorio:
  las demás charlas del profesional no se tocan.
- Si el número no está vinculado, el botón **Recordar** de la agenda abre WhatsApp con el mensaje armado (wa.me).

> Baileys usa WhatsApp Web, no la API oficial de Meta. Es gratis, pero WhatsApp puede bloquear números que
> usen clientes no oficiales. Por eso se mandan pocos mensajes, solo a quien sacó turno, y espaciados.

## Rutas

| | |
| --- | --- |
| `POST /auth/register` · `POST /auth/login` | Cuenta del profesional |
| `GET /me` · `PUT /me/business` | Negocio: plantilla, servicios, horarios, link, avisos |
| `GET /slug/:slug` | ¿Está libre ese link? |
| `GET/POST /me/appointments` · `PATCH /me/appointments/:id` | Agenda y estados |
| `POST /me/appointments/:id/remind` | Recordar ahora |
| `GET /me/clients` | Clientes con visitas, ausencias y gasto |
| `GET /me/wa` · `POST /me/wa/connect` · `POST /me/wa/logout` | Vincular WhatsApp |
| `GET /p/:slug` · `/p/:slug/days` · `/p/:slug/slots` · `POST /p/:slug/bookings` | Página pública y reservas |
| `GET /bookings?t=` · `POST /bookings/confirm?t=` · `POST /bookings/cancel?t=` | "Mi turno" del cliente |

Horarios en hora argentina (UTC-3). Deploy: Render (plan gratis) con `render.yaml` y Docker. Ojo: el plan gratis se duerme tras 15 min sin uso; mientras duerme, WhatsApp se desconecta y los recordatorios esperan a que despierte.
