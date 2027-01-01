import { useState } from 'react'
import * as api from '../lib/api'
import { useSession } from '../lib/session'
import ConfirmButton from './ConfirmButton'
import PokeButton from './PokeButton'

export default function FriendButton({ person }) {
  const { me, linkTo, reloadFriends } = useSession()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const link = linkTo(person.id)

  const act = async (action) => {
    setBusy(true)
    setError(null)
    try {
      await action()
    } catch (e) {
      // 23505: they sent a request first. Reloading shows the Accept button.
      if (e.code !== '23505') setError(e.message)
    }
    await reloadFriends().catch(console.error)
    setBusy(false)
  }

  const remove = () => act(() => api.removeFriendship(link.id))

  return (
    <span className="actions">
      {!link && (
        <button disabled={busy} onClick={() => act(() => api.requestFriend(me.id, person.id))}>
          Add friend
        </button>
      )}
      {link?.state === 'sent' && (
        <button disabled={busy} onClick={remove}>
          Cancel request
        </button>
      )}
      {link?.state === 'received' && (
        <>
          <button className="primary" disabled={busy} onClick={() => act(() => api.acceptFriend(link.id))}>
            Accept
          </button>
          <button disabled={busy} onClick={remove}>
            Decline
          </button>
        </>
      )}
      {link?.state === 'friends' && (
        <>
          <PokeButton person={person} />
          <ConfirmButton label="Unfriend" question="Unfriend?" disabled={busy} onConfirm={remove} />
        </>
      )}
      {error && <span className="error">{error}</span>}
    </span>
  )
}
