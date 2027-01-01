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
  await assert.rejects(post(ANN, 'hi', [], [ANN]), /row-level security/)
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
  await assert.rejects(as(ANN, `update posts set body = 'x'`), /permission denied/)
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

test('deleting a profile removes that person from ogfb but keeps their login', async () => {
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
