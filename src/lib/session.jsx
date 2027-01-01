import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import * as api from './api'
import { refreshPush } from './push'

const POLL_MS = 60_000
const STREAK_MS = 7 * 86_400_000

const SessionContext = createContext(null)
export const useSession = () => useContext(SessionContext)

// Loads the signed-in person's profile and friendships once, for every page.
export function SessionProvider({ signOut, children }) {
  const [me, setMe] = useState(null)
  const [myBirthday, setMyBirthday] = useState(undefined) // undefined until known, null if unset
  const [friendships, setFriendships] = useState([])
  const [pokeRows, setPokeRows] = useState([])
  const [streakRows, setStreakRows] = useState([])
  const [notifications, setNotifications] = useState([])
  const [error, setError] = useState(null)

  // Friendships and pokes together: both change who can do what to whom.
  // Notifications come along because answering a request or poke removes one.
  const reloadFriends = useCallback(async () => {
    const [friendships, pokes, streaks, notifications] = await Promise.all([
      api.listFriendships(),
      api.listPokes(),
      api.listPokeStreaks(),
      api.listNotifications(),
    ])
    setFriendships(friendships)
    setPokeRows(pokes)
    setStreakRows(streaks)
    setNotifications(notifications)
  }, [])

  const load = useCallback(async () => {
    setError(null)
    try {
      const profile = await api.ensureProfile()
      await reloadFriends()
      setMe(profile)
      // Only decides whether to suggest adding one, so nothing waits for it.
      api.getBirthday(profile.id).then(setMyBirthday, console.error)
      refreshPush().catch(console.error)
    } catch (e) {
      console.error(e)
      setError(e)
    }
  }, [reloadFriends])

  useEffect(() => {
    load()
  }, [load])

  // Keep up with what other people do: on returning to the tab, and every
  // minute while it's visible.
  useEffect(() => {
    const refresh = () => reloadFriends().catch(console.error)
    const timer = setInterval(() => document.visibilityState === 'visible' && refresh(), POLL_MS)
    window.addEventListener('focus', refresh)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [reloadFriends])

  const markNotificationsSeen = useCallback(async () => {
    if (!notifications.length) return
    setNotifications((list) => list.map((n) => ({ ...n, unread: false })))
    // Newest first, so this covers exactly what's on screen.
    await api.markNotificationsSeen(notifications[0].created_at).catch(console.error)
  }, [notifications])

  const unreadCount = notifications.filter((n) => n.unread).length
  useEffect(() => {
    document.title = unreadCount ? `(${unreadCount}) bestbuds` : 'bestbuds'
    return () => {
      document.title = 'bestbuds'
    }
  }, [unreadCount])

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
      updateMe: setMe,
      myBirthday,
      setMyBirthday,
      signOut,
      reloadFriends,
      notifications,
      unreadCount,
      markNotificationsSeen,
      friends: inState('friends'),
      received: inState('received'),
      sent: inState('sent'),
      pokes: {
        received: pokeRows.filter((p) => p.to_id === me.id).map((p) => p.sender),
        sentTo: new Set(pokeRows.filter((p) => p.from_id === me.id).map((p) => p.to_id)),
        // A streak ends after a week without a poke; the database uses the same rule.
        streakWith: (personId) => {
          const row = streakRows.find((s) => s.low_id === personId || s.high_id === personId)
          return row && Date.now() - new Date(row.last_at) < STREAK_MS ? row.count : 0
        },
      },
      linkTo: (personId) => links.find((l) => l.person.id === personId),
    }
  }, [
    me,
    myBirthday,
    friendships,
    pokeRows,
    streakRows,
    notifications,
    unreadCount,
    markNotificationsSeen,
    reloadFriends,
    signOut,
  ])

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
