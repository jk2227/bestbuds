import { NavLink } from 'react-router-dom'
import { useSession } from '../lib/session'

export default function Bell() {
  const { unreadCount } = useSession()
  const label = unreadCount ? `Notifications, ${unreadCount} unread` : 'Notifications'
  return (
    <NavLink to="/notifications" className="bell" aria-label={label} title={label}>
      <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
        <path
          d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15zM10 21h4"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      {unreadCount > 0 && <span className="badge">{unreadCount}</span>}
    </NavLink>
  )
}
