// Fetches one photo the user picked in Google Photos. The browser can't do this
// itself: the download needs an Authorization header, and Google's image server
// doesn't allow that cross-origin. The token is passed through, never stored.

const SIZE = '=w1600-h1600'
const TIMEOUT_MS = 20_000

export async function POST(request) {
  const authorization = request.headers.get('authorization')
  if (!authorization?.startsWith('Bearer ')) return fail(401, 'Missing Google token')

  const { baseUrl } = await request.json().catch(() => ({}))
  if (!isGooglePhotoUrl(baseUrl)) return fail(400, 'Not a Google Photos address')

  let photo
  try {
    photo = await fetch(baseUrl + SIZE, {
      headers: { authorization },
      redirect: 'error', // never carry on to a host that wasn't checked
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch (error) {
    console.error('Google Photos download failed:', error.name)
    return fail(502, "Couldn't reach Google Photos")
  }

  const type = photo.headers.get('content-type') ?? ''
  if (!photo.ok || !type.startsWith('image/')) {
    console.error('Google Photos download failed:', photo.status, type)
    return fail(502, `Google Photos didn't return the photo (${photo.status})`)
  }
  return new Response(photo.body, {
    headers: {
      'content-type': type,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  })
}

function isGooglePhotoUrl(value) {
  if (typeof value !== 'string' || !URL.canParse(value)) return false
  const url = new URL(value)
  return url.origin === 'https://lh3.googleusercontent.com' && !url.username && !url.search && !url.hash
}

const fail = (status, message) => Response.json({ message }, { status })
