import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import * as api from './api'

const SessionContext = createContext(null)
export const useSession = () => useContext(SessionContext)

// Loads the signed-in person's profile and friendships once, for every page.
export function SessionProvider({ signOut, children }) {
  const [me, setMe] = useState(null)
  const [friendships, setFriendships] = useState([])
  const [pokeRows, setPokeRows] = useState([])
  const [error, setError] = useState(null)

  // Friendships and pokes together: both change who can do what to whom.
  const reloadFriends = useCallback(async () => {
    const [friendships, pokes] = await Promise.all([api.listFriendships(), api.listPokes()])
    setFriendships(friendships)
    setPokeRows(pokes)
  }, [])

  const load = useCallback(async () => {
    setError(null)
    try {
      const profile = await api.ensureProfile()
      await reloadFriends()
      setMe(profile)
    } catch (e) {
      console.error(e)
      setError(e)
    }
  }, [reloadFriends])

  useEffect(() => {
    load()
  }, [load])

  // Pick up requests and acceptances that happened while the tab was away.
  useEffect(() => {
    const onFocus = () => reloadFriends().catch(console.error)
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [reloadFriends])

  const value = useMemo(() => {
    if (!me) return null
    const links = friendships.map((f) => {
      const sentByMe = f.requester_id === me.id
      return {
        id: f.id,
        person: sentByMe ? f.addressee : f.requester,
        state: f.status === 'accepted' ? 'friends' : sentByMe ? 'sent' : 'received',
      }
    })
    const byName = (a, b) => a.person.name.localeCompare(b.person.name)
    const inState = (state) => links.filter((l) => l.state === state).sort(byName)
    return {
      me,
      signOut,
      reloadFriends,
      friends: inState('friends'),
      received: inState('received'),
      sent: inState('sent'),
      pokes: {
        received: pokeRows.filter((p) => p.to_id === me.id).map((p) => p.sender),
        sentTo: new Set(pokeRows.filter((p) => p.from_id === me.id).map((p) => p.to_id)),
      },
      linkTo: (personId) => links.find((l) => l.person.id === personId),
    }
  }, [me, friendships, pokeRows, reloadFriends, signOut])

  if (error) {
    return (
      <div className="center">
        <p className="error">Couldn't load your account: {error.message}</p>
        <button onClick={load}>Try again</button> <button onClick={signOut}>Sign out</button>
      </div>
    )
  }
  if (!value) return <p className="center muted">Loading…</p>
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}
