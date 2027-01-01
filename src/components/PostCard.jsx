import { Fragment, useState } from 'react'
import { Link } from 'react-router-dom'
import * as api from '../lib/api'
import { useSession } from '../lib/session'
import Avatar from './Avatar'
import ConfirmButton from './ConfirmButton'

const formatTime = (iso) =>
  new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: new Date(iso).getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })

const PersonLink = ({ person }) => <Link to={`/people/${person.id}`}>{person.name}</Link>

export default function PostCard({ post, onDeleted, onChanged }) {
  const { me } = useSession()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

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
        onChanged({ ...post, tags: post.tags.filter((t) => t.id !== me.id) })
      },
    )

  return (
    <article className="box post">
      <Avatar person={post.author} />
      <div className="post-main">
        <p className="byline">
          <PersonLink person={post.author} />
          {post.tags.length > 0 && ' is with '}
          {post.tags.map((person, i) => (
            <Fragment key={person.id}>
              {i > 0 && (i === post.tags.length - 1 ? ' and ' : ', ')}
              <PersonLink person={person} />
            </Fragment>
          ))}
        </p>
        {post.body && <p className="post-body">{post.body}</p>}
        {post.photoUrls.length > 0 && (
          <div className={`photos ${post.photoUrls.length === 1 ? 'single' : ''}`}>
            {post.photoUrls.map((url, i) => (
              <a key={url} href={url} target="_blank" rel="noreferrer">
                <img src={url} alt={`Photo ${i + 1} from ${post.author.name}`} />
              </a>
            ))}
          </div>
        )}
        <p className="post-meta">
          <time dateTime={post.created_at}>{formatTime(post.created_at)}</time>
          {post.author.id === me.id && (
            <ConfirmButton
              label="Delete"
              question="Delete this post?"
              disabled={busy}
              onConfirm={() => act(() => api.deletePost(post), onDeleted)}
            />
          )}
          {post.tags.some((t) => t.id === me.id) && (
            <button className="link" disabled={busy} onClick={untagMe}>
              Remove my tag
            </button>
          )}
        </p>
        {error && <p className="error">{error}</p>}
      </div>
    </article>
  )
}
