// Sends one email at a time, through whichever of these is set up:
//   MAIL_SCRIPT_URL        scripts/send-mail.gs, running in a Google account
//   SMTP_USER, SMTP_PASS   any email provider (Gmail unless SMTP_HOST says otherwise)
import { createHash } from 'node:crypto'
import nodemailer from 'nodemailer'

// Made from CRON_SECRET, so the script never receives the key to the database.
export const mailKey = (secret) => createHash('sha256').update(`mail:${secret}`).digest('hex')

// Returns send({ to, subject, text, html, headers }), or null if nothing is set up.
export function mailer() {
  const { CRON_SECRET, MAIL_SCRIPT_URL, SMTP_USER, SMTP_PASS } = process.env
  if (MAIL_SCRIPT_URL) return (message) => viaScript(MAIL_SCRIPT_URL, mailKey(CRON_SECRET), message)
  if (SMTP_USER && SMTP_PASS) return viaSmtp()
  return null
}

async function viaScript(url, key, { to, subject, text, html }) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key, to, subject, text, html }),
    signal: AbortSignal.timeout(30_000),
  })
  // Apps Script answers 200 with a web page when something is wrong on its side.
  const result = await response.json().catch(() => ({ error: `no answer (${response.status})` }))
  if (!result.ok) throw new Error(`Mail script: ${result.error}`)
}

function viaSmtp() {
  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, MAIL_FROM } = process.env
  const host = SMTP_HOST ?? 'smtp.gmail.com'
  const port = Number(SMTP_PORT ?? 465)
  const transport = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    requireTLS: host !== 'localhost',
    auth: { user: SMTP_USER, pass: SMTP_PASS },
  })
  const from = { name: 'bestbuds', address: MAIL_FROM ?? SMTP_USER }
  return (message) => transport.sendMail({ from, ...message })
}
