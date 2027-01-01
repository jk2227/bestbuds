import { test, beforeEach, afterEach, mock } from 'node:test'
import assert from 'node:assert/strict'
import { POST } from '../api/photos.js'

const ME = '00000000-0000-4000-8000-00000000000a'
const THEM = '00000000-0000-4000-8000-00000000000b'
const photo = (who) => `${who}/r2/11111111-1111-4111-8111-111111111111.jpg`
const KB = 1024

let posts, stored, requests
beforeEach(() => {
  Object.assign(process.env, {
    VITE_SUPABASE_URL: 'https://db.test', VITE_SUPABASE_ANON_KEY: 'public',
    R2_ENDPOINT: 'https://r2.test', R2_BUCKET: 'photos', R2_ACCESS_KEY_ID: 'id', R2_SECRET_ACCESS_KEY: 'shh',
  })
  posts = []
  stored = 0
  requests = []
  mock.method(console, 'error', () => {})
  mock.method(globalThis, 'fetch', async (url, options = {}) => {
    requests.push({ url: String(url), ...options })
    const { host, pathname } = new URL(url)
    if (host === 'db.test') {
      if (options.headers.authorization !== 'Bearer good') return new Response('{}', { status: 401 })
      return Response.json(pathname === '/auth/v1/user' ? { id: ME } : posts)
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

test('unknown actions are refused and secrets never appear in replies', async () => {
  for (const action of ['nope', 'constructor', undefined]) assert.equal((await call({ action })).status, 400)
  posts = [{ photos: [photo(ME)] }]
  assert.ok(!(await call({ action: 'view', postIds: [ME] })).text.includes('shh'))
  delete process.env.R2_ENDPOINT
  const broken = await call({ action: 'view', postIds: [ME] })
  assert.equal(broken.status, 500)
  assert.match(broken.message, /try again/)
})
