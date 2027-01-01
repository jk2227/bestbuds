import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeDigest } from '../api/_digest.js'
import { GET } from '../api/digest.js'
import * as unsubscribe from '../api/unsubscribe.js'

const TOKEN = '11111111-1111-4111-8111-111111111111'
const item = (kind, actor_name, rest = {}) => ({ kind, actor_name, post_id: null, post_kind: null, post_author_name: null, ...rest })
const write = (items, name = 'Ann Lee') => writeDigest({ name, token: TOKEN, items }, 'https://x.test')

test('the digest says who did what, safely', () => {
  const mail = write([
    item('poke', '<b>Ben</b>\r\nBcc: all@x.test'),
    item('like', 'Cat', { post_id: TOKEN, post_kind: 'birthday' }),
    item('from_the_future', 'Dee'),
  ])
  assert.equal(mail.subject, '<b>Ben</b> Bcc: all@x.test poked you, and 1 more')
  assert.ok(!mail.html.includes('<b>Ben'))
  assert.match(mail.html, /Cat liked your birthday post/)
  assert.match(mail.text, new RegExp(`https://x.test/posts/${TOKEN}`))
  assert.match(mail.headers['List-Unsubscribe'], new RegExp(TOKEN))
  assert.equal(write([item('from_the_future', 'Dee')]), null)
  const many = write(Array.from({ length: 14 }, (_, i) => item('poke', `P${i}`)))
  assert.match(many.text, /And 4 more\./)
  assert.match(many.subject, /^P0 poked you, and 13 more$/)
})

test('only the scheduler can start the digest', async () => {
  const get = (authorization) => GET(new Request('http://x/api/digest', { headers: authorization ? { authorization } : {} }))
  delete process.env.CRON_SECRET
  assert.equal((await get('Bearer undefined')).status, 401)
  process.env.CRON_SECRET = 'right'
  for (const a of [null, 'right', 'Bearer wrong', 'Bearer ']) assert.equal((await get(a)).status, 401)
  assert.equal((await get('Bearer right')).status, 503, 'allowed, but email is not set up')
  delete process.env.CRON_SECRET
})

test('opening the unsubscribe link changes nothing by itself', async () => {
  const response = await unsubscribe.GET(new Request(`http://x/api/unsubscribe?token=${TOKEN}`))
  assert.match(await response.text(), /method="post"/)
  const bad = await unsubscribe.GET(new Request('http://x/api/unsubscribe?token="><script>'))
  assert.equal(bad.status, 400)
  assert.ok(!(await bad.text()).includes('<script>'))
})
