// Sends the browser to a profile picture in the private bucket. Images can't send
// a sign-in token, so like Google's own picture links these are protected by being
// unguessable, and only people signed in are ever given one.
import { HOUR, presign, thisHour, UUID } from './_bucket.js'

const AVATAR = new RegExp(`^${UUID}/avatar/${UUID}\\.jpg$`)

export async function GET(request) {
  const path = new URL(request.url).searchParams.get('path') ?? ''
  if (!AVATAR.test(path)) return new Response('Not found', { status: 404 })
  const location = await presign('GET', path, { expires: 2 * HOUR, at: thisHour() })
  return new Response(null, {
    status: 302,
    headers: { location, 'cache-control': `private, max-age=${HOUR}` },
  })
}
