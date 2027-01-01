import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import * as api from '../lib/api'
import { useSession } from '../lib/session'
import Avatar from './Avatar'

const SHOWN = 12

// Only for your own profile and your friends'; the database returns nothing otherwise.
export default function FriendList({ person }) {
  const { me, friends } = useSession()
  const [people, setPeople] = useState(null)
  const [showAll, setShowAll] = useState(false)
  const [error, setError] = useState(null)

  useEffect(() => {
    let current = true
    api.listFriendsOf(person.id).then(
      (list) => current && setPeople(list),
      (e) => {
        console.error(e)
        if (current) setError(e)
      },
    )
    return () => {
      current = false
    }
  }, [person.id, friends.length])

  if (error) return <p className="error">Couldn't load friends: {error.message}</p>
  if (!people) return null

  const shown = showAll ? people : people.slice(0, SHOWN)
  return (
    <section className="box">
      <h2 className="box-title">Friends ({people.length})</h2>
      <div className="box-body">
        {people.length === 0 && (
          <p className="muted">
            No friends yet. <Link to="/friends">Find some people</Link>
          </p>
        )}
        <ul className="friend-grid">
          {shown.map((friend) => (
            <li key={friend.id}>
              <Link to={`/people/${friend.id}`}>
                <Avatar person={friend} size={56} />
                <span>{friend.id === me.id ? 'You' : friend.name}</span>
              </Link>
            </li>
          ))}
        </ul>
        {shown.length < people.length && (
          <button className="link show-all" onClick={() => setShowAll(true)}>
            Show all {people.length}
          </button>
        )}
      </div>
    </section>
  )
}
