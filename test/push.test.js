import { mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { isPushService, POST, writeMessages } from '../api/push.js'

const item = (kind, actor_name, rest = {}) => ({ kind, actor_id: actor_name, actor_name, post_id: null, post_kind: null, post_author_name: null, created_at: '1', ...rest })

test('a few notifications arrive one by one, oldest first, and many as one', () => {
  const like = item('like', 'Ben', { post_id: 'p1', post_kind: 'post' })
  const [first, second] = writeMessages([item('poke', 'Cat'), like, item('from_the_future', 'Dee')])
  assert.equal(first.body, 'Ben liked your post')
  assert.equal(first.url, '/posts/p1')
  assert.deepEqual([second.body, second.url], ['Cat poked you', '/notifications'])
  assert.deepEqual(writeMessages([like])[0].tag, writeMessages([{ ...like, created_at: '2' }])[0].tag, 'liking again replaces')
  const comment = { ...like, kind: 'comment' }
  assert.notEqual(writeMessages([comment])[0].tag, writeMessages([{ ...comment, created_at: '2' }])[0].tag)
  const many = writeMessages(Array.from({ length: 5 }, (_, i) => item('poke', `P${i}`)))
  assert.deepEqual(many.map((m) => m.body), ['P0 poked you, and 4 more'])
  assert.deepEqual(writeMessages([item('from_the_future', 'Dee')]), [])
})

test('only ever sends to the real push services', () => {
  for (const ok of ['https://fcm.googleapis.com/fcm/send/x', 'https://web.push.apple.com/x', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://wns2-by3p.notify.windows.com/w/?token=x']) assert.ok(isPushService(ok), ok)
  for (const bad of ['http://fcm.googleapis.com/x', 'https://fcm.googleapis.com.evil.test/x', 'https://evilpush.apple.com/x', 'https://fcm.googleapis.com:8443/x', 'https://fcm.googleapis.com@evil.test/x', 'https://169.254.169.254/', 'https://localhost/x', 'nope', null]) {
    assert.ok(!isPushService(bad), String(bad))
  }
})

test('only signed-in people can trigger it', async () => {
  const post = (authorization) => POST(new Request('http://x/api/push', { method: 'POST', headers: authorization ? { authorization } : {}, body: '{}' }))
  assert.equal((await post('Bearer x')).status, 503, 'not set up')
  Object.assign(process.env, { CRON_SECRET: 's', VITE_VAPID_PUBLIC_KEY: 'p', VAPID_PRIVATE_KEY: 'k', VITE_SUPABASE_URL: 'https://db.test', VITE_SUPABASE_ANON_KEY: 'a' })
  const calls = []
  mock.method(globalThis, 'fetch', async (url) => (calls.push(String(url)), new Response('{}', { status: 401 })))
  assert.equal((await post()).status, 401)
  assert.equal((await post('Bearer forged')).status, 401)
  assert.ok(!calls.some((url) => url.includes('push_pending')))
  mock.restoreAll()
  for (const name of ['CRON_SECRET', 'VITE_VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY']) delete process.env[name]
})
