// Hands out short-lived links to the private photo bucket (Cloudflare R2, or
// anything S3-compatible). The browser moves the files itself using those links,
// so photos never pass through here and the bucket's keys never leave the server.
//
// Each photo is two objects: "<user id>/r2/<random>.jpg" and a "-small" copy.
// Who may see a post is still decided by the database's row level security: this
// asks Supabase as the caller, and only signs photos in the posts it gets back.
import {
  getUserId,
  HOUR,
  HttpError,
  isUuid,
  list,
  presign,
  remove,
  storedBytes,
  supabase,
  thisHour,
  UUID,
} from './_bucket.js'

const MAX_FILE = 5 * 1024 * 1024
const MAX_AVATAR = 200 * 1024
const MAX_PHOTOS = 10
const MAX_POSTS = 50
// Per person. 25 people at the limit still fit in R2's free 10 GB.
const MAX_STORED = 400 * 1024 * 1024
const DELETE_BATCH = 200

const PHOTO = new RegExp(`^(${UUID})/r2/${UUID}\\.jpg$`)
const smallCopy = (path) => path.replace(/\.jpg$/, '-small.jpg')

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
    const at = thisHour()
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
    await checkSpace(userId, adding)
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

  // { size } in bytes -> { path, url } for a new profile picture
  async avatar({ size }, authorization) {
    if (!Number.isInteger(size) || size < 1 || size > MAX_AVATAR) {
      throw new HttpError(400, 'Bad picture')
    }
    const userId = await getUserId(authorization)
    await checkSpace(userId, size)
    const path = `${userId}/avatar/${crypto.randomUUID()}.jpg`
    return { path, url: await presign('PUT', path, { expires: 600, headers: uploadHeaders(size) }) }
  },

  // Deletes the caller's profile pictures except the one they use now.
  async tidyAvatars(_body, authorization) {
    const userId = await getUserId(authorization)
    const [profile] = await supabase(
      `/rest/v1/profiles?select=avatar_url&id=eq.${userId}`,
      authorization,
    )
    if (!profile) throw new HttpError(404, 'No profile')
    const { objects } = await list(`${userId}/avatar`)
    const unused = objects.filter((o) => !profile.avatar_url?.endsWith(o.key))
    await Promise.all(unused.map((o) => remove(o.key)))
    return {}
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

  // { postId } -> {}. Deletes the post as the caller, then its photos. The owner of
  // a profile can delete what others left there, so the photos may not be theirs:
  // getting the deleted row back from the database is what proves it was allowed.
  async deletePost({ postId }, authorization) {
    if (!isUuid(postId)) throw new HttpError(400, 'Bad post')
    const [post] = await supabase(`/rest/v1/posts?id=eq.${postId}&select=photos`, authorization, {
      method: 'DELETE',
      headers: { prefer: 'return=representation' },
    })
    if (!post) throw new HttpError(404, "This post is already gone, or isn't yours to delete")
    const paths = post.photos.filter((path) => PHOTO.test(path))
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

async function checkSpace(userId, adding) {
  if ((await storedBytes(userId)) + adding > MAX_STORED) {
    throw new HttpError(413, "You've used all your photo space. Delete some posts to free some up.")
  }
}

// Signed along with the link, so it only works for a file of exactly this size.
const uploadHeaders = (size) => ({
  'cache-control': 'private, max-age=31536000, immutable',
  'content-length': String(size),
  'content-type': 'image/jpeg',
})

