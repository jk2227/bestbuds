import { useState } from 'react'
import * as api from '../lib/api'
import { useSession } from '../lib/session'

export default function PokeButton({ person }) {
  const { pokes, reloadFriends } = useSession()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const pokedMe = pokes.received.some((p) => p.id === person.id)
  const waiting = !pokedMe && pokes.sentTo.has(person.id)

  const poke = async () => {
    setBusy(true)
    setError(null)
    try {
      await api.poke(person.id)
      await reloadFriends()
    } catch (e) {
      console.error(e)
      setError(e.message)
    }
    setBusy(false)
  }

  return (
    <>
      <button
        disabled={busy || waiting}
        title={waiting ? `${person.name} hasn't poked back yet` : undefined}
        onClick={poke}
      >
        {waiting ? 'Poked' : pokedMe ? 'Poke back' : 'Poke'}
      </button>
      {error && <span className="error">{error}</span>}
    </>
  )
}
