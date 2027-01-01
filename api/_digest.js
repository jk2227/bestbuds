// Writes the digest email. Says who did what, but never quotes posts or comments.
// Kept as plain as a note from a person: styled emails full of links are more
// likely to be taken for spam.
import { WORDING } from '../src/lib/notifications.js'

const SHOWN = 10

// One notification in words, or null for a kind this version doesn't know.
export const lineFor = (n) =>
  Object.hasOwn(WORDING, n.kind)
    ? `${n.actor_name} ${WORDING[n.kind](n)}`.replace(/\s+/g, ' ')
    : null

const escapeHtml = (text) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

export function writeDigest({ name, token, items }, site) {
  const known = items.map(lineFor).filter(Boolean)
  if (known.length === 0) return null
  const lines = known.slice(0, SHOWN)
  if (known.length > SHOWN) lines.push(`and ${known.length - SHOWN} more`)
  const others = known.length - 1

  const hello = `Hi ${name.trim().split(/\s+/)[0]},`
  const intro = 'Here is what you missed on bestbuds:'
  const why = 'You get this at most once a day, and only when you missed something.'
  const see = `${site}/notifications`
  const stop = `${site}/api/unsubscribe?token=${token}`

  const text = [
    hello,
    '',
    intro,
    '',
    ...lines.map((line) => `- ${line}`),
    '',
    `See it all: ${see}`,
    '',
    why,
    `Stop these emails: ${stop}`,
  ].join('\n')

  const html = `<p>${escapeHtml(hello)}</p>
<p>${intro}</p>
<ul>
${lines.map((line) => `<li>${escapeHtml(line)}</li>`).join('\n')}
</ul>
<p><a href="${see}">See it all on bestbuds</a></p>
<p>${why} <a href="${stop}">Stop these emails</a></p>`

  return {
    subject: lines[0] + (others > 0 ? `, and ${others} more` : ''),
    text,
    html,
    headers: {
      'List-Unsubscribe': `<${stop}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  }
}
