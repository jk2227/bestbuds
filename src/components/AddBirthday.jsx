import { Link } from 'react-router-dom'
import { useSession } from '../lib/session'

// Leads to the birthday part of your own profile form.
export default function AddBirthday({ children }) {
  const { me } = useSession()
  return (
    <Link className="button" to={`/people/${me.id}?edit=birthday`}>
      {children}
    </Link>
  )
}
