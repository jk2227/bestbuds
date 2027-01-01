import { Link } from 'react-router-dom'
import Avatar from './Avatar'

export default function PersonRow({ person, children }) {
  return (
    <div className="person-row">
      <Avatar person={person} />
      <Link className="person-name" to={`/people/${person.id}`}>
        {person.name}
      </Link>
      {children}
    </div>
  )
}
