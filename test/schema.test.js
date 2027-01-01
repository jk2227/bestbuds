// Runs supabase/schema.sql in an in-process Postgres and checks the access rules.
import { test, after, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'

const ANN = '00000000-0000-4000-8000-00000000000a'
const BEN = '00000000-0000-4000-8000-00000000000b'
const CAT = '00000000-0000-4000-8000-00000000000c'
const read = (p) => readFile(new URL(p, import.meta.url), 'utf8')

let db

// Runs one statement as a signed-in user, or as anon when user is null.
function as(user, sql, params = []) {
  return db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claims', $1, true)`, [
      user ? JSON.stringify({ sub: user }) : '',
    ])
    await tx.exec(`set local role ${user ? 'authenticated' : 'anon'}`)
    return (await tx.query(sql, params)).rows
  })
}

const request = (from, to) =>
  as(from, 'insert into friendships (requester_id, addressee_id) values ($1, $2)', [from, to])
const accept = (who) => as(who, `update friendships set status = 'accepted' returning id`)
const befriend = async (a, b) => {
  await request(a, b)
  await accept(b)
}
const post = async (who, body = 'hi', photos = [], tags = []) =>
  (await as(who, 'select create_post($1, $2, $3) as id', [body, photos, tags]))[0].id
const visible = async (who) => (await as(who, 'select id from posts')).map((r) => r.id)

before(async () => {
  db = new PGlite()
  await db.exec(await read('./supabase-stubs.sql'))
  await db.exec(await read('../supabase/schema.sql'))
})

after(() => db.close())

beforeEach(async () => {
  await db.exec('delete from auth.users; delete from storage.objects;')
  for (const [id, name] of [[ANN, 'Ann'], [BEN, 'Ben'], [CAT, 'Cat']]) {
    await db.query('insert into auth.users values ($1, $2, $3)', [
      id, `${name}@example.com`, { full_name: name, avatar_url: 'https://evil.example/x.png' },
    ])
    await as(id, 'select ensure_profile()')
  }
})

test('ensure_profile is repeatable and ignores non-Google avatars', async () => {
  await as(ANN, 'select ensure_profile()')
  const rows = await as(BEN, 'select name, avatar_url from profiles order by name')
  assert.deepEqual(rows.map((r) => r.name), ['Ann', 'Ben', 'Cat'])
  assert.equal(rows[0].avatar_url, null)
})

test('signed-out visitors can read and call nothing', async () => {
  for (const t of ['profiles', 'friendships', 'posts', 'post_tags']) {
    await assert.rejects(as(null, `select * from ${t}`), /permission denied/)
  }
  await assert.rejects(as(null, 'select ensure_profile()'), /permission denied/)
  await assert.rejects(as(null, 'select my_friend_ids()'), /permission denied/)
})

test('posts are visible to friends only, and only while friends', async () => {
  const id = await post(ANN)
  assert.deepEqual(await visible(ANN), [id])
  assert.deepEqual(await visible(BEN), [])
  await request(ANN, BEN)
  assert.deepEqual(await visible(BEN), [], 'pending is not enough')
  await accept(BEN)
  assert.deepEqual(await visible(BEN), [id])
  assert.deepEqual(await visible(CAT), [])
  await as(BEN, 'delete from friendships')
  assert.deepEqual(await visible(BEN), [])
})

test('only the person asked can accept a request', async () => {
  await request(ANN, BEN)
  assert.equal((await accept(ANN)).length, 0)
  assert.equal((await accept(CAT)).length, 0)
  assert.equal((await accept(BEN)).length, 1)
})

test('requests cannot be forged, pre-accepted, duplicated or redirected', async () => {
  await assert.rejects(
    as(ANN, 'insert into friendships (requester_id, addressee_id) values ($1, $2)', [BEN, ANN]),
    /row-level security/)
  await assert.rejects(
    as(ANN, `insert into friendships (requester_id, addressee_id, status) values ($1, $2, 'accepted')`, [ANN, BEN]),
    /permission denied/)
  await assert.rejects(request(ANN, ANN), /check constraint/)
  await request(ANN, BEN)
  await assert.rejects(request(BEN, ANN), /duplicate key/)
  await assert.rejects(
    as(BEN, 'update friendships set requester_id = $1', [CAT]), /permission denied/)
  assert.deepEqual(await as(CAT, 'select * from friendships'), [])
})

test('only friends can be tagged, and a bad tag leaves no post', async () => {
  await befriend(ANN, BEN)
  const id = await post(ANN, 'hi', [], [BEN, BEN])
  assert.equal((await as(BEN, 'select * from post_tags')).length, 1)
  await assert.rejects(post(ANN, 'hi', [], [CAT]), /row-level security/)
  assert.deepEqual(await visible(ANN), [id])
  await assert.rejects(
    as(BEN, 'insert into post_tags values ($1, $2)', [id, ANN]), /row-level security/,
    "cannot tag in someone else's post")
})

test('a tagged person can remove their tag but not other tags', async () => {
  await befriend(ANN, BEN)
  await befriend(ANN, CAT)
  await post(ANN, 'hi', [], [BEN, CAT])
  const removed = await as(BEN, 'delete from post_tags returning user_id')
  assert.deepEqual(removed.map((r) => r.user_id), [BEN])
})

test('posts cannot be forged, edited, or deleted by others', async () => {
  await befriend(ANN, BEN)
  const id = await post(ANN)
  await assert.rejects(
    as(BEN, `insert into posts (author_id, body) values ($1, 'x')`, [ANN]), /row-level security/)
  assert.equal((await as(BEN, `update posts set body = 'x' returning id`)).length, 0)
  await assert.rejects(as(ANN, 'update posts set author_id = $1', [BEN]), /permission denied/)
  assert.equal((await as(BEN, 'delete from posts returning id')).length, 0)
  assert.deepEqual(await visible(ANN), [id])
  assert.equal((await as(ANN, 'delete from posts returning id')).length, 1)
})

test('empty posts are rejected; photo-only posts are fine', async () => {
  await assert.rejects(post(ANN, '   '), /check constraint/)
  await post(ANN, '', [`${ANN}/a.jpg`])
})

test('photos follow the visibility of their post', async () => {
  const path = `${ANN}/a.jpg`
  const upload = (who, name) =>
    as(who, `insert into storage.objects (bucket_id, name) values ('post-photos', $1)`, [name])
  const photos = async (who) => (await as(who, 'select name from storage.objects')).length

  await upload(ANN, path)
  await assert.rejects(upload(BEN, `${ANN}/b.jpg`), /row-level security/)
  await post(ANN, '', [path])
  assert.equal(await photos(BEN), 0)
  await befriend(ANN, BEN)
  assert.equal(await photos(BEN), 1)
  assert.equal(await photos(CAT), 0)
  await assert.rejects(post(CAT, 'mine now', [path]), /row-level security/)
  assert.equal((await as(BEN, 'delete from storage.objects returning id')).length, 0)
})

test('deleting a profile removes that person from bestbuds but keeps their login', async () => {
  await befriend(ANN, BEN)
  await post(ANN, 'mine', [], [BEN])
  const bens = await post(BEN, 'with ann', [], [ANN])
  assert.equal((await as(BEN, 'delete from profiles where id = $1 returning id', [ANN])).length, 0)
  assert.equal((await as(ANN, 'delete from profiles returning id')).length, 1)
  assert.deepEqual(await visible(BEN), [bens])
  assert.deepEqual(await as(BEN, 'select * from post_tags'), [])
  assert.deepEqual(await as(BEN, 'select * from friendships'), [])
  assert.equal((await db.query('select 1 from auth.users where id = $1', [ANN])).rows.length, 1)
})

test('the delete-account migration matches schema.sql', async () => {
  const policy = async () =>
    (await db.query(`select cmd, roles, qual from pg_policies where policyname = 'delete own profile'`)).rows
  const original = await policy()
  await db.exec('drop policy "delete own profile" on profiles; revoke delete on profiles from authenticated')
  await db.exec(await read('../supabase/2027-01-01-delete-account.sql'))
  assert.deepEqual(await policy(), original)
  assert.equal((await as(CAT, 'delete from profiles returning id')).length, 1)
})

test('likes and comments follow the visibility of the post', async () => {
  const id = await post(ANN)
  const like = (who, as_ = who) => as(who, 'insert into post_likes (post_id, user_id) values ($1, $2)', [id, as_])
  const comment = (who, body = 'nice', as_ = who) =>
    as(who, 'insert into post_comments (post_id, author_id, body) values ($1, $2, $3) returning id', [id, as_, body])

  await assert.rejects(like(BEN), /row-level security/, 'not friends yet')
  await assert.rejects(comment(BEN), /row-level security/)
  await befriend(ANN, BEN)
  await like(BEN)
  await comment(BEN)
  await like(ANN)
  await assert.rejects(like(BEN), /duplicate key/)
  await assert.rejects(like(BEN, CAT), /row-level security/)
  await assert.rejects(comment(BEN, 'x', ANN), /row-level security/)
  await assert.rejects(comment(BEN, '  '), /check constraint/)
  await assert.rejects(as(BEN, `update post_comments set body = 'x'`), /permission denied/)
  for (const t of ['post_likes', 'post_comments']) {
    assert.ok((await as(ANN, `select * from ${t}`)).length > 0)
    assert.deepEqual(await as(CAT, `select * from ${t}`), [])
    await assert.rejects(as(null, `select * from ${t}`), /permission denied/)
  }
})

test('comments are deleted by their writer or the post author; likes only by the liker', async () => {
  await befriend(ANN, BEN)
  await befriend(ANN, CAT)
  const id = await post(ANN)
  const comment = () =>
    as(BEN, `insert into post_comments (post_id, author_id, body) values ($1, $2, 'hi')`, [id, BEN])
  const remove = async (who, t) => (await as(who, `delete from ${t} returning post_id`)).length
  await comment()
  await as(BEN, 'insert into post_likes (post_id, user_id) values ($1, $2)', [id, BEN])
  assert.equal(await remove(CAT, 'post_comments'), 0)
  assert.equal(await remove(BEN, 'post_comments'), 1)
  await comment()
  assert.equal(await remove(ANN, 'post_comments'), 1)
  assert.equal(await remove(ANN, 'post_likes'), 0)
  await comment()
  await as(BEN, 'delete from profiles')
  assert.deepEqual(await as(ANN, 'select * from post_comments'), [])
  assert.deepEqual(await as(ANN, 'select * from post_likes'), [])
})

test('the newest migrations match schema.sql', async () => {
  const schema = await read('../supabase/schema.sql')
  // Paragraph by paragraph, since a later migration may replace a function in place.
  for (const name of ['social-features', 'friend-lists']) {
    const migration = await read(`../supabase/2027-01-01-${name}.sql`)
    const body = migration.split('\nbegin;\n')[1].split('\ncommit;')[0]
    for (const part of body.trim().split('\n\n')) {
      const sql = part.trim().replace('create or replace function', 'create function')
      assert.ok(schema.includes(sql), `${name}: ${sql.slice(0, 80)}`)
    }
  }
})

test('a status is a friends-only post that the profile points to', async () => {
  const set = (who, body) => as(who, 'select set_status($1)', [body])
  const current = async (viewer, who) =>
    (await as(viewer, `select p.body from profiles f join posts p on p.id = f.status_post_id where f.id = $1`, [who]))[0]?.body
  await befriend(ANN, BEN)
  await set(ANN, ' sleepy ')
  await set(ANN, 'awake')
  assert.equal(await current(BEN, ANN), 'awake')
  assert.equal(await current(CAT, ANN), undefined, 'not for strangers')
  assert.equal((await visible(BEN)).length, 2, 'both show in the feed')
  await set(ANN, '')
  assert.equal(await current(BEN, ANN), undefined)
  assert.equal((await visible(BEN)).length, 2, 'clearing keeps the posts')
  await set(ANN, 'again')
  await as(ANN, `delete from posts where body = 'again'`)
  assert.equal(await current(ANN, ANN), undefined, 'deleting the post clears it')
  await assert.rejects(set(ANN, 'x'.repeat(201)), /200 characters/)
  await assert.rejects(set(null, 'x'), /permission denied/)
  await assert.rejects(as(ANN, 'update profiles set status_post_id = null'), /permission denied/)
  await assert.rejects(as(ANN, `insert into posts (author_id, body, kind) values ($1, 'x', 'status')`, [ANN]), /permission denied/)
  await set(ANN, 'bye')
  assert.equal((await as(ANN, 'delete from profiles returning id')).length, 1)
})

test('pokes: friends only, one at a time, answered by poking back', async () => {
  const poke = (from, to) => as(from, 'select poke($1)', [to])
  const seen = async (who) => (await as(who, 'select from_id, to_id from pokes')).map((p) => `${p.from_id.at(-1)}>${p.to_id.at(-1)}`)
  await assert.rejects(poke(ANN, BEN), /row-level security/)
  await befriend(ANN, BEN)
  await poke(ANN, BEN)
  await poke(ANN, BEN)
  assert.deepEqual(await seen(BEN), ['a>b'])
  assert.deepEqual(await seen(CAT), [])
  assert.equal((await as(ANN, 'delete from pokes returning to_id')).length, 0, 'sender cannot reset it')
  await poke(BEN, ANN)
  assert.deepEqual(await seen(ANN), ['b>a'])
  assert.equal((await as(ANN, 'delete from pokes returning to_id')).length, 1)
  await assert.rejects(as(ANN, 'insert into pokes (from_id, to_id) values ($1, $2)', [BEN, ANN]), /row-level security/)
  await poke(BEN, ANN)
  await as(ANN, 'delete from friendships')
  assert.deepEqual(await seen(ANN), [], 'hidden after unfriending')
})

test('notifications cover what others did to you, and only you see them', async () => {
  const list = async (who) =>
    (await as(who, 'select * from list_notifications()')).map((n) => `${n.kind}:${n.actor_name}${n.unread ? '*' : ''}`).sort()
  await request(ANN, BEN)
  assert.deepEqual(await list(BEN), ['request:Ann*'])
  assert.deepEqual(await list(ANN), [])
  await accept(BEN)
  assert.deepEqual(await list(BEN), [], 'answered requests go away')
  assert.deepEqual(await list(ANN), ['accepted:Ben*'])

  const id = await post(ANN, 'hello', [], [BEN])
  for (const who of [ANN, BEN]) {
    await as(who, 'insert into post_likes (post_id, user_id) values ($1, $2)', [id, who])
    await as(who, `insert into post_comments (post_id, author_id, body) values ($1, $2, 'yo')`, [id, who])
  }
  await as(BEN, 'select poke($1)', [ANN])
  assert.deepEqual(await list(ANN), ['accepted:Ben*', 'comment:Ben*', 'like:Ben*', 'poke:Ben*'], 'not your own actions')
  assert.deepEqual(await list(BEN), ['tag:Ann*'])
  assert.deepEqual(await list(CAT), [])

  const newest = (await as(ANN, 'select max(created_at) as t from list_notifications()'))[0].t
  await db.query(`update pokes set created_at = now() + interval '1 second'`)
  await as(ANN, 'select mark_notifications_seen($1)', [newest])
  await as(BEN, 'delete from post_likes where user_id = $1', [BEN])
  const after = await list(ANN)
  assert.ok(after.includes('poke:Ben*'), 'newer than what was shown stays unread')
  assert.ok(!after.some((n) => n.startsWith('like')), 'an unlike takes its notification away')
  await as(ANN, `select mark_notifications_seen('2000-01-01')`)
  assert.ok((await list(ANN)).includes('accepted:Ben'), 'the marker never moves back')

  assert.deepEqual(await as(BEN, 'select * from notification_reads'), [])
  await assert.rejects(as(BEN, `insert into notification_reads values ($1, now())`, [ANN]), /permission denied/)
  await assert.rejects(as(BEN, 'update friendships set accepted_at = now()'), /permission denied/)
  await assert.rejects(as(null, 'select * from list_notifications()'), /permission denied/)
})

test('comment likes follow the comment, and tell its writer', async () => {
  await befriend(ANN, BEN)
  const id = await post(ANN)
  const comment = (await as(BEN, `insert into post_comments (post_id, author_id, body) values ($1, $2, 'yo') returning id`, [id, BEN]))[0].id
  const like = (who, as_ = who) => as(who, 'insert into comment_likes (comment_id, user_id) values ($1, $2)', [comment, as_])
  const kinds = async (who) => (await as(who, 'select kind, excerpt from list_notifications()')).map((n) => `${n.kind}:${n.excerpt}`)
  await assert.rejects(like(CAT), /row-level security/)
  await assert.rejects(like(ANN, BEN), /row-level security/)
  await assert.rejects(as(null, 'select * from comment_likes'), /permission denied/)
  await like(ANN)
  await like(BEN)
  await assert.rejects(like(ANN), /duplicate key/)
  assert.deepEqual(await as(CAT, 'select * from comment_likes'), [])
  assert.deepEqual(await kinds(BEN), ['comment_like:yo'], 'your own like does not notify you')
  assert.equal((await as(ANN, 'delete from comment_likes returning user_id')).length, 1, 'only your own')
  assert.deepEqual(await kinds(BEN), [])
  await as(ANN, 'delete from post_comments')
  assert.equal((await db.query('select 1 from comment_likes')).rows.length, 0)
})

test('friend lists are for the person and their friends, without pending requests', async () => {
  const list = async (viewer, who) =>
    (await as(viewer, 'select name from friends_of($1)', [who])).map((p) => p.name)
  await befriend(ANN, BEN)
  await request(CAT, ANN)
  assert.deepEqual(await list(ANN, ANN), ['Ben'], 'a pending request is not listed')
  assert.deepEqual(await list(CAT, ANN), [], 'not for someone still waiting')
  await accept(ANN)
  assert.deepEqual(await list(ANN, ANN), ['Ben', 'Cat'])
  assert.deepEqual(await list(BEN, ANN), ['Ben', 'Cat'], "a friend's friends")
  assert.deepEqual(await list(BEN, CAT), [], 'not two steps away')
  await as(BEN, 'delete from friendships where $1 in (requester_id, addressee_id)', [BEN])
  assert.deepEqual(await list(BEN, ANN), [], 'gone after unfriending')
  await assert.rejects(list(null, ANN), /permission denied/)
})

test('people edit their own name and picture, and only with pictures they own', async () => {
  const update = async (who, name, avatar = null) =>
    (await as(who, 'select name, avatar_url from update_profile($1, $2)', [name, avatar]))[0]
  const pic = (who) => `${who}/avatar/11111111-1111-4111-8111-111111111111.jpg`
  assert.deepEqual(await update(ANN, '  Annie '), { name: 'Annie', avatar_url: null })
  assert.equal((await update(ANN, 'Annie', pic(ANN))).avatar_url, `/api/avatar?path=${pic(ANN)}`)
  assert.equal((await update(ANN, 'Ann')).avatar_url, `/api/avatar?path=${pic(ANN)}`, 'null keeps it')
  for (const bad of [pic(BEN), 'https://evil.example/x.png', `${pic(ANN)}&x=1`, `${ANN}/avatar/../x.jpg`]) {
    await assert.rejects(update(ANN, 'Ann', bad), /can't be used/)
  }
  assert.equal((await update(ANN, 'Ann', 'google')).avatar_url, null, 'her Google picture is not from Google')
  await assert.rejects(update(ANN, '   '), /check constraint/)
  await assert.rejects(update(ANN, 'x'.repeat(81)), /check constraint/)
  await assert.rejects(as(ANN, `update profiles set name = 'x'`), /permission denied/)
  await as(ANN, 'select ensure_profile()')
  assert.equal((await as(BEN, 'select name from profiles where id = $1', [ANN]))[0].name, 'Ann')
})

test('birthdays are for friends, and must be real dates', async () => {
  const add = (who, month, day, as_ = who) =>
    as(who, 'insert into birthdays (user_id, month, day) values ($1, $2, $3)', [as_, month, day])
  await add(ANN, 2, 29)
  for (const [m, d] of [[2, 30], [4, 31], [13, 1], [1, 0]]) await assert.rejects(add(BEN, m, d), /check constraint/)
  await assert.rejects(add(BEN, 1, 1, CAT), /row-level security/)
  const seen = async (who) => (await as(who, 'select * from birthdays')).length
  assert.equal(await seen(BEN), 0)
  await befriend(ANN, BEN)
  assert.equal(await seen(BEN), 1)
  assert.equal((await as(BEN, 'update birthdays set day = 1 returning day')).length, 0)
  assert.equal((await as(ANN, 'update birthdays set month = 3, day = 1 returning day')).length, 1)
})

test('poke streaks count back-and-forth pokes only', async () => {
  const poke = (from, to) => as(from, 'select poke($1)', [to])
  const streak = async (who) => (await as(who, 'select count from poke_streaks'))[0]?.count
  await befriend(ANN, BEN)
  await poke(ANN, BEN)
  await poke(ANN, BEN)
  assert.equal(await streak(ANN), 1, 'poking again before an answer does nothing')
  await poke(BEN, ANN)
  await poke(ANN, BEN)
  assert.equal(await streak(BEN), 3)
  assert.equal(await streak(CAT), undefined)
  await as(BEN, 'delete from pokes')
  await poke(ANN, BEN)
  assert.equal(await streak(ANN), 1, 'twice in a row starts over')
  await poke(BEN, ANN)
  await db.query(`update poke_streaks set last_at = now() - interval '8 days'`)
  await poke(ANN, BEN)
  assert.equal(await streak(ANN), 1, 'so does a long gap')
  await assert.rejects(as(ANN, 'update poke_streaks set count = 99'), /permission denied/)
})

test('polls: whoever sees the post has one changeable vote', async () => {
  const create = async (who, q, options) => (await as(who, 'select create_poll($1, $2) as id', [q, options]))[0].id
  const vote = (who, option) => as(who, 'select vote($1)', [option])
  for (const bad of [['one'], Array(7).fill('x'), null]) await assert.rejects(create(ANN, 'q', bad), /2 to 6/)
  await assert.rejects(create(ANN, 'q', ['a', ' ']), /check constraint/)
  await assert.rejects(create(ANN, '  ', ['a', 'b']), /check constraint/)
  const id = await create(ANN, 'Where to?', [' Tacos', 'Ramen'])
  const options = await as(ANN, 'select id, label from poll_options where post_id = $1 order by position', [id])
  assert.deepEqual(options.map((o) => o.label), ['Tacos', 'Ramen'])
  await assert.rejects(vote(BEN, options[0].id), /isn't available/)
  await befriend(ANN, BEN)
  await vote(BEN, options[0].id)
  await vote(BEN, options[1].id)
  await vote(ANN, options[1].id)
  const votes = await as(ANN, 'select option_id from poll_votes')
  assert.deepEqual(votes.map((v) => v.option_id), [options[1].id, options[1].id])
  assert.deepEqual(await as(CAT, 'select * from poll_votes'), [])
  assert.deepEqual(await as(CAT, 'select * from poll_options'), [])
  await assert.rejects(as(BEN, 'insert into poll_votes (post_id, user_id, option_id) values ($1, $2, $3)', [id, CAT, options[0].id]), /row-level security/)
  const other = await create(BEN, 'Other?', ['x', 'y'])
  await assert.rejects(as(ANN, 'insert into poll_votes (post_id, user_id, option_id) values ($1, $2, $3)', [other, ANN, options[0].id]), /foreign key/)
  assert.equal((await as(BEN, 'delete from poll_votes returning user_id')).length, 1)
  assert.equal((await as(ANN, `update posts set body = 'x' where id = $1 returning id`, [id])).length, 0, 'questions cannot change')
  await assert.rejects(as(ANN, `insert into posts (author_id, body, kind) values ($1, 'x', 'poll')`, [ANN]), /permission denied/)
})

test('authors edit the text of posts and statuses, and it is marked', async () => {
  const id = await post(ANN, 'helo')
  const edit = (who, body, post = id) => as(who, 'update posts set body = $1 where id = $2 returning edited_at', [body, post])
  await befriend(ANN, BEN)
  assert.equal((await edit(BEN, 'hacked')).length, 0)
  assert.equal((await edit(ANN, 'helo'))[0].edited_at, null, 'saving without changes is not an edit')
  assert.ok((await edit(ANN, 'hello'))[0].edited_at)
  await assert.rejects(edit(ANN, ' '), /check constraint/)
  await assert.rejects(as(ANN, `update posts set photos = '{}'`), /permission denied/)
  await as(ANN, `select set_status('hi')`)
  const status = (await as(ANN, `select id from posts where kind = 'status'`))[0].id
  await assert.rejects(edit(ANN, 'x'.repeat(201), status), /1 to 200/)
})

test('people hear about comments after theirs on posts by others', async () => {
  await befriend(ANN, BEN)
  await befriend(ANN, CAT)
  const id = await post(ANN)
  const comment = async (who, body) => {
    await as(who, 'insert into post_comments (post_id, author_id, body) values ($1, $2, $3)', [id, who, body])
  }
  const replies = async (who) =>
    (await as(who, `select actor_name, post_author_name, excerpt from list_notifications() where kind = 'reply'`))
      .map((n) => `${n.actor_name}/${n.post_author_name}/${n.excerpt}`).sort()
  await comment(CAT, 'before')
  await comment(BEN, 'mine')
  assert.deepEqual(await replies(BEN), [], 'earlier comments do not count')
  await comment(CAT, 'after')
  await comment(ANN, 'author')
  assert.deepEqual(await replies(BEN), ['Ann/null/author', 'Cat/Ann/after'])
  assert.deepEqual(await replies(ANN), [], 'the post author gets the usual comment notice instead')
})

test("posts on a profile are for its owner's friends, and either person can delete them", async () => {
  const leave = async (who, wall, photos = []) =>
    (await as(who, `insert into posts (author_id, wall_id, body, photos) values ($1, $2, 'hi', $3) returning id`, [who, wall, photos]))[0].id
  const DEE = '00000000-0000-4000-8000-00000000000d'
  await db.query(`insert into auth.users values ($1, 'dee@example.com', '{"full_name":"Dee"}')`, [DEE])
  await as(DEE, 'select ensure_profile()')
  await assert.rejects(leave(BEN, ANN), /row-level security/, 'friends only')
  await befriend(ANN, BEN) // Cat is Ann's friend, Dee is only Ben's
  await befriend(ANN, CAT)
  await befriend(BEN, DEE)
  await assert.rejects(leave(BEN, BEN), /row-level security/, 'your own profile takes ordinary posts')
  const id = await leave(BEN, ANN)
  for (const who of [ANN, BEN, CAT]) assert.deepEqual(await visible(who), [id])
  assert.deepEqual(await visible(DEE), [], "not the writer's other friends")
  await assert.rejects(as(BEN, 'insert into post_tags (post_id, user_id) values ($1, $2)', [id, DEE]), /row-level security/)
  await assert.rejects(as(BEN, 'update posts set wall_id = null'), /permission denied/)
  assert.equal((await as(ANN, `update posts set body = 'x' returning id`)).length, 0, 'the owner cannot rewrite it')

  const comment = (who) => as(who, `insert into post_comments (post_id, author_id, body) values ($1, $2, 'yo')`, [id, who])
  await comment(ANN)
  await comment(CAT)
  const kinds = async (who) =>
    (await as(who, 'select kind, actor_name from list_notifications()')).map((n) => `${n.kind}:${n.actor_name}`).filter((k) => !k.startsWith('accepted')).sort()
  assert.deepEqual(await kinds(ANN), ['wall:Ben', 'wall_comment:Cat'], 'told once about each')
  assert.deepEqual(await kinds(BEN), ['comment:Ann', 'comment:Cat'])
  assert.equal((await as(ANN, 'delete from post_comments where author_id = $1 returning id', [CAT])).length, 1)

  await as(BEN, 'delete from friendships where $1 in (requester_id, addressee_id)', [ANN])
  assert.deepEqual(await visible(BEN), [id], 'the writer keeps seeing their own')
  assert.deepEqual(await visible(ANN), [id])
  assert.equal((await as(CAT, 'delete from posts returning id')).length, 0)
  assert.equal((await as(ANN, 'delete from posts returning id')).length, 1)
})

test('polls can take several votes each, and choices from friends', async () => {
  const create = async (who, multiple, open) =>
    (await as(who, `select create_poll('q', '{a,b}', $1, $2) as id`, [multiple, open]))[0].id
  const add = async (who, poll, label) => (await as(who, 'select add_poll_option($1, $2) as id', [poll, label]))[0].id
  const options = async (poll) => (await db.query('select id, label from poll_options where post_id = $1 order by position', [poll])).rows
  const votes = async (poll, who) => (await db.query('select 1 from poll_votes where post_id = $1 and user_id = $2', [poll, who])).rows.length
  await befriend(ANN, BEN)
  const many = await create(ANN, true, true)
  const one = await create(ANN, false, false)

  const extra = await add(BEN, many, ' c ')
  for (const o of await options(many)) await as(BEN, 'select vote($1)', [o.id])
  await as(BEN, 'select vote($1)', [extra])
  assert.equal(await votes(many, BEN), 3, 'voting twice for a choice counts once')
  for (const o of await options(one)) {
    await as(BEN, 'insert into poll_votes (post_id, user_id, option_id) values ($1, $2, $3)', [one, BEN, o.id])
  }
  assert.equal(await votes(one, BEN), 1, 'pick-one holds even when writing votes directly')

  await assert.rejects(add(BEN, many, 'C'), /already one/)
  await assert.rejects(add(BEN, one, 'x'), /row-level security/, 'a closed poll')
  await add(ANN, one, 'x') // its author still can
  await assert.rejects(add(CAT, many, 'x'), /row-level security/, 'a poll Cat cannot see')
  await assert.rejects(as(BEN, `insert into poll_options (post_id, position, label, added_by) values ($1, 9, 'x', $2)`, [many, ANN]), /row-level security/)
  const plain = await post(ANN)
  await assert.rejects(add(ANN, plain, 'x'), /row-level security/, 'not a poll')
  for (const label of 'defghij') await add(BEN, many, label)
  await assert.rejects(add(BEN, many, 'k'), /up to 10/)

  const remove = async (who, label) => (await as(who, 'delete from poll_options where post_id = $1 and label = $2 returning id', [many, label])).length
  assert.equal(await remove(ANN, 'a'), 0, 'original choices stay')
  assert.equal(await remove(BEN, 'c'), 1)
  assert.equal(await votes(many, BEN), 2, 'its votes go with it')
  assert.equal(await remove(ANN, 'd'), 1, "the poll's author can remove what friends added")
  await add(BEN, many, 'again') // a freed place can be used
  await as(BEN, 'delete from profiles')
  assert.deepEqual((await options(many)).map((o) => o.label), ['a', 'b'])
})

test('comments can mention people who can already see the post, and nobody else', async () => {
  const DEE = '00000000-0000-4000-8000-00000000000d'
  await db.query(`insert into auth.users values ($1, 'dee@example.com', '{"full_name":"Dee"}')`, [DEE])
  await as(DEE, 'select ensure_profile()')
  await befriend(ANN, BEN) // Dee is only Ben's friend
  await befriend(ANN, CAT)
  await befriend(BEN, DEE)
  const id = await post(ANN)
  const can = async (who) => (await as(who, 'select name from mentionable($1)', [id])).map((p) => p.name)
  const comment = (who, body, mentions) => as(who, 'select add_comment($1, $2, $3)', [id, body, mentions])
  const kinds = async (who) =>
    (await as(who, 'select kind, actor_name from list_notifications()')).map((n) => `${n.kind}:${n.actor_name}`).filter((k) => !k.startsWith('accepted')).sort()

  assert.deepEqual(await can(ANN), ['Ben', 'Cat'])
  assert.deepEqual(await can(BEN), ['Ann'], 'Cat can see it, but Ben does not know Cat')
  assert.deepEqual(await can(DEE), [], 'Dee cannot see the post')
  await assert.rejects(comment(BEN, 'hey @Dee', [DEE]), /row-level security/)
  await assert.rejects(comment(BEN, 'hey @Cat', [CAT]), /row-level security/)
  assert.deepEqual(await as(ANN, 'select * from post_comments'), [], 'a refused mention leaves no comment')

  await comment(CAT, 'hi', [])
  assert.deepEqual(await can(BEN), ['Ann', 'Cat'], 'Cat has joined the conversation')
  await comment(BEN, 'hey @Cat and @Ann', [CAT, ANN])
  assert.deepEqual(await kinds(CAT), ['mention:Ben'], 'not also as a reply')
  assert.deepEqual(await kinds(ANN), ['comment:Cat', 'mention:Ben'], 'nor as a comment')
  assert.deepEqual(await as(DEE, 'select * from comment_mentions'), [])
  const own = (await db.query(`select id from post_comments where author_id = $1`, [CAT])).rows[0].id
  await assert.rejects(as(BEN, `insert into comment_mentions values ($1, $2, 'Ann')`, [own, ANN]), /row-level security/, "not in someone else's comment")
  await assert.rejects(as(null, 'select * from mentionable($1)', [id]), /permission denied/)

  const wall = (await as(BEN, `insert into posts (author_id, wall_id, body) values ($1, $2, 'hi') returning id`, [BEN, ANN]))[0].id
  const onWall = async (who) => (await as(who, 'select name from mentionable($1)', [wall])).map((p) => p.name)
  assert.deepEqual(await onWall(BEN), ['Ann'], "not Dee, who can't see Ann's profile")
  assert.deepEqual(await onWall(CAT), ['Ann', 'Ben'])
})

test('mentionable uses the same audience as the posts policy', async () => {
  await befriend(ANN, BEN)
  await post(ANN, 'x', [], [BEN])
  await as(ANN, 'delete from friendships') // Ben now sees it only through the tag
  const id = (await visible(BEN))[0]
  assert.deepEqual((await as(BEN, 'select name from mentionable($1)', [id])).map((p) => p.name), ['Ann'])
  await as(BEN, 'delete from post_tags')
  assert.deepEqual(await visible(BEN), [])
  assert.deepEqual(await as(BEN, 'select * from mentionable($1)', [id]), [])
})

test('adding a birthday makes a post for friends that follows the birthday', async () => {
  const posts = async (who) => (await as(who, `select body, edited_at from posts where kind = 'birthday'`))
  await befriend(ANN, BEN)
  await as(ANN, 'insert into birthdays (user_id, month, day) values ($1, 2, 29)', [ANN])
  assert.deepEqual(await posts(BEN), [{ body: 'February 29', edited_at: null }])
  assert.deepEqual(await posts(CAT), [])
  await as(ANN, 'update birthdays set month = 3, day = 4')
  assert.deepEqual(await posts(BEN), [{ body: 'March 4', edited_at: null }], 'one post, kept up to date')
  assert.equal((await as(ANN, `update posts set body = 'x' where kind = 'birthday' returning id`)).length, 0)
  await as(ANN, 'delete from birthdays')
  assert.deepEqual(await posts(ANN), [])
  await as(ANN, 'insert into birthdays (user_id, month, day) values ($1, 3, 4)', [ANN])
  await as(ANN, `delete from posts where kind = 'birthday'`)
  assert.equal((await as(BEN, 'select * from birthdays')).length, 1, 'the post can go while the birthday stays')
  await assert.rejects(as(ANN, `insert into posts (author_id, body, kind) values ($1, 'x', 'birthday')`, [ANN]), /permission denied/)
  await as(ANN, 'update birthdays set day = 5')
  assert.equal((await as(ANN, 'delete from profiles returning id')).length, 1)
})

test('the digest holds exactly what each person would see as unread, and needs its key', async () => {
  const key = 'a-long-random-key'
  await db.query(`insert into digest_key (key_hash) values (encode(sha256($1::text::bytea), 'hex')) on conflict do nothing`, [key])
  const pending = async () =>
    Object.fromEntries((await as(null, 'select * from digest_pending($1)', [key])).map((r) => [r.name, r]))
  const kinds = (row) => row?.items.map((i) => `${i.kind}:${i.actor_name}`).sort()
  const unread = async (who) =>
    (await as(who, 'select kind, actor_name, unread from list_notifications()')).filter((n) => n.unread).map((n) => `${n.kind}:${n.actor_name}`).sort()

  for (const k of ['wrong', '', null]) await assert.rejects(as(null, 'select * from digest_pending($1)', [k]), /Not allowed/)
  await assert.rejects(as(ANN, 'select * from digest_pending($1)', [key]), /permission denied/)
  for (const t of ['digest_key', 'digest_settings']) await assert.rejects(as(null, `select * from ${t}`), /permission denied/)
  await assert.rejects(as(ANN, 'select token from digest_settings'), /permission denied/)

  await befriend(ANN, BEN)
  await befriend(ANN, CAT)
  const id = await post(ANN)
  const comment = (who, mentions = []) => as(who, `select add_comment($1, 'hi', $2)`, [id, mentions])
  await comment(BEN)
  await comment(CAT, [BEN])
  await as(ANN, 'select poke($1)', [BEN])
  await as(CAT, 'insert into post_likes (post_id, user_id) values ($1, $2)', [id, CAT])
  let all = await pending()
  for (const [name, who] of [['Ann', ANN], ['Ben', BEN], ['Cat', CAT]]) assert.deepEqual(kinds(all[name]) ?? [], await unread(who), name)
  assert.deepEqual(kinds(all.Ben), ['mention:Cat', 'poke:Ann'])
  assert.equal(all.Ben.email, 'Ben@example.com')

  await as(ANN, 'delete from friendships where $1 in (requester_id, addressee_id)', [BEN])
  all = await pending()
  assert.deepEqual(await unread(BEN), [], 'Ben can no longer see any of it')
  assert.equal(all.Ben, undefined, 'so the email must not tell him either')

  await as(null, 'select digest_sent($1, $2, $3)', [key, ANN, all.Ann.up_to])
  assert.equal((await pending()).Ann, undefined, 'not again the same day')
  await db.query(`update digest_settings set last_sent_at = last_sent_at - interval '1 day'`)
  assert.ok((await pending()).Ann)
  await db.query('update digest_settings set last_sent_at = null')
  await as(ANN, 'select mark_notifications_seen(now())')
  assert.equal((await pending()).Ann, undefined, 'nothing when everything has been read')

  await as(ANN, `select add_comment($1, 'hey', '{}')`, [id])
  assert.deepEqual(kinds((await pending()).Cat), ['reply:Ann'])
  const { token } = (await db.query('select token from digest_settings where user_id = $1', [CAT])).rows[0]
  assert.equal((await as(null, 'select digest_unsubscribe($1) as ok', [token]))[0].ok, true)
  assert.equal((await as(null, 'select digest_unsubscribe($1) as ok', [ANN]))[0].ok, false)
  assert.equal((await pending()).Cat, undefined)
  await as(CAT, 'insert into digest_settings (user_id, enabled) values ($1, true) on conflict (user_id) do update set user_id = excluded.user_id, enabled = excluded.enabled', [CAT])
  assert.ok((await pending()).Cat, 'and back on')
  assert.equal((await as(BEN, 'update digest_settings set enabled = false returning user_id')).length, 1, 'only your own')
  await db.query('update auth.users set email_confirmed_at = null where id = $1', [CAT])
  assert.equal((await pending()).Cat, undefined, 'unconfirmed addresses are left alone')
  await db.query(`insert into auth.users (id, email) values ('00000000-0000-4000-8000-0000000000ff', 'other-app@example.com')`)
  assert.ok(!JSON.stringify(await pending()).includes('other-app'), "never another app's users")
})

test('push hands each notification out once, to the right devices, and only with the key', async () => {
  const key = 'a-long-random-key'
  await db.query(`insert into digest_key (key_hash) values (encode(sha256($1::text::bytea), 'hex')) on conflict do nothing`, [key])
  const save = (who, name) => as(who, 'select save_push_subscription($1, $2, $3)', [`https://push.test/${name}`, 'p', 'a'])
  const pending = async (k = key) => (await as(null, 'select * from push_pending($1)', [k])).map((r) => ({
    what: r.items.map((i) => `${i.kind}:${i.actor_name}`).sort(),
    devices: r.devices.map((d) => d.endpoint.split('/').at(-1)).sort(),
  }))
  await assert.rejects(pending('wrong'), /Not allowed/)
  await assert.rejects(as(ANN, 'select * from push_pending($1)', [key]), /permission denied/)
  for (const fn of [`unseen_since('${ANN}', now())`, `push_forget('${key}', 'x')`]) await assert.rejects(as(ANN, `select ${fn}`), /permission denied/)
  await assert.rejects(as(null, `select unseen_since('${ANN}', now())`), /permission denied/)

  await befriend(ANN, BEN)
  await as(ANN, 'select poke($1)', [BEN])
  await save(BEN, 'ben-phone')
  await save(BEN, 'ben-laptop')
  assert.deepEqual(await pending(), [], 'nothing from before it was turned on')
  const id = await post(BEN)
  await as(ANN, 'insert into post_likes (post_id, user_id) values ($1, $2)', [id, ANN])
  assert.deepEqual(await pending(), [{ what: ['like:Ann'], devices: ['ben-laptop', 'ben-phone'] }])
  assert.deepEqual(await pending(), [], 'only once')

  await as(ANN, `select add_comment($1, 'hi', '{}')`, [id])
  await as(BEN, 'select mark_notifications_seen(now())')
  assert.deepEqual(await pending(), [], 'not what was already seen in the app')
  await as(ANN, `select add_comment($1, 'again', '{}')`, [id])
  await as(BEN, 'delete from posts')
  assert.deepEqual(await pending(), [], 'nor what has been taken back')

  await as(BEN, `delete from push_subscriptions where endpoint like '%laptop'`)
  await save(CAT, 'ben-phone') // Cat signs in on Ben's phone
  assert.equal((await as(BEN, 'select * from push_subscriptions')).length, 0)
  assert.equal((await as(CAT, 'select * from push_subscriptions')).length, 1)
  await assert.rejects(as(BEN, `insert into push_subscriptions values ('https://x', $1, 'p', 'a')`, [BEN]), /permission denied/)
  await assert.rejects(as(BEN, `select save_push_subscription('http://x', 'p', 'a')`), /check constraint/)
  await as(null, 'select push_forget($1, $2)', [key, 'https://push.test/ben-phone'])
  assert.equal((await as(CAT, 'select * from push_subscriptions')).length, 0)
  for (let i = 0; i < 12; i++) await save(CAT, `d${i}`)
  assert.equal((await as(CAT, 'select * from push_subscriptions')).length, 10)
  assert.equal((await as(CAT, 'delete from profiles returning id')).length, 1)
})

test('people can tag themselves and change tags later, and hear about tags when they happen', async () => {
  const tagged = async (id) => (await db.query('select user_id from post_tags where post_id = $1 order by user_id', [id])).rows.map((r) => r.user_id)
  const set = (who, id, tags) => as(who, 'select set_post_tags($1, $2)', [id, tags])
  const tagNotes = async (who) => (await as(who, `select unread from list_notifications() where kind = 'tag'`)).map((n) => n.unread)
  await befriend(ANN, BEN)
  const id = await post(ANN, 'us', [], [ANN])
  assert.deepEqual(await tagged(id), [ANN])
  assert.deepEqual(await tagNotes(ANN), [], 'not told about tagging yourself')

  await db.query(`update posts set created_at = now() - interval '5 days'`)
  await as(BEN, `select mark_notifications_seen(now() - interval '1 second')`)
  await set(ANN, id, [ANN, BEN, BEN])
  assert.deepEqual(await tagged(id), [ANN, BEN])
  assert.deepEqual(await tagNotes(BEN), [true], 'new, though the post is old')
  await as(BEN, 'select mark_notifications_seen(now())')
  await set(ANN, id, [BEN])
  assert.deepEqual(await tagged(id), [BEN])
  assert.deepEqual(await tagNotes(BEN), [false], 'a tag that stays is not news')

  await assert.rejects(set(ANN, id, [BEN, CAT]), /row-level security/)
  await assert.rejects(set(BEN, id, [BEN]), /your own posts/)
  await assert.rejects(set(CAT, id, []), /your own posts/)
  await assert.rejects(as(ANN, `insert into post_tags (post_id, user_id, created_at) values ($1, $2, now())`, [id, ANN]), /permission denied/)
  await as(ANN, 'delete from friendships')
  await set(ANN, id, [BEN, ANN])
  assert.deepEqual(await tagged(id), [ANN, BEN], 'an old tag can stay after unfriending')
  await set(ANN, id, [])
  assert.deepEqual(await tagged(id), [])
})
