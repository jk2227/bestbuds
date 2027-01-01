import { test, afterEach, mock } from 'node:test'
import assert from 'node:assert/strict'
import { POST } from '../api/google-photo.js'

const GOOD = 'https://lh3.googleusercontent.com/ppa/abc'
const post = (baseUrl, authorization = 'Bearer t') =>
  POST(
    new Request('http://localhost/api/google-photo', {
      method: 'POST',
      headers: authorization ? { authorization } : {},
      body: JSON.stringify({ baseUrl }),
    }),
  )
const google = (response) => mock.method(globalThis, 'fetch', async () => response)

mock.method(console, 'error', () => {})
afterEach(() => mock.restoreAll())

test('passes the token to Google and returns the image', async () => {
  const fetch = google(new Response('bytes', { headers: { 'content-type': 'image/jpeg' } }))
  const response = await post(GOOD)
  assert.equal(response.status, 200)
  assert.equal(await response.text(), 'bytes')
  const [url, options] = fetch.mock.calls[0].arguments
  assert.equal(url, `${GOOD}=w1600-h1600`)
  assert.equal(options.headers.authorization, 'Bearer t')
  assert.equal(options.redirect, 'error')
})

test('only ever contacts the Google Photos image server', async () => {
  const fetch = google(new Response('secret'))
  for (const url of [
    undefined, 42, 'nope', 'http://lh3.googleusercontent.com/a', 'https://evil.example/a',
    'https://lh3.googleusercontent.com.evil.example/a', 'https://lh3.googleusercontent.com@evil.example/a',
    'https://lh3.googleusercontent.com:8443/a', 'http://169.254.169.254/', 'https://lh3.googleusercontent.com/a?x=1',
  ]) {
    assert.equal((await post(url)).status, 400, String(url))
  }
  assert.equal((await post(GOOD, null)).status, 401)
  assert.equal(fetch.mock.callCount(), 0)
})

test('refuses non-images and reports Google errors', async () => {
  google(new Response('<html>', { headers: { 'content-type': 'text/html' } }))
  assert.equal((await post(GOOD)).status, 502)
  mock.restoreAll()
  mock.method(console, 'error', () => {})
  google(new Response('no', { status: 403 }))
  assert.equal((await post(GOOD)).status, 502)
})
