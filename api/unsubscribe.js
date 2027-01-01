// The "stop these emails" link. Opening it only shows a button, because mail apps
// open links by themselves to scan them. Pressing it, or a mail app's own
// unsubscribe button, sends the POST that does it.
import { UUID } from './_bucket.js'
import { rpc } from './_rpc.js'

const tokenOf = (request) => {
  const token = new URL(request.url).searchParams.get('token') ?? ''
  return new RegExp(`^${UUID}$`).test(token) ? token : null
}

export async function GET(request) {
  const token = tokenOf(request)
  if (!token) return page('This link is incomplete. Try opening it from the email again.', 400)
  return page(
    `Stop getting emails from bestbuds?</p><form method="post" action="/api/unsubscribe?token=${token}"><button>Stop the emails</button></form><p>`,
  )
}

export async function POST(request) {
  const token = tokenOf(request)
  try {
    if (!token || !(await rpc('digest_unsubscribe', { p_token: token }))) {
      return page("This link doesn't work any more. You can turn emails off under Edit profile.", 404)
    }
  } catch (error) {
    console.error(error)
    return page('Something went wrong. Please try again.', 500)
  }
  return page('Done. You can turn emails back on under Edit profile.')
}

const page = (body, status = 200) =>
  new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Emails - bestbuds</title>
<style>body{margin:0;padding:48px 16px;background:#f3f7f4;color:#1e2b26;font:16px/1.5 'Avenir Next','Segoe UI',system-ui,sans-serif;text-align:center}button{padding:9px 16px;border:0;border-radius:8px;background:#1f6f54;color:#fff;font:inherit;cursor:pointer}a{color:#1b664d}</style></head>
<body><p>${body}</p><p><a href="/">Go to bestbuds</a></p></body></html>`,
    { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } },
  )
