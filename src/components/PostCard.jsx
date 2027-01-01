import { Fragment, useState } from 'react'
import { Link } from 'react-router-dom'
import * as api from '../lib/api'
import { formatTime } from '../lib/format'
import { useSession } from '../lib/session'
import AddBirthday from './AddBirthday'
import Avatar from './Avatar'
import ConfirmButton from './ConfirmButton'
import Poll from './Poll'
import PostEditor from './PostEditor'
import { Comments, LikeSummary } from './PostReactions'
import ShareButton from './ShareButton'

const PersonLink = ({ person }) => <Link to={`/people/${person.id}`}>{person.name}</Link>

export default function PostCard({ post, onDeleted, onChanged }) {
  const { me, myBirthday } = useSession()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [writing, setWriting] = useState(false)
  const [editing, setEditing] = useState(false)
  const others = post.tags.filter((p) => p.id !== post.author.id)
  const inIt = others.length < post.tags.length // the author tagged themselves
  const liked = post.likes.some((p) => p.id === me.id)

  const act = async (action, done) => {
    setBusy(true)
    setError(null)
    try {
      await action()
      done()
    } catch (e) {
      setError(e.message)
      setBusy(false)
    }
  }

  const untagMe = () =>
    act(
      () => api.removeTag(post.id, me.id),
      () => {
        setBusy(false)
        onChanged((p) => ({ ...p, tags: p.tags.filter((t) => t.id !== me.id) }))
      },
    )

  const toggleLike = () =>
    act(
      () => (liked ? api.unlikePost(post.id, me.id) : api.likePost(post.id, me.id)),
      () => {
        setBusy(false)
        onChanged((p) => {
          const others = p.likes.filter((l) => l.id !== me.id)
          return { ...p, likes: liked ? others : [...others, me] }
        })
      },
    )

  return (
    <article className="box post">
      <Avatar person={post.author} />
      <div className="post-main">
        <p className="byline">
          <PersonLink person={post.author} />
          {post.wall && (
            <>
              <span role="img" aria-label=" posted on the profile of ">
                {' → '}
              </span>
              <PersonLink person={post.wall} />
            </>
          )}
          {post.kind === 'status' && ' set a status'}
          {post.kind === 'poll' && ' asked'}
          {post.kind === 'birthday' && ' added their birthday'}
          {inIt && ' is in this'}
          {others.length > 0 && (inIt ? ' with ' : ' is with ')}
          {others.map((person, i) => (
            <Fragment key={person.id}>
              {i > 0 && (i === others.length - 1 ? ' and ' : ', ')}
              <PersonLink person={person} />
            </Fragment>
          ))}
        </p>
        {editing && (
          <PostEditor
            post={post}
            onCancel={() => setEditing(false)}
            onSaved={(saved) => {
              setEditing(false)
              onChanged((p) => ({ ...p, ...saved }))
            }}
          />
        )}
        {post.body && !editing && (
          <p className={post.kind === 'status' ? 'bubble' : 'post-body'}>{post.body}</p>
        )}
        {post.kind === 'birthday' && myBirthday === null && (
          <p>
            <AddBirthday>Add yours too</AddBirthday>
          </p>
        )}
        {post.kind === 'poll' && <Poll post={post} onChanged={onChanged} />}
        {post.photoLinks.length > 0 && (
          <div className={`photos ${post.photoLinks.length === 1 ? 'single' : ''}`}>
            {post.photoLinks.map(({ small, full }, i) => (
              <a key={full} href={full} target="_blank" rel="noreferrer">
                <img src={small} alt={`Photo ${i + 1} from ${post.author.name}`} />
              </a>
            ))}
          </div>
        )}
        {post.photoLinks.length < post.photos.length && (
          <p className="muted">Some photos couldn't be loaded. Try refreshing.</p>
        )}
        <p className="post-meta">
          <time dateTime={post.created_at}>{formatTime(post.created_at)}</time>
          {post.edited_at && <span>Edited</span>}
          <button className="link" disabled={busy} onClick={toggleLike}>
            {liked ? 'Unlike' : 'Like'}
          </button>
          <button className="link" onClick={() => setWriting(true)}>
            Comment
          </button>
          <ShareButton className="link" path={`/posts/${post.id}`} title="A post on bestbuds" />
          {post.author.id === me.id && ['post', 'status'].includes(post.kind) && !editing && (
            <button className="link" onClick={() => setEditing(true)}>
              Edit
            </button>
          )}
          {[post.author.id, post.wall?.id].includes(me.id) && (
            <ConfirmButton
              label="Delete"
              question="Delete this post?"
              disabled={busy}
              onConfirm={() => act(() => api.deletePost(post), onDeleted)}
            />
          )}
          {others.some((t) => t.id === me.id) && (
            <button className="link" disabled={busy} onClick={untagMe}>
              Remove my tag
            </button>
          )}
        </p>
        {error && <p className="error">{error}</p>}
        <LikeSummary likes={post.likes} />
        <Comments key={String(writing)} post={post} writing={writing} onChanged={onChanged} />
      </div>
    </article>
  )
}
