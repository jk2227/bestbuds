import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import Avatar from '../components/Avatar'
import FriendButton from '../components/FriendButton'
import PokeButton from '../components/PokeButton'
import PushSettings from '../components/PushSettings'
import { formatTime } from '../lib/format'
import { WORDING } from '../lib/notifications'
import { useSession } from '../lib/session'

const keyOf = (n) => [n.kind, n.actor.id, n.post_id, n.created_at].join()

export default function NotificationsPage() {
  const { notifications, markNotificationsSeen, linkTo, pokes } = useSession()
  // Seeing the list marks it read, but what was new stays highlighted until you leave.
  const [fresh, setFresh] = useState(() => new Set())

  useEffect(() => {
    const unread = notifications.filter((n) => n.unread)
    if (unread.length === 0) return
    setFresh((old) => new Set([...old, ...unread.map(keyOf)]))
    markNotificationsSeen()
  }, [notifications, markNotificationsSeen])

  return (
    <>
      <section className="box">
        <h1 className="box-title">Notifications</h1>
        <div className="box-body">
          {notifications.length === 0 && (
            <p className="muted">
              Nothing yet. Friend requests, pokes, likes, comments and tags will show up here.
            </p>
          )}
          {notifications.map((n) => {
            const key = keyOf(n)
            const isNew = n.unread || fresh.has(key)
            return (
              <div className={`notification ${isNew ? 'new' : ''}`} key={key}>
                <Avatar person={n.actor} />
                <div>
                  <p>
                    <Link to={`/people/${n.actor.id}`}>{n.actor.name}</Link>{' '}
                    {n.post_id ? (
                      <Link className="plain" to={`/posts/${n.post_id}`}>
                        {WORDING[n.kind](n)}
                      </Link>
                    ) : (
                      WORDING[n.kind](n)
                    )}
                  </p>
                  {n.excerpt && <p className="muted excerpt">{n.excerpt}</p>}
                  <p className="post-meta">
                    <time dateTime={n.created_at}>{formatTime(n.created_at)}</time>
                    {isNew && <span className="new-label">New</span>}
                  </p>
                </div>
                <span className="actions">
                  {n.kind === 'request' && linkTo(n.actor.id)?.state === 'received' && (
                    <FriendButton person={n.actor} />
                  )}
                  {n.kind === 'poke' && pokes.received.some((p) => p.id === n.actor.id) && (
                    <PokeButton person={n.actor} />
                  )}
                </span>
              </div>
            )
          })}
        </div>
      </section>
      <section className="box">
        <h2 className="box-title">On this device</h2>
        <div className="box-body">
          <PushSettings />
        </div>
      </section>
    </>
  )
}
