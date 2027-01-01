import { supabase } from './supabase'

// New photos live in Cloudflare R2, reached through links from api/photos.js.
// Ones posted before that are still in Supabase storage; their paths lack "/r2/".
const OLD_BUCKET = 'post-photos'
const isOld = (path) => !path.includes('/r2/')

async function call(action, body) {
  const { data } = await supabase.auth.getSession()
  const response = await fetch('/api/photos', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${data.session?.access_token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ action, ...body }),
  })
  const result = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(result.message ?? `Photo storage error ${response.status}`)
  return result
}

async function old(query) {
  const { data, error } = await query
  if (error) throw error
  return data
}

// Returns a Map from photo path to { small, full } links.
export async function getPhotoLinks(posts) {
  const links = new Map()
  const oldPaths = posts.flatMap((p) => p.photos).filter(isOld)
  const postIds = posts.filter((p) => p.photos.some((path) => !isOld(path))).map((p) => p.id)
  const [signed, { photos }] = await Promise.all([
    oldPaths.length
      ? old(supabase.storage.from(OLD_BUCKET).createSignedUrls(oldPaths, 3600))
      : [],
    postIds.length ? call('view', { postIds }) : { photos: {} },
  ])
  for (const s of signed) {
    if (s.signedUrl) links.set(s.path, { small: s.signedUrl, full: s.signedUrl })
  }
  for (const [path, link] of Object.entries(photos)) links.set(path, link)
  return links
}

// Uploads [{ full, small }] blobs and returns their paths, or cleans up and throws.
export async function uploadPhotos(photos) {
  if (!photos.length) return []
  const { uploads } = await call('upload', {
    files: photos.map((p) => ({ full: p.full.size, small: p.small.size })),
  })
  const paths = uploads.map((u) => u.path)
  const results = await Promise.allSettled(
    uploads.flatMap((u, i) => [put(u.full, photos[i].full), put(u.small, photos[i].small)]),
  )
  if (results.some((r) => r.status === 'rejected')) {
    await removePhotos(paths)
    throw new Error("the photos didn't upload. Check your connection and try again.")
  }
  return paths
}

async function put(url, blob) {
  const response = await fetch(url, {
    method: 'PUT',
    // Part of the signed link, so these must match api/photos.js.
    headers: {
      'cache-control': 'private, max-age=31536000, immutable',
      'content-type': 'image/jpeg',
    },
    body: blob,
  })
  if (!response.ok) throw new Error(`Upload failed (${response.status})`)
}

// Uploads a profile picture and returns its path.
export async function uploadAvatar(blob) {
  const { path, url } = await call('avatar', { size: blob.size })
  await put(url, blob)
  return path
}

// Best effort: clears out pictures the person no longer uses.
export const tidyAvatars = () =>
  call('tidyAvatars').catch((error) => console.error('Could not remove old pictures', error))

// Deletes a post along with its photos, which may be someone else's.
export const deletePostWithPhotos = (postId) => call('deletePost', { postId })

export const hasNewPhotos = (post) => post.photos.some((path) => !isOld(path))

// Best effort: a leftover file can't be reached by anyone once its post is gone.
export async function removePhotos(paths) {
  const oldPaths = paths.filter(isOld)
  const newPaths = paths.filter((path) => !isOld(path))
  try {
    if (oldPaths.length) await old(supabase.storage.from(OLD_BUCKET).remove(oldPaths))
    if (newPaths.length) await call('delete', { paths: newPaths })
  } catch (error) {
    console.error('Could not remove photos', error)
  }
}

// Unlike removePhotos this throws, so account deletion can be tried again.
export async function removeAllPhotos(me) {
  const bucket = supabase.storage.from(OLD_BUCKET)
  for (;;) {
    const files = (await old(bucket.list(me, { limit: 100 }))).filter((f) => f.id)
    if (files.length === 0) break
    const removed = await old(bucket.remove(files.map((f) => `${me}/${f.name}`)))
    if (removed.length === 0) throw new Error("Your photos couldn't be removed.")
  }
  while (!(await call('deleteAll')).done);
}
