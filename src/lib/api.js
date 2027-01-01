import { supabase } from './supabase'

const BUCKET = 'post-photos'
const PERSON = 'id, name, avatar_url'
const COMMENT = `id, body, created_at, author:profiles!post_comments_author_id_fkey(${PERSON}),
  likes:comment_likes(person:profiles!comment_likes_user_id_fkey(${PERSON}))`
const POST = `id, kind, body, photos, created_at,
  author:profiles!posts_author_id_fkey(${PERSON}),
  tags:post_tags(person:profiles!post_tags_user_id_fkey(${PERSON})),
  likes:post_likes(person:profiles!post_likes_user_id_fkey(${PERSON})),
  comments:post_comments(${COMMENT})`

export const PAGE_SIZE = 20

async function run(query) {
  const { data, error } = await query
  if (error) throw error
  return data
}

export const ensureProfile = () => run(supabase.rpc('ensure_profile'))

export const getProfile = (id) =>
  run(
    supabase
      .from('profiles')
      .select(`${PERSON}, status:posts!profiles_status_post_id_fkey(id, body, created_at)`)
      .eq('id', id)
      .maybeSingle(),
  )

// An empty status clears the current one.
export const setStatus = (body) => run(supabase.rpc('set_status', { p_body: body }))

export function searchPeople(text) {
  const pattern = `%${text.replace(/[\\%_]/g, '\\$&')}%`
  return run(
    supabase.from('profiles').select(PERSON).ilike('name', pattern).order('name').limit(30),
  )
}

// Deletes everything the person has in bestbuds. Their login is left alone because it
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

export const listPeople = () =>
  run(
    supabase
      .from('profiles')
      .select(PERSON)
      .order('created_at', { ascending: false })
      .limit(200),
  )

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

// Pokes ------------------------------------------------------------------------

export const listPokes = () =>
  run(
    supabase
      .from('pokes')
      .select(`from_id, to_id, sender:profiles!pokes_from_id_fkey(${PERSON})`)
      .order('created_at', { ascending: false }),
  )

// Also answers their poke, if there is one.
export const poke = (personId) => run(supabase.rpc('poke', { p_to: personId }))

export const dismissPoke = (from, me) =>
  run(supabase.from('pokes').delete().eq('from_id', from).eq('to_id', me))

// Notifications ----------------------------------------------------------------

export async function listNotifications() {
  const rows = await run(supabase.rpc('my_notifications'))
  return rows.map(({ actor_id, actor_name, actor_avatar_url, ...n }) => ({
    ...n,
    actor: { id: actor_id, name: actor_name, avatar_url: actor_avatar_url },
  }))
}

export const markNotificationsSeen = (upTo) =>
  run(supabase.rpc('mark_notifications_seen', { p_up_to: upTo }))

// Posts ------------------------------------------------------------------------

const selectPosts = () =>
  supabase
    .from('posts')
    .select(POST)
    .order('created_at', { referencedTable: 'likes' })
    .order('created_at', { referencedTable: 'comments' })

// Null when it doesn't exist or the caller may not see it.
export async function getPost(id) {
  return (await withPhotoUrls(await run(selectPosts().eq('id', id))))[0] ?? null
}

// Row level security limits this to posts the caller may see, so the feed is
// simply "the newest posts". Pass authorId for one person's posts.
export async function listPosts({ authorId, before } = {}) {
  let query = selectPosts().order('created_at', { ascending: false }).limit(PAGE_SIZE)
  if (authorId) query = query.eq('author_id', authorId)
  if (before) query = query.lt('created_at', before)
  return withPhotoUrls(await run(query))
}

const flattenLikes = (c) => ({ ...c, likes: c.likes.map((l) => l.person) })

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
    likes: p.likes.map((l) => l.person),
    comments: p.comments.map(flattenLikes),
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

// Likes and comments -----------------------------------------------------------

export const likePost = (postId, me) => like('post_likes', { post_id: postId, user_id: me })
export const likeComment = (commentId, me) =>
  like('comment_likes', { comment_id: commentId, user_id: me })

async function like(table, row) {
  const { error } = await supabase.from(table).insert(row)
  // 23505: already liked, for example from another tab.
  if (error && error.code !== '23505') throw error
}

export const unlikePost = (postId, me) =>
  run(supabase.from('post_likes').delete().eq('post_id', postId).eq('user_id', me))

export const unlikeComment = (commentId, me) =>
  run(supabase.from('comment_likes').delete().eq('comment_id', commentId).eq('user_id', me))

export async function addComment(postId, me, body) {
  const comment = await run(
    supabase
      .from('post_comments')
      .insert({ post_id: postId, author_id: me, body })
      .select(COMMENT)
      .single(),
  )
  return flattenLikes(comment)
}

export const deleteComment = (id) => run(supabase.from('post_comments').delete().eq('id', id))

// Best effort: a leftover file is only readable by its owner.
async function removePhotos(paths) {
  if (!paths.length) return
  const { error } = await supabase.storage.from(BUCKET).remove(paths)
  if (error) console.error('Could not remove photos', error)
}
