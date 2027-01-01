// Emails people what they missed. Vercel calls this once a day (see vercel.json)
// with CRON_SECRET, which is also the key to the two database functions it uses.
import { createHash, timingSafeEqual } from 'node:crypto'
import nodemailer from 'nodemailer'
import { writeDigest } from './_digest.js'
import { rpc } from './_rpc.js'

export async function GET(request) {
  const { CRON_SECRET, SITE_URL, SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, MAIL_FROM } = process.env
  if (!CRON_SECRET || !same(request.headers.get('authorization') ?? '', `Bearer ${CRON_SECRET}`)) {
    return Response.json({ message: 'Not allowed' }, { status: 401 })
  }
  if (!SMTP_USER || !SMTP_PASS) {
    return Response.json({ message: "Email isn't set up" }, { status: 503 })
  }

  const host = SMTP_HOST ?? 'smtp.gmail.com'
  const port = Number(SMTP_PORT ?? 465)
  const mail = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    requireTLS: host !== 'localhost',
    auth: { user: SMTP_USER, pass: SMTP_PASS },
  })

  let sent = 0
  let failed = 0
  for (const person of await rpc('digest_pending', { p_key: CRON_SECRET })) {
    const message = writeDigest(person, SITE_URL ?? 'https://bestbuds-app.vercel.app')
    if (!message) continue
    try {
      await mail.sendMail({
        from: { name: 'bestbuds', address: MAIL_FROM ?? SMTP_USER },
        to: person.email,
        ...message,
      })
      // Only after it's sent, so a failure is tried again tomorrow.
      await rpc('digest_sent', { p_key: CRON_SECRET, p_user: person.user_id, p_up_to: person.up_to })
      sent++
    } catch (error) {
      // The id, not the address: logs shouldn't collect people's emails.
      console.error('Digest failed for', person.user_id, error.code ?? error.name)
      failed++
    }
  }
  mail.close()
  return Response.json({ sent, failed }, { status: failed ? 500 : 200 })
}

const hash = (text) => createHash('sha256').update(text).digest()
const same = (a, b) => timingSafeEqual(hash(a), hash(b))
