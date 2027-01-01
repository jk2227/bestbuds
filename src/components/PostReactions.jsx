import { useState } from 'react'
import { Link } from 'react-router-dom'
import * as api from '../lib/api'
import { formatTime } from '../lib/format'
import { splitMentions } from '../lib/mentions'
import { useSession } from '../lib/session'
import Avatar from './Avatar'
import ConfirmButton from './ConfirmButton'
import MentionInput from './MentionInput'

const SHOWN = 3

// "You, Ben Ortiz and 3 others like this"
export function LikeSummary({ likes }) {
  const { me } = useSession()
  if (likes.length === 0) return null
  const mine = likes.some((p) => p.id === me.id)
  const others = likes.filter((p) => p.id !== me.id)
  const names = [
    ...(mine ? ['You'] : []),
    ...others.slice(0, 2).map((p) => (
      <Link key={p.id} to={`/people/${p.id}`}>
        {p.name}
      </Link>
    )),
  ]
  const extra = others.length - 2
  if (extra > 0) names.push(`${extra} ${extra === 1 ? 'other' : 'others'}`)
  return (
    <p className="likes">
      {names.map((name, i) => (
        <span key={i}>
          {i > 0 && (i === names.length - 1 ? ' and ' : ', ')}
          {name}
        </span>
      ))}{' '}
      {likes.length === 1 && !mine ? 'likes' : 'like'} this
    </p>
  )
}

function CommentText({ comment }) {
  const people = new Map(comment.mentions.map((m) => [m.label, m.person]))
  return splitMentions(comment.body, [...people.keys()]).map((part, i) =>
    typeof part === 'string' ? (
      part
    ) : (
      <Link key={i} className="mention" to={`/people/${people.get(part.name).id}`}>
        @{people.get(part.name).name}
      </Link>
    ),
  )
}

export function Comments({ post, writing, onChanged }) {
  const { me } = useSession()
  const [showAll, setShowAll] = useState(false)
  const [body, setBody] = useState('')
  const [people, setPeople] = useState(null) // who can be mentioned, once "@" is typed
  const [picked, setPicked] = useState({}) // name -> id, for two people with one name
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const { comments } = post
  if (comments.length === 0 && !writing) return null

  const act = async (action) => {
    setBusy(true)
    setError(null)
    try {
      await action()
    } catch (e) {
      console.error(e)
      setError(e.message)
    }
    setBusy(false)
  }

  const submit = (e) => {
    e.preventDefault()
    act(async () => {
      const names = splitMentions(
        body,
        (people ?? []).map((p) => p.name),
      ).map((part) => part.name)
      const ids = names
        .filter(Boolean)
        .map((name) => picked[name] ?? people.find((p) => p.name === name).id)
      const comment = await api.addComment(post.id, body.trim(), [...new Set(ids)])
      setBody('')
      setPicked({})
      onChanged((p) => ({ ...p, comments: [...p.comments, comment] }))
    })
  }

  const remove = (comment) =>
    act(async () => {
      await api.deleteComment(comment.id)
      onChanged((p) => ({ ...p, comments: p.comments.filter((c) => c.id !== comment.id) }))
    })

  const toggleLike = (comment, liked) =>
    act(async () => {
      await (liked ? api.unlikeComment : api.likeComment)(comment.id, me.id)
      onChanged((p) => ({
        ...p,
        comments: p.comments.map((c) => {
          if (c.id !== comment.id) return c
          const others = c.likes.filter((l) => l.id !== me.id)
          return { ...c, likes: liked ? others : [...others, me] }
        }),
      }))
    })

  const visible = showAll ? comments : comments.slice(-SHOWN)
  return (
    <section className="comments" aria-label="Comments">
      {visible.length < comments.length && (
        <button className="link" onClick={() => setShowAll(true)}>
          View all {comments.length} comments
        </button>
      )}
      {visible.map((comment) => {
        const liked = comment.likes.some((l) => l.id === me.id)
        return (
          <div className="comment" key={comment.id}>
            <Avatar person={comment.author} size={28} />
            <div>
              <p className="post-body">
                <Link className="comment-author" to={`/people/${comment.author.id}`}>
                  {comment.author.name}
                </Link>{' '}
                <CommentText comment={comment} />
              </p>
              <p className="post-meta">
                <time dateTime={comment.created_at}>{formatTime(comment.created_at)}</time>
                <button
                  className="link"
                  disabled={busy}
                  aria-label={`${liked ? 'Unlike' : 'Like'} ${comment.author.name}'s comment`}
                  onClick={() => toggleLike(comment, liked)}
                >
                  {liked ? 'Unlike' : 'Like'}
                </button>
                {[comment.author.id, post.author.id, post.wall?.id].includes(me.id) && (
                  <ConfirmButton
                    label="Delete"
                    question="Delete this comment?"
                    disabled={busy}
                    onConfirm={() => remove(comment)}
                  />
                )}
              </p>
              <LikeSummary likes={comment.likes} />
            </div>
          </div>
        )
      })}
      <form className="search" onSubmit={submit}>
        <MentionInput
          postId={post.id}
          value={body}
          onChange={setBody}
          people={people}
          onPeople={setPeople}
          onPick={(p) => setPicked((old) => ({ ...old, [p.name]: p.id }))}
          placeholder="Write a comment. Use @ to mention someone"
          aria-label="Write a comment"
          maxLength={1000}
          autoFocus={writing}
        />
        <button disabled={busy || !body.trim()}>Send</button>
      </form>
      {error && <p className="error">{error}</p>}
    </section>
  )
}
