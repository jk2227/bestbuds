import { Link, NavLink, Outlet } from 'react-router-dom'
import Brand from './Brand'
import { useSession } from '../lib/session'

export default function Layout() {
  const { me, received, pokes, signOut } = useSession()
  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <Link to="/" className="wordmark">
            <Brand />
          </Link>
          <nav>
            <NavLink to="/" end>
              Feed
              {pokes.received.length > 0 && (
                <span className="badge" aria-label={`${pokes.received.length} new pokes`}>
                  {pokes.received.length}
                </span>
              )}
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
        </div>
      </header>
      <main className="page">
        <Outlet />
      </main>
    </>
  )
}
