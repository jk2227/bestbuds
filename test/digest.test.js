import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { writeDigest } from '../api/_digest.js'
import { mailer, mailKey } from '../api/_mail.js'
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
  assert.equal(mail.html.match(/href=/g).length, 2, 'one link into bestbuds, one to stop')
  assert.match(mail.text, /https:\/\/x\.test\/notifications/)
  assert.match(mail.headers['List-Unsubscribe'], new RegExp(TOKEN))
  assert.equal(write([item('from_the_future', 'Dee')]), null)
  const many = write(Array.from({ length: 14 }, (_, i) => item('poke', `P${i}`)))
  assert.match(many.text, /- and 4 more/)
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

test('the Google script sends for the right key only, one person at a time', async () => {
  // Runs the real script with stand-ins for the Google services it uses.
  const sha = (text) => createHash('sha256').update(text).digest()
  const sent = []
  const source = (await readFile(new URL('../scripts/send-mail.gs', import.meta.url), 'utf8')).replace(
    'PASTE_MAIL_KEY_HASH', sha(mailKey('secret')).toString('hex'))
  const doPost = new Function('Utilities', 'MailApp', 'ContentService', `${source}; return doPost`)(
    { DigestAlgorithm: {}, Charset: {}, computeDigest: (_a, text) => [...new Int8Array(sha(text))] }, // signed bytes, like Google's
    { sendEmail: (mail) => { if (mail.to === 'full@x.test') throw new RangeError('quota'); sent.push(mail) } },
    { MimeType: {}, createTextOutput: (text) => ({ setMimeType: () => text }) },
  )
  let secret = 'secret'
  mock.method(globalThis, 'fetch', async (_url, { body }) => {
    assert.ok(!body.includes('"secret"'), 'CRON_SECRET itself is never sent')
    return new Response(doPost({ postData: { contents: body } }))
  })
  process.env.MAIL_SCRIPT_URL = 'https://script.test'
  const send = (to) => {
    process.env.CRON_SECRET = secret
    return mailer()({ to, subject: 'S', text: 'T', html: '<p>T</p>', headers: {} })
  }
  await send('ann@x.test')
  assert.deepEqual(sent, [{ to: 'ann@x.test', subject: 'S', body: 'T', htmlBody: '<p>T</p>', name: 'bestbuds' }])
  await assert.rejects(send('ann@x.test,ben@x.test'), /One recipient/)
  await assert.rejects(send('full@x.test'), /RangeError/)
  secret = 'other'
  await assert.rejects(send('ann@x.test'), /Not allowed/)
  mock.restoreAll()
  mock.method(globalThis, 'fetch', async () => new Response('<html>Sign in</html>'))
  await assert.rejects(send('ann@x.test'), /no answer \(200\)/)
  mock.restoreAll()
  assert.equal(sent.length, 1)
  for (const name of ['MAIL_SCRIPT_URL', 'CRON_SECRET']) delete process.env[name]
  assert.equal(mailer(), null)
})
