import { WORDING } from './notifications'
import {
  deletePostWithPhotos,
  getPhotoLinks,
  hasNewPhotos,
  removeAllPhotos,
  removePhotos,
  tidyAvatars,
  uploadAvatar,
  uploadPhotos,
} from './photos'
import { supabase } from './supabase'

const PERSON = 'id, name, avatar_url'
const COMMENT = `id, body, created_at, author:profiles!post_comments_author_id_fkey(${PERSON}),
  likes:comment_likes(person:profiles!comment_likes_user_id_fkey(${PERSON})),
  mentions:comment_mentions(label, person:profiles!comment_mentions_user_id_fkey(id, name))`
const POST = `id, kind, body, photos, created_at, edited_at, poll_multiple, poll_open,
  author:profiles!posts_author_id_fkey(${PERSON}),
  wall:profiles!posts_wall_id_fkey(${PERSON}),
  tags:post_tags(person:profiles!post_tags_user_id_fkey(${PERSON})),
  likes:post_likes(person:profiles!post_likes_user_id_fkey(${PERSON})),
  comments:post_comments(${COMMENT}),
  options:poll_options!poll_options_post_id_fkey(id, label, position,
    adder:profiles!poll_options_added_by_fkey(id, name)),
  votes:poll_votes!poll_votes_post_id_fkey(option_id,
    person:profiles!poll_votes_user_id_fkey(${PERSON}))`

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
      .select(
        `${PERSON}, birthday:birthdays(month, day),
        status:posts!profiles_status_post_id_fkey(id, body, created_at)`,
      )
      .eq('id', id)
      .maybeSingle(),
  )

// avatar: nothing to keep it, 'google', or a prepared picture.
export async function updateProfile({ name, avatar }) {
  const p_avatar = avatar instanceof Blob ? await uploadAvatar(avatar) : avatar || null
  const profile = await run(supabase.rpc('update_profile', { p_name: name, p_avatar }))
  if (avatar) await tidyAvatars()
  return profile
}

export const setBirthday = (me, birthday) =>
  run(
    birthday
      ? supabase.from('birthdays').upsert({ user_id: me, ...birthday })
      : supabase.from('birthdays').delete().eq('user_id', me),
  )

export const getBirthday = (personId) =>
  run(supabase.from('birthdays').select('month, day').eq('user_id', personId).maybeSingle())

// On unless they've turned it off; there's no row until the first digest or change.
export const getDigest = async (me) =>
  (await run(supabase.from('digest_settings').select('enabled').eq('user_id', me).maybeSingle()))
    ?.enabled ?? true

export const setDigest = (me, enabled) =>
  run(supabase.from('digest_settings').upsert({ user_id: me, enabled }))

// Yours and your friends'.
export const listBirthdays = () =>
  run(supabase.from('birthdays').select(`month, day, person:profiles(${PERSON})`))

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
  // Photos first: if this fails the account is still there to try again from.
  // Posts others left on this profile go too, and their photos aren't in our folder.
  const left = await run(supabase.from('posts').select('id, photos').eq('wall_id', me))
  for (const post of left.filter(hasNewPhotos)) await deletePostWithPhotos(post.id)
  await removeAllPhotos(me)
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

// Push notifications -------------------------------------------------------------

export const savePushSubscription = (endpoint, { p256dh, auth }) =>
  run(
    supabase.rpc('save_push_subscription', {
      p_endpoint: endpoint,
      p_p256dh: p256dh,
      p_auth: auth,
    }),
  )

export const removePushSubscription = (endpoint) =>
  run(supabase.from('push_subscriptions').delete().eq('endpoint', endpoint))

async function callPush(body) {
  const { data } = await supabase.auth.getSession()
  const response = await fetch('/api/push', {
    method: 'POST',
    keepalive: true, // finishes even if the page is closed right away
    headers: {
      authorization: `Bearer ${data.session?.access_token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  })
  const result = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(result.message ?? 'Notifications had a problem.')
  return result
}

export const testPush = () => callPush({ test: true })

// Runs something friends might want to hear about, then has the server tell them.
// Nothing waits for that, and if it's missed the next one picks it up.
async function announce(action) {
  const result = await action
  callPush({}).catch((error) => console.warn('Could not notify friends', error.message))
  return result
}

// Friendships ------------------------------------------------------------------

export const listFriendships = () =>
  run(
    supabase.from('friendships').select(`id, status, requester_id,
      requester:profiles!friendships_requester_id_fkey(${PERSON}),
      addressee:profiles!friendships_addressee_id_fkey(${PERSON})`),
  )

// Empty unless it's you or a friend of yours.
export const listFriendsOf = (personId) => run(supabase.rpc('friends_of', { p_user: personId }))

export const requestFriend = (me, them) =>
  announce(run(supabase.from('friendships').insert({ requester_id: me, addressee_id: them })))

export const acceptFriend = (id) =>
  announce(run(supabase.from('friendships').update({ status: 'accepted' }).eq('id', id)))

export const removeFriendship = (id) => run(supabase.from('friendships').delete().eq('id', id))

// Pokes ------------------------------------------------------------------------

export const listPokes = () =>
  run(
    supabase
      .from('pokes')
      .select(`from_id, to_id, sender:profiles!pokes_from_id_fkey(${PERSON})`)
      .order('created_at', { ascending: false }),
  )

export const listPokeStreaks = () =>
  run(supabase.from('poke_streaks').select('low_id, high_id, count, last_at'))

// Also answers their poke, if there is one.
export const poke = (personId) => announce(run(supabase.rpc('poke', { p_to: personId })))

export const dismissPoke = (from, me) =>
  run(supabase.from('pokes').delete().eq('from_id', from).eq('to_id', me))

// Notifications ----------------------------------------------------------------

export async function listNotifications() {
  const rows = await run(supabase.rpc('list_notifications'))
  return rows.filter((n) => n.kind in WORDING).map(({ actor_id, actor_name, actor_avatar_url, ...n }) => ({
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
    .order('position', { referencedTable: 'options' })
    .order('created_at', { referencedTable: 'votes' })

// Null when it doesn't exist or the caller may not see it.
export async function getPost(id) {
  return (await withPhotoUrls(await run(selectPosts().eq('id', id))))[0] ?? null
}

// Row level security limits this to posts the caller may see, so the feed is
// simply "the newest posts". Pass profileId for what's on one person's profile:
// their own posts and ones left there by friends, but not ones they left elsewhere.
export async function listPosts({ profileId, before } = {}) {
  let query = selectPosts().order('created_at', { ascending: false }).limit(PAGE_SIZE)
  if (profileId) {
    query = query.or(`and(author_id.eq.${profileId},wall_id.is.null),wall_id.eq.${profileId}`)
  }
  if (before) query = query.lt('created_at', before)
  return withPhotoUrls(await run(query))
}

// Photos from posts a person wrote ('uploaded'), is tagged in ('tagged'), or both
// ('all'), newest first. Again only from posts the caller may see. next is where the
// following page starts, or null.
export async function listPhotos({ personId, kind, before }) {
  const page = (columns) => {
    const query = supabase
      .from('posts')
      .select(columns)
      .neq('photos', '{}')
      .order('created_at', { ascending: false })
      .limit(PAGE_SIZE)
    return before ? query.lt('created_at', before) : query
  }
  const columns = 'id, photos, created_at'
  const [uploaded, tagged] = await Promise.all([
    kind === 'tagged' ? [] : run(page(columns).eq('author_id', personId)),
    kind === 'uploaded'
      ? []
      : run(page(`${columns}, post_tags!inner(user_id)`).eq('post_tags.user_id', personId)),
  ])
  // A post someone is tagged in and wrote themselves turns up in both.
  const unique = new Map([...uploaded, ...tagged].map((post) => [post.id, post]))
  const both = [...unique.values()].sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
  const posts = both.slice(0, PAGE_SIZE)
  const full = [uploaded, tagged].some((list) => list.length === PAGE_SIZE)
  const links = await getPhotoLinks(posts)
  return {
    photos: posts.flatMap((post) =>
      post.photos
        .filter((path) => links.has(path))
        .map((path) => ({ path, postId: post.id, small: links.get(path).small })),
    ),
    next: full || both.length > PAGE_SIZE ? posts.at(-1).created_at : null,
  }
}

const flattenLikes = (c) => ({ ...c, likes: c.likes.map((l) => l.person) })

async function withPhotoUrls(posts) {
  // Posts are still worth showing when photo storage is having trouble.
  const links = await getPhotoLinks(posts).catch((error) => {
    console.error('Could not load photos', error)
    return new Map()
  })
  return posts.map((p) => ({
    ...p,
    tags: p.tags.map((t) => t.person),
    likes: p.likes.map((l) => l.person),
    comments: p.comments.map(flattenLikes),
    photoLinks: p.photos.map((path) => links.get(path)).filter(Boolean),
  }))
}

// wallId: whose profile to leave it on. Those can't have tags.
export async function createPost({ me, body, photos, tagIds, wallId }) {
  const paths = await uploadPhotos(photos)
  try {
    await announce(
      run(
        wallId
          ? supabase
              .from('posts')
              .insert({ author_id: me, wall_id: wallId, body: body.trim(), photos: paths })
          : supabase.rpc('create_post', { p_body: body, p_photos: paths, p_tags: tagIds }),
      ),
    )
  } catch (error) {
    await removePhotos(paths)
    throw error
  }
}

// multiple: people can pick several choices. open: friends can add their own.
export const createPoll = ({ question, options, multiple, open }) =>
  run(
    supabase.rpc('create_poll', {
      p_question: question,
      p_options: options,
      p_multiple: multiple,
      p_open: open,
    }),
  )

export const addPollOption = (postId, label) =>
  run(supabase.rpc('add_poll_option', { p_post: postId, p_label: label }))

export const removePollOption = (id) => run(supabase.from('poll_options').delete().eq('id', id))

// In a pick-one poll this replaces your earlier vote.
export const vote = (optionId) => run(supabase.rpc('vote', { p_option: optionId }))

export const removeVote = (optionId, me) =>
  run(supabase.from('poll_votes').delete().eq('option_id', optionId).eq('user_id', me))

export const editPost = (id, body) =>
  run(supabase.from('posts').update({ body }).eq('id', id).select('body, edited_at').single())

// Replaces who is tagged. Only yourself and friends can be added.
export const setPostTags = (postId, personIds) =>
  announce(run(supabase.rpc('set_post_tags', { p_post: postId, p_tags: personIds })))

export async function deletePost(post) {
  if (hasNewPhotos(post)) return deletePostWithPhotos(post.id)
  await run(supabase.from('posts').delete().eq('id', post.id))
  await removePhotos(post.photos)
}

export const removeTag = (postId, userId) =>
  run(supabase.from('post_tags').delete().eq('post_id', postId).eq('user_id', userId))

// Likes and comments -----------------------------------------------------------

export const likePost = (postId, me) =>
  announce(like('post_likes', { post_id: postId, user_id: me }))
export const likeComment = (commentId, me) =>
  announce(like('comment_likes', { comment_id: commentId, user_id: me }))

async function like(table, row) {
  const { error } = await supabase.from(table).insert(row)
  // 23505: already liked, for example from another tab.
  if (error && error.code !== '23505') throw error
}

export const unlikePost = (postId, me) =>
  run(supabase.from('post_likes').delete().eq('post_id', postId).eq('user_id', me))

export const unlikeComment = (commentId, me) =>
  run(supabase.from('comment_likes').delete().eq('comment_id', commentId).eq('user_id', me))

// People who can see the post, for mentioning them in a comment.
export const listMentionable = (postId) => run(supabase.rpc('mentionable', { p_post: postId }))

export async function addComment(postId, body, mentionIds) {
  const id = await announce(
    run(supabase.rpc('add_comment', { p_post: postId, p_body: body, p_mentions: mentionIds })),
  )
  const comment = supabase.from('post_comments').select(COMMENT).eq('id', id).single()
  return flattenLikes(await run(comment))
}

export const deleteComment = (id) => run(supabase.from('post_comments').delete().eq('id', id))
