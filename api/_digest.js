// Writes the digest email. Says who did what, but never quotes posts or comments.
import { WORDING } from '../src/lib/notifications.js'

const SHOWN = 10

const escapeHtml = (text) =>
  text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

export function writeDigest({ name, token, items }, site) {
  const known = items.filter((n) => Object.hasOwn(WORDING, n.kind))
  if (known.length === 0) return null
  const lines = known.slice(0, SHOWN).map((n) => ({
    text: `${n.actor_name} ${WORDING[n.kind](n)}`.replace(/\s+/g, ' '),
    url: n.post_id ? `${site}/posts/${n.post_id}` : `${site}/notifications`,
  }))
  const more = known.length - lines.length
  const moreLine = more > 0 ? `And ${more} more.` : ''
  const first = name.trim().split(/\s+/)[0]
  const unsubscribe = `${site}/api/unsubscribe?token=${token}`
  const others = known.length - 1

  const text = [
    `Hi ${first}, here's what you missed on bestbuds:`,
    '',
    ...lines.map((l) => `- ${l.text}\n  ${l.url}`),
    moreLine,
    '',
    `See everything: ${site}/notifications`,
    '',
    `You get this at most once a day, and only when you've missed something. Stop these emails: ${unsubscribe}`,
  ].join('\n')

  const html = `<!doctype html>
<html lang="en"><body style="margin:0;padding:24px 12px;background:#f3f7f4;color:#1e2b26;font:16px/1.5 'Avenir Next','Segoe UI',system-ui,sans-serif">
<div style="max-width:520px;margin:0 auto;padding:20px 24px;border:1px solid #d2dfd7;border-radius:12px;background:#fff">
<p style="margin:0 0 12px;color:#1f6f54;font-size:20px;font-weight:700">bestbuds</p>
<p style="margin:0 0 8px">Hi ${escapeHtml(first)}, here's what you missed:</p>
<ul style="margin:0 0 16px;padding-left:20px">
${lines.map((l) => `<li style="margin:6px 0"><a href="${l.url}" style="color:#1b664d">${escapeHtml(l.text)}</a></li>`).join('\n')}
</ul>
${moreLine && `<p style="margin:0 0 16px">${moreLine}</p>`}
<p style="margin:0 0 20px"><a href="${site}/notifications" style="display:inline-block;padding:9px 16px;border-radius:8px;background:#1f6f54;color:#fff;text-decoration:none">See everything</a></p>
<p style="margin:0;color:#5b6b64;font-size:13px">You get this at most once a day, and only when you've missed something. <a href="${unsubscribe}" style="color:#5b6b64">Stop these emails</a></p>
</div></body></html>`

  return {
    subject: lines[0].text + (others > 0 ? `, and ${others} more` : ''),
    text,
    html,
    headers: {
      'List-Unsubscribe': `<${unsubscribe}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  }
}
