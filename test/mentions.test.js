import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mentionQuery, splitMentions } from '../src/lib/mentions.js'

test('splitMentions finds whole names only', () => {
  const names = ['Ann', 'Ann Lee', 'J. (Jay) Kim', '김지훈']
  const found = (text) => splitMentions(text, names).filter((p) => p.name).map((p) => p.name)
  assert.deepEqual(splitMentions('hi @Ann Lee!', names), ['hi ', { name: 'Ann Lee' }, '!'])
  assert.deepEqual(found('@Ann and @Ann Lee, @J. (Jay) Kim @김지훈'), ['Ann', 'Ann Lee', 'J. (Jay) Kim', '김지훈'])
  assert.deepEqual(found('@Anna me@Ann @ann Ann'), [], 'longer words, emails and plain names are not mentions')
  assert.deepEqual(splitMentions('@Ann', []), ['@Ann'])
  assert.deepEqual(splitMentions('<b>@Ann</b>', names), ['<b>', { name: 'Ann' }, '</b>'])
})

test('mentionQuery follows what is typed after an @', () => {
  const at = (text, names = ['Ann Lee']) => mentionQuery(text, text.length, names)
  assert.equal(at('hi @'), '')
  assert.equal(at('hi @Ann L'), 'ann l')
  assert.equal(at('@Ann Lee'), 'ann lee')
  assert.equal(at('@Ann Lee '), null, 'done once the name is complete')
  assert.equal(at('me@ann'), null)
  assert.equal(at('hi @ you'), null)
  assert.equal(at('hi'), null)
  assert.equal(mentionQuery('@an later', 3, []), 'an', 'only what is before the caret')
})
