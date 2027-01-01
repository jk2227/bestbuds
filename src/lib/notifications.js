const thing = (n) => (n.post_kind === 'birthday' ? 'birthday post' : n.post_kind)

// What each kind of notification says. Kinds missing here are left out, so an
// older tab copes when new ones are added.
export const WORDING = {
  request: () => 'sent you a friend request',
  accepted: () => 'accepted your friend request',
  poke: () => 'poked you',
  like: (n) => `liked your ${thing(n)}`,
  comment: (n) => `commented on your ${thing(n)}`,
  reply: (n) =>
    `also commented on ${n.post_author_name ? `${n.post_author_name}'s` : 'their own'} ${thing(n)}`,
  wall: () => 'posted on your profile',
  wall_comment: () => 'commented on a post on your profile',
  mention: () => 'mentioned you in a comment',
  comment_like: () => 'liked your comment',
  tag: () => 'tagged you in a post',
}
