import { useState } from 'react'
import * as api from '../lib/api'
import { useSession } from '../lib/session'

export default function Poll({ post, onChanged }) {
  const { me } = useSession()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const mine = post.votes.find((v) => v.person.id === me.id)?.option_id
  const total = post.votes.length

  const choose = async (optionId) => {
    const undo = optionId === mine
    setBusy(true)
    setError(null)
    try {
      await (undo ? api.removeVote(post.id, me.id) : api.vote(optionId))
      onChanged((p) => {
        const others = p.votes.filter((v) => v.person.id !== me.id)
        return { ...p, votes: undo ? others : [...others, { option_id: optionId, person: me }] }
      })
    } catch (e) {
      console.error(e)
      setError(e.message)
    }
    setBusy(false)
  }

  return (
    <div className="poll">
      {post.options.map(({ id, label }) => {
        const voters = post.votes.filter((v) => v.option_id === id).map((v) => v.person)
        const names = voters.map((p) => (p.id === me.id ? 'You' : p.name)).join(', ')
        return (
          <div key={id}>
            <button
              className="poll-option"
              aria-pressed={id === mine}
              disabled={busy}
              onClick={() => choose(id)}
            >
              <span
                className="poll-bar"
                style={{ width: `${total ? (voters.length / total) * 100 : 0}%` }}
              />
              <span className="poll-label">{label}</span>
              <span>{voters.length}</span>
            </button>
            {names && <p className="likes">{names}</p>}
          </div>
        )
      })}
      <p className="likes">
        {total === 1 ? '1 vote' : `${total} votes`}
        {mine ? '. Click your choice again to take it back.' : '. Everyone here can see who voted.'}
      </p>
      {error && <p className="error">{error}</p>}
    </div>
  )
}
