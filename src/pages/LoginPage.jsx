import { useState } from 'react'
import { supabase } from '../lib/supabase'

export default function LoginPage() {
  // Supabase reports a cancelled or failed Google sign-in in the URL.
  const [error, setError] = useState(() => {
    const params = new URLSearchParams(window.location.search || window.location.hash.slice(1))
    return params.get('error_description')
  })

  const signIn = async () => {
    setError(null)
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: window.location.origin },
    })
    if (error) setError(error.message)
  }

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <span className="wordmark">[ ogfb ]</span>
        </div>
      </header>
      <main className="login box">
        <h1 className="box-title">Welcome to ogfb</h1>
        <div className="box-body">
          <p>Your friends, their posts, newest first. That's the whole thing.</p>
          <ul>
            <li>Add people you know as friends</li>
            <li>Post text and photos, and tag friends in them</li>
            <li>Only your friends, and anyone you tag, see what you post</li>
          </ul>
          <button className="primary" onClick={signIn}>
            Sign in with Google
          </button>
          {error && <p className="error">{error}</p>}
          <a href="/privacy.html">Privacy</a>
        </div>
      </main>
    </>
  )
}
