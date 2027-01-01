// Sends push notifications. The app calls this right after someone does something;
// the call says nothing about what, so it can't be used to make things up. The
// database answers who hasn't been told about what yet, and each thing only once.
import { sendNotification } from 'web-push'
import { lineFor } from './_digest.js'
import { getUserId, HttpError, supabase } from './_bucket.js'
import { rpc } from './_rpc.js'

const SEPARATELY = 3 // more than this at once arrive as a single notification

// Browsers choose the address we send to, so only their makers' services are allowed.
const SERVICES = [
  /^fcm\.googleapis\.com$/,
  /(^|\.)push\.services\.mozilla\.com$/,
  /(^|\.)push\.apple\.com$/,
  /(^|\.)notify\.windows\.com$/,
]

export async function POST(request) {
  const { CRON_SECRET, VITE_VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, SITE_URL } = process.env
  if (!CRON_SECRET || !VITE_VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) {
    return Response.json({ message: "Notifications aren't set up" }, { status: 503 })
  }
  const options = {
    TTL: 24 * 3600,
    timeout: 10_000,
    vapidDetails: {
      subject: SITE_URL?.startsWith('https:') ? SITE_URL : 'https://bestbuds-app.vercel.app',
      publicKey: VITE_VAPID_PUBLIC_KEY,
      privateKey: VAPID_PRIVATE_KEY,
    },
  }

  try {
    const authorization = request.headers.get('authorization')
    if (!authorization?.startsWith('Bearer ')) throw new HttpError(401, 'Not signed in')
    await getUserId(authorization)
    const body = await request.json().catch(() => ({}))
    const jobs = body?.test
      ? [{ devices: await ownDevices(authorization), messages: [TEST] }]
      : (await rpc('push_pending', { p_key: CRON_SECRET })).map((p) => ({
          devices: p.devices,
          messages: writeMessages(p.items),
        }))
    const sends = jobs.flatMap(({ devices, messages }) =>
      devices.flatMap((device) => messages.map((message) => send(device, message, options))),
    )
    const results = await Promise.all(sends)
    return Response.json({ sent: results.filter(Boolean).length, of: results.length })
  } catch (error) {
    if (error instanceof HttpError) {
      return Response.json({ message: error.message }, { status: error.status })
    }
    console.error(error)
    return Response.json({ message: "Couldn't send notifications" }, { status: 500 })
  }
}

const TEST = {
  body: 'It works! You’ll hear about pokes, comments and more here.',
  url: '/notifications',
  tag: 'test',
}

export function writeMessages(items) {
  const known = items.map((n) => ({ n, body: lineFor(n) })).filter((m) => m.body)
  if (known.length > SEPARATELY) {
    return [
      {
        body: `${known[0].body}, and ${known.length - 1} more`,
        url: '/notifications',
        tag: 'many',
      },
    ]
  }
  // The tag makes a repeat (like, unlike, like) replace the last one, not pile up.
  // A comment is always new, so each keeps its own.
  return known.reverse().map(({ n, body }) => ({
    body,
    url: n.post_id ? `/posts/${n.post_id}` : '/notifications',
    tag: [
      n.kind,
      n.actor_id,
      n.post_id,
      /comment$|reply|mention/.test(n.kind) && n.created_at,
    ].join(),
  }))
}

const ownDevices = async (authorization) =>
  (await supabase('/rest/v1/push_subscriptions?select=endpoint,p256dh,auth', authorization)).map(
    ({ endpoint, ...keys }) => ({ endpoint, keys }),
  )

export function isPushService(endpoint) {
  const url = URL.canParse(endpoint) ? new URL(endpoint) : null
  if (url?.protocol !== 'https:') return false
  if (process.env.PUSH_TEST_HOST && url.host === process.env.PUSH_TEST_HOST) return true
  return !url.port && SERVICES.some((service) => service.test(url.hostname))
}

async function send(device, message, options) {
  if (!isPushService(device.endpoint)) return forget(device)
  try {
    await sendNotification(device, JSON.stringify(message), options)
    return true
  } catch (error) {
    // The person turned it off in their browser, or the device is gone.
    if (error.statusCode === 404 || error.statusCode === 410) return forget(device)
    console.error('Push failed', new URL(device.endpoint).hostname, error.statusCode ?? error.code)
    return false
  }
}

async function forget({ endpoint }) {
  await rpc('push_forget', { p_key: process.env.CRON_SECRET, p_endpoint: endpoint }).catch(
    console.error,
  )
  return false
}
