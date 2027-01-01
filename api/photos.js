// Hands out short-lived links to the private photo bucket (Cloudflare R2, or
// anything S3-compatible). The browser moves the files itself using those links,
// so photos never pass through here and the bucket's keys never leave the server.
//
// Each photo is two objects: "<user id>/r2/<random>.jpg" and a "-small" copy.
// Who may see a post is still decided by the database's row level security: this
// asks Supabase as the caller, and only signs photos in the posts it gets back.
import { AwsV4Signer } from 'aws4fetch'

const MAX_FILE = 5 * 1024 * 1024
const MAX_PHOTOS = 10
const MAX_POSTS = 50
// Per person. 25 people at the limit still fit in R2's free 10 GB.
const MAX_STORED = 400 * 1024 * 1024
const DELETE_BATCH = 200
const HOUR = 3600

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const PHOTO = new RegExp(`^(${UUID})/r2/${UUID}\\.jpg$`)
const isUuid = (value) => typeof value === 'string' && new RegExp(`^${UUID}$`).test(value)
const smallCopy = (path) => path.replace(/\.jpg$/, '-small.jpg')

class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

export async function POST(request) {
  try {
    const authorization = request.headers.get('authorization')
    if (!authorization?.startsWith('Bearer ')) throw new HttpError(401, 'Not signed in')
    const body = await request.json().catch(() => null)
    const action = Object.hasOwn(actions, body?.action) && actions[body.action]
    if (!action) throw new HttpError(400, 'Unknown action')
    return reply(200, await action(body, authorization))
  } catch (error) {
    if (error instanceof HttpError) return reply(error.status, { message: error.message })
    console.error(error)
    return reply(500, { message: 'Photo storage had a problem. Please try again.' })
  }
}

const reply = (status, data) =>
  Response.json(data, { status, headers: { 'cache-control': 'no-store' } })

const actions = {
  // { postIds } -> { photos: { path: { small, full } } }
  async view({ postIds }, authorization) {
    if (!Array.isArray(postIds) || postIds.length > MAX_POSTS || !postIds.every(isUuid)) {
      throw new HttpError(400, 'Bad post list')
    }
    if (!postIds.length) return { photos: {} }
    const posts = await supabase(`/rest/v1/posts?select=photos&id=in.(${postIds})`, authorization)
    // Links stay the same for an hour so browsers can cache the photos.
    const at = new Date(Math.floor(Date.now() / (HOUR * 1000)) * HOUR * 1000)
    const link = (path) => presign('GET', path, { expires: 2 * HOUR, at })
    const paths = posts.flatMap((p) => p.photos).filter((path) => PHOTO.test(path))
    const entries = paths.map(async (path) => [
      path,
      { small: await link(smallCopy(path)), full: await link(path) },
    ])
    return { photos: Object.fromEntries(await Promise.all(entries)) }
  },

  // { files: [{ full, small }] } in bytes -> { uploads: [{ path, full, small }] }
  async upload({ files }, authorization) {
    const validSize = (n) => Number.isInteger(n) && n > 0 && n <= MAX_FILE
    if (
      !Array.isArray(files) ||
      !files.length ||
      files.length > MAX_PHOTOS ||
      !files.every((f) => validSize(f?.full) && validSize(f?.small))
    ) {
      throw new HttpError(400, 'Bad photo list')
    }
    const userId = await getUserId(authorization)
    const adding = files.reduce((sum, f) => sum + f.full + f.small, 0)
    if ((await storedBytes(userId)) + adding > MAX_STORED) {
      throw new HttpError(413, "You've used all your photo space. Delete some posts to free some up.")
    }
    const uploads = files.map(async ({ full, small }) => {
      const path = `${userId}/r2/${crypto.randomUUID()}.jpg`
      return {
        path,
        full: await presign('PUT', path, { expires: 600, headers: uploadHeaders(full) }),
        small: await presign('PUT', smallCopy(path), {
          expires: 600,
          headers: uploadHeaders(small),
        }),
      }
    })
    return { uploads: await Promise.all(uploads) }
  },

  // { paths } -> {}
  async delete({ paths }, authorization) {
    if (!Array.isArray(paths) || paths.length > MAX_PHOTOS) throw new HttpError(400, 'Bad photo list')
    const userId = await getUserId(authorization)
    if (!paths.every((path) => typeof path === 'string' && PHOTO.exec(path)?.[1] === userId)) {
      throw new HttpError(403, 'Not your photos')
    }
    await Promise.all(paths.flatMap((path) => [path, smallCopy(path)]).map(remove))
    return {}
  },

  // Deletes a batch of everything the caller has stored. Repeat until done.
  async deleteAll(_body, authorization) {
    const { objects, next } = await list(await getUserId(authorization), { limit: DELETE_BATCH })
    for (let i = 0; i < objects.length; i += 25) {
      await Promise.all(objects.slice(i, i + 25).map((o) => remove(o.key)))
    }
    return { done: !next }
  },
}

// Signed along with the link, so it only works for a file of exactly this size.
const uploadHeaders = (size) => ({
  'cache-control': 'private, max-age=31536000, immutable',
  'content-length': String(size),
  'content-type': 'image/jpeg',
})

// Supabase, always as the caller ------------------------------------------------

async function supabase(path, authorization) {
  const response = await fetch(process.env.VITE_SUPABASE_URL + path, {
    headers: { authorization, apikey: process.env.VITE_SUPABASE_ANON_KEY },
  })
  if (response.status === 401 || response.status === 403) throw new HttpError(401, 'Not signed in')
  if (!response.ok) throw new Error(`Supabase ${response.status}`)
  return response.json()
}

async function getUserId(authorization) {
  const { id } = await supabase('/auth/v1/user', authorization)
  if (!isUuid(id)) throw new HttpError(401, 'Not signed in')
  return id
}

// Bucket --------------------------------------------------------------------------

async function presign(method, key, { expires, at = new Date(), headers = {}, query = {} }) {
  const url = new URL(`${process.env.R2_ENDPOINT}/${process.env.R2_BUCKET}/${key}`)
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value)
  url.searchParams.set('X-Amz-Expires', expires)
  const signer = new AwsV4Signer({
    method,
    url: url.href,
    headers,
    accessKeyId: process.env.R2_ACCESS_KEY_ID,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
    service: 's3',
    region: 'auto',
    datetime: at.toISOString().replace(/[:-]|\.\d{3}/g, ''),
    signQuery: true,
    allHeaders: true,
  })
  return (await signer.sign()).url.href
}

async function bucket(method, key, query) {
  const response = await fetch(await presign(method, key, { expires: 60, query }), { method })
  if (!response.ok) throw new Error(`Photo bucket ${method} ${response.status}`)
  return response.text()
}

const remove = (key) => bucket('DELETE', key)

async function list(userId, { limit = 1000, after } = {}) {
  const xml = await bucket('GET', '', {
    'list-type': '2',
    'max-keys': String(limit),
    prefix: `${userId}/r2/`,
    ...(after && { 'continuation-token': after }),
  })
  const objects = [...xml.matchAll(/<Contents>(.*?)<\/Contents>/gs)].map(([, item]) => ({
    key: /<Key>(.*?)<\/Key>/.exec(item)[1],
    size: Number(/<Size>(\d+)<\/Size>/.exec(item)[1]),
  }))
  return { objects, next: /<NextContinuationToken>(.*?)<\/NextContinuationToken>/.exec(xml)?.[1] }
}

async function storedBytes(userId) {
  let total = 0
  let after
  do {
    const page = await list(userId, { after })
    total += page.objects.reduce((sum, o) => sum + o.size, 0)
    after = page.next
  } while (after)
  return total
}
