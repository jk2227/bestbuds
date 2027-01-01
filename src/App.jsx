import { useEffect, useState } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import { supabase } from './lib/supabase'
import { SessionProvider } from './lib/session'
import Layout from './components/Layout'
import LoginPage from './pages/LoginPage'
import FeedPage from './pages/FeedPage'
import FriendsPage from './pages/FriendsPage'
import ProfilePage from './pages/ProfilePage'

// "local" ends this browser's ogfb session only. The default would also sign the
// person out of the other apps that share this Supabase project.
const signOut = () => supabase.auth.signOut({ scope: 'local' })

export default function App() {
  // undefined while the saved session is being read, null when signed out
  const [userId, setUserId] = useState(undefined)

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
          <Route path="people/:id" element={<ProfilePage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </SessionProvider>
  )
}
