import { supabase } from './supabase'

const BUCKET = 'post-photos'
const PERSON = 'id, name, avatar_url'
const POST = `id, body, photos, created_at,
  author:profiles!posts_author_id_fkey(${PERSON}),
  tags:post_tags(person:profiles!post_tags_user_id_fkey(${PERSON}))`

export const PAGE_SIZE = 20

async function run(query) {
  const { data, error } = await query
  if (error) throw error
  return data
}

export const ensureProfile = () => run(supabase.rpc('ensure_profile'))

export const getProfile = (id) =>
  run(supabase.from('profiles').select(PERSON).eq('id', id).maybeSingle())

export function searchPeople(text) {
  const pattern = `%${text.replace(/[\\%_]/g, '\\$&')}%`
  return run(
    supabase.from('profiles').select(PERSON).ilike('name', pattern).order('name').limit(30),
  )
}

// Deletes everything the person has in ogfb. Their login is left alone because it
// is shared with other apps in the same Supabase project.
export async function deleteAccount(me) {
  const bucket = supabase.storage.from(BUCKET)
  // Photos first: if this fails the account is still there to try again from.
  for (;;) {
    const files = await run(bucket.list(me, { limit: 100 }))
    if (files.length === 0) break
    const removed = await run(bucket.remove(files.map((f) => `${me}/${f.name}`)))
    if (removed.length === 0) throw new Error("Your photos couldn't be removed.")
  }
  await run(supabase.from('profiles').delete().eq('id', me))
}

// Friendships ------------------------------------------------------------------

export const listFriendships = () =>
  run(
    supabase.from('friendships').select(`id, status, requester_id,
      requester:profiles!friendships_requester_id_fkey(${PERSON}),
      addressee:profiles!friendships_addressee_id_fkey(${PERSON})`),
  )

export const requestFriend = (me, them) =>
  run(supabase.from('friendships').insert({ requester_id: me, addressee_id: them }))

export const acceptFriend = (id) =>
  run(supabase.from('friendships').update({ status: 'accepted' }).eq('id', id))

export const removeFriendship = (id) => run(supabase.from('friendships').delete().eq('id', id))

// Posts ------------------------------------------------------------------------

// Row level security limits this to posts the caller may see, so the feed is
// simply "the newest posts". Pass authorId for one person's posts.
export async function listPosts({ authorId, before } = {}) {
  let query = supabase
    .from('posts')
    .select(POST)
    .order('created_at', { ascending: false })
    .limit(PAGE_SIZE)
  if (authorId) query = query.eq('author_id', authorId)
  if (before) query = query.lt('created_at', before)
  return withPhotoUrls(await run(query))
}

async function withPhotoUrls(posts) {
  const paths = posts.flatMap((p) => p.photos)
  const urls = new Map()
  if (paths.length) {
    const signed = await run(supabase.storage.from(BUCKET).createSignedUrls(paths, 3600))
    for (const s of signed) urls.set(s.path, s.signedUrl)
  }
  return posts.map((p) => ({
    ...p,
    tags: p.tags.map((t) => t.person),
    photoUrls: p.photos.map((path) => urls.get(path)).filter(Boolean),
  }))
}

export async function createPost({ me, body, photos, tagIds }) {
  const uploaded = []
  try {
    for (const blob of photos) {
      const path = `${me}/${crypto.randomUUID()}.jpg`
      await run(supabase.storage.from(BUCKET).upload(path, blob, { contentType: 'image/jpeg' }))
      uploaded.push(path)
    }
    await run(
      supabase.rpc('create_post', { p_body: body, p_photos: uploaded, p_tags: tagIds }),
    )
  } catch (error) {
    await removePhotos(uploaded)
    throw error
  }
}

export async function deletePost(post) {
  await run(supabase.from('posts').delete().eq('id', post.id))
  await removePhotos(post.photos)
}

export const removeTag = (postId, userId) =>
  run(supabase.from('post_tags').delete().eq('post_id', postId).eq('user_id', userId))

// Best effort: a leftover file is only readable by its owner.
async function removePhotos(paths) {
  if (!paths.length) return
  const { error } = await supabase.storage.from(BUCKET).remove(paths)
  if (error) console.error('Could not remove photos', error)
}
