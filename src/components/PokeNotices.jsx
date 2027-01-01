import { useState } from 'react'
import { Link } from 'react-router-dom'
import * as api from '../lib/api'
import { useSession } from '../lib/session'
import PokeButton from './PokeButton'

export default function PokeNotices() {
  const { me, pokes, reloadFriends } = useSession()
  const [error, setError] = useState(null)
  if (pokes.received.length === 0) return null

  const dismiss = async (person) => {
    setError(null)
    try {
      await api.dismissPoke(person.id, me.id)
      await reloadFriends()
    } catch (e) {
      console.error(e)
      setError(e.message)
    }
  }

  return (
    <section className="box">
      <h2 className="box-title">Pokes</h2>
      <div className="box-body">
        {pokes.received.map((person) => (
          <div className="person-row" key={person.id}>
            <span className="person-name">
              <Link to={`/people/${person.id}`}>{person.name}</Link> poked you
              {pokes.streakWith(person.id) > 1 && (
                <span className="muted"> ({pokes.streakWith(person.id)} in a row)</span>
              )}
            </span>
            <span className="actions">
              <PokeButton person={person} />
              <button onClick={() => dismiss(person)}>Dismiss</button>
            </span>
          </div>
        ))}
        {error && <p className="error">{error}</p>}
      </div>
    </section>
  )
}
