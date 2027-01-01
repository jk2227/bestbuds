import { useState } from 'react'
import Brand from '../components/Brand'
import { supabase } from '../lib/supabase'

const RETURN_KEY = 'sixdegrees_return_path'

export function takeReturnPath() {
  const path = sessionStorage.getItem(RETURN_KEY)
  sessionStorage.removeItem(RETURN_KEY)
  return path
}

export default function LoginPage() {
  const { pathname } = window.location
  const shared = /^\/(posts|people)\//.test(pathname)
  // Supabase reports a cancelled or failed Google sign-in in the URL.
  const [error, setError] = useState(() => {
    const params = new URLSearchParams(window.location.search || window.location.hash.slice(1))
    return params.get('error_description')
  })

  const signIn = async () => {
    setError(null)
    if (pathname !== '/') sessionStorage.setItem(RETURN_KEY, pathname)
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
          <span className="wordmark">
            <Brand />
          </span>
        </div>
      </header>
      <main className="login box">
        <h1 className="box-title">Welcome to sixdegrees</h1>
        <div className="box-body">
          {shared && <p>Sign in to open the link you were sent.</p>}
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
