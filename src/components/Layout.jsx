import { Link, NavLink, Outlet } from 'react-router-dom'
import Bell from './Bell'
import Brand from './Brand'
import { useSession } from '../lib/session'

export default function Layout() {
  const { me, received, signOut } = useSession()
  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <Link to="/" className="wordmark">
            <Brand />
          </Link>
          <nav>
            {/* On the home screen there's no reload button, so Feed doubles as one. */}
            <NavLink
              to="/"
              end
              onClick={() => window.location.pathname === '/' && window.location.reload()}
            >
              Feed
            </NavLink>
            <NavLink to="/friends">
              Friends
              {received.length > 0 && (
                <span className="badge" aria-label={`${received.length} new requests`}>
                  {received.length}
                </span>
              )}
            </NavLink>
            <NavLink to={`/people/${me.id}`}>Profile</NavLink>
            <button onClick={signOut}>Sign out</button>
          </nav>
          <Bell />
        </div>
      </header>
      <main className="page">
        <Outlet />
      </main>
    </>
  )
}
