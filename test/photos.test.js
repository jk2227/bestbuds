import { test, beforeEach, afterEach, mock } from 'node:test'
import assert from 'node:assert/strict'
import { GET } from '../api/avatar.js'
import { POST } from '../api/photos.js'

const ME = '00000000-0000-4000-8000-00000000000a'
const THEM = '00000000-0000-4000-8000-00000000000b'
const photo = (who) => `${who}/r2/11111111-1111-4111-8111-111111111111.jpg`
const KB = 1024

let posts, stored, requests, profile
beforeEach(() => {
  Object.assign(process.env, {
    VITE_SUPABASE_URL: 'https://db.test', VITE_SUPABASE_ANON_KEY: 'public',
    R2_ENDPOINT: 'https://r2.test', R2_BUCKET: 'photos', R2_ACCESS_KEY_ID: 'id', R2_SECRET_ACCESS_KEY: 'shh',
  })
  posts = []
  profile = { avatar_url: null }
  stored = 0
  requests = []
  mock.method(console, 'error', () => {})
  mock.method(globalThis, 'fetch', async (url, options = {}) => {
    requests.push({ url: String(url), ...options })
    const { host, pathname } = new URL(url)
    if (host === 'db.test') {
      if (options.headers.authorization !== 'Bearer good') return new Response('{}', { status: 401 })
      return Response.json(
        pathname === '/auth/v1/user' ? { id: ME } : pathname.endsWith('/profiles') ? [profile] : posts,
      )
    }
    if (options.method === 'DELETE') return new Response(null, { status: 204 })
    return new Response(`<Contents><Key>${photo(ME)}</Key><Size>${stored}</Size></Contents>`)
  })
})
afterEach(() => mock.restoreAll())

async function call(body, token = 'good') {
  const response = await POST(
    new Request('http://x/api/photos', {
      method: 'POST',
      headers: token ? { authorization: `Bearer ${token}` } : {},
      body: JSON.stringify(body),
    }),
  )
  return { status: response.status, text: await response.clone().text(), ...(await response.json()) }
}

test('nothing works signed out or with a bad token', async () => {
  for (const token of [null, 'bad']) {
    assert.equal((await call({ action: 'view', postIds: [ME] }, token)).status, 401)
    assert.equal((await call({ action: 'upload', files: [{ full: 1, small: 1 }] }, token)).status, 401)
    assert.equal((await call({ action: 'delete', paths: [photo(ME)] }, token)).status, 401)
    assert.equal((await call({ action: 'deleteAll' }, token)).status, 401)
  }
  assert.ok(!requests.some((r) => r.url.includes('r2.test')))
})

test('view only links photos in posts the database returns, asking as the caller', async () => {
  assert.deepEqual((await call({ action: 'view', postIds: [THEM] })).photos, {})
  posts = [{ photos: [photo(THEM), 'old/style.jpg', `../${photo(ME)}`] }]
  const { photos } = await call({ action: 'view', postIds: [THEM] })
  assert.deepEqual(Object.keys(photos), [photo(THEM)])
  assert.match(photos[photo(THEM)].small, /-small\.jpg\?.*X-Amz-Expires=7200/)
  assert.equal(requests.at(-1).headers.authorization, 'Bearer good')
  for (const postIds of ['x', [`${ME}),or(id.gt.0`], Array(51).fill(ME)]) {
    assert.equal((await call({ action: 'view', postIds })).status, 400)
  }
})

test('uploads go to your own folder, at the exact size asked for, within your space', async () => {
  const { uploads } = await call({ action: 'upload', files: [{ full: 400 * KB, small: 90 * KB }] })
  assert.ok(uploads[0].path.startsWith(`${ME}/r2/`))
  assert.match(uploads[0].full, /SignedHeaders=cache-control%3Bcontent-length%3Bcontent-type%3Bhost/)
  for (const files of [[], [{ full: 6000 * KB, small: 1 }], [{ full: 1.5, small: 1 }], [null], Array(11).fill({ full: 1, small: 1 })]) {
    assert.equal((await call({ action: 'upload', files })).status, 400)
  }
  stored = 400 * KB * KB
  assert.equal((await call({ action: 'upload', files: [{ full: 1, small: 1 }] })).status, 413)
})

test('you can only delete your own photos', async () => {
  for (const path of [photo(THEM), `${ME}/r2/../../${photo(THEM)}`, `${ME}/r2/`, 7]) {
    assert.equal((await call({ action: 'delete', paths: [path] })).status, 403)
  }
  assert.equal((await call({ action: 'delete', paths: [photo(ME)] })).status, 200)
  assert.equal(requests.filter((r) => r.method === 'DELETE').length, 2, 'both sizes')
})

test('deleting a post removes its photos only if the database let the caller delete it', async () => {
  const deleted = () => requests.filter((r) => r.method === 'DELETE' && r.url.includes('r2.test')).length
  assert.equal((await call({ action: 'deletePost', postId: THEM })).status, 404)
  assert.equal(deleted(), 0)
  posts = [{ photos: [photo(THEM), 'old/style.jpg'] }] // left on my profile by someone else
  assert.equal((await call({ action: 'deletePost', postId: THEM })).status, 200)
  assert.equal(deleted(), 2)
  const sent = requests.findLast((r) => r.url.includes('/rest/v1/posts'))
  assert.equal(sent.method, 'DELETE')
  assert.equal(sent.headers.authorization, 'Bearer good')
  assert.equal((await call({ action: 'deletePost', postId: 'x' })).status, 400)
})

test('unknown actions are refused and secrets never appear in replies', async () => {
  for (const action of ['nope', 'constructor', undefined]) assert.equal((await call({ action })).status, 400)
  posts = [{ photos: [photo(ME)] }]
  assert.ok(!(await call({ action: 'view', postIds: [ME] })).text.includes('shh'))
  delete process.env.R2_ENDPOINT
  const broken = await call({ action: 'view', postIds: [ME] })
  assert.equal(broken.status, 500)
  assert.match(broken.message, /try again/)
})

test('profile pictures: small, in your own folder, and only old ones are cleared', async () => {
  const { path, url } = await call({ action: 'avatar', size: 9 * KB })
  assert.match(path, new RegExp(`^${ME}/avatar/[0-9a-f-]{36}\\.jpg$`))
  assert.match(url, /content-length/)
  for (const size of [0, 201 * KB, '5', undefined]) {
    assert.equal((await call({ action: 'avatar', size })).status, 400)
  }
  const deleted = () => requests.filter((r) => r.method === 'DELETE').length
  profile.avatar_url = `/api/avatar?path=${photo(ME)}` // the one file the fake bucket lists
  await call({ action: 'tidyAvatars' })
  assert.equal(deleted(), 0, 'keeps the picture in use')
  profile.avatar_url = null
  await call({ action: 'tidyAvatars' })
  assert.equal(deleted(), 1)
  assert.equal((await call({ action: 'tidyAvatars' }, 'bad')).status, 401)
})

test('the avatar link only ever points at profile pictures', async () => {
  const get = (path) => GET(new Request(`http://x/api/avatar?path=${encodeURIComponent(path)}`))
  const good = await get(`${ME}/avatar/${THEM}.jpg`)
  assert.equal(good.status, 302)
  assert.ok(good.headers.get('location').startsWith(`https://r2.test/photos/${ME}/avatar/`))
  for (const path of [photo(ME), '', `${ME}/avatar/../r2/${THEM}.jpg`, `x${ME}/avatar/${THEM}.jpg`]) {
    assert.equal((await get(path)).status, 404, path)
  }
})
