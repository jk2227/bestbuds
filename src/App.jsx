import { useEffect, useState } from 'react'
import { Navigate, Route, Routes, useNavigate } from 'react-router-dom'
import { disablePush } from './lib/push'
import { supabase } from './lib/supabase'
import { SessionProvider } from './lib/session'
import Layout from './components/Layout'
import LoginPage, { takeReturnPath } from './pages/LoginPage'
import FeedPage from './pages/FeedPage'
import FriendsPage from './pages/FriendsPage'
import NotificationsPage from './pages/NotificationsPage'
import PostPage from './pages/PostPage'
import ProfilePage from './pages/ProfilePage'

// "local" ends this browser's bestbuds session only. The default would also sign the
// person out of the other apps that share this Supabase project.
async function signOut() {
  // So this device stops getting the person's notifications.
  await disablePush().catch(console.error)
  return supabase.auth.signOut({ scope: 'local' })
}

export default function App() {
  // undefined while the saved session is being read, null when signed out
  const [userId, setUserId] = useState(undefined)
  const navigate = useNavigate()

  // Google sends people back to the home page; take them on to the link they opened.
  useEffect(() => {
    if (!userId) return
    const path = takeReturnPath()
    if (path) navigate(path, { replace: true })
  }, [userId, navigate])

  useEffect(() => {
    if (!supabase) return
    const { data } = supabase.auth.onAuthStateChange((_event, session) =>
      setUserId(session?.user.id ?? null),
    )
    return () => data.subscription.unsubscribe()
  }, [])

  if (!supabase) {
    return (
      <p className="center">
        Copy <code>.env.example</code> to <code>.env.local</code>, fill in the Supabase values, and
        restart the dev server.
      </p>
    )
  }
  if (userId === undefined) return <p className="center muted">Loading…</p>
  if (userId === null) return <LoginPage />

  return (
    <SessionProvider key={userId} signOut={signOut}>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<FeedPage />} />
          <Route path="friends" element={<FriendsPage />} />
          <Route path="notifications" element={<NotificationsPage />} />
          <Route path="posts/:id" element={<PostPage />} />
          <Route path="people/:id" element={<ProfilePage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </SessionProvider>
  )
}
