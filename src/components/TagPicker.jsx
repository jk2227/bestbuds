import { useState } from 'react'
import { useSession } from '../lib/session'

const toggle = (tagged, person) =>
  tagged.some((p) => p.id === person.id)
    ? tagged.filter((p) => p.id !== person.id)
    : [...tagged, person]

// The people tagged so far, each of which can be removed.
export function TaggedPeople({ tagged, onChange }) {
  const { me } = useSession()
  if (tagged.length === 0) return null
  return (
    <p className="tagged">
      Tagged{' '}
      {tagged.map((p) => (
        <button
          type="button"
          className="chip"
          key={p.id}
          aria-label={`Remove tag: ${p.name}`}
          onClick={() => onChange(toggle(tagged, p))}
        >
          {p.id === me.id ? 'You' : p.name} ×
        </button>
      ))}
    </p>
  )
}

// Choose yourself and friends to tag.
export default function TagPicker({ tagged, onChange }) {
  const { me, friends } = useSession()
  const [filter, setFilter] = useState('')
  const query = filter.trim().toLowerCase()
  const matches = [
    { person: me, label: `You (${me.name})` },
    ...friends.map(({ person }) => ({ person, label: person.name })),
  ].filter(({ label }) => label.toLowerCase().includes(query))

  return (
    <div className="tag-picker">
      <input
        type="search"
        autoFocus
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
        placeholder="Filter friends"
        aria-label="Filter friends"
      />
      <div className="tag-options">
        {matches.map(({ person, label }) => (
          <label key={person.id}>
            <input
              type="checkbox"
              checked={tagged.some((p) => p.id === person.id)}
              onChange={() => onChange(toggle(tagged, person))}
            />
            {label}
          </label>
        ))}
        {matches.length === 0 && <p className="muted">Nobody matches.</p>}
      </div>
    </div>
  )
}
