import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import * as api from '../lib/api'
import { useSession } from '../lib/session'
import FriendButton from './FriendButton'
import PersonRow from './PersonRow'

// For now this is simply everyone on sixdegrees you have no connection to yet, newest
// first. With a limit it shows a few and links to the rest.
export default function Suggestions({ limit }) {
  const { me, linkTo } = useSession()
  const [people, setPeople] = useState([])

  useEffect(() => {
    let current = true
    api.listPeople().then(
      // Filtered once, on load, so someone you just added stays put with a
      // "Cancel request" button instead of vanishing.
      (all) => current && setPeople(all.filter((p) => p.id !== me.id && !linkTo(p.id))),
      console.error, // a missing suggestion box isn't worth an error message
    )
    return () => {
      current = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me.id])

  if (people.length === 0) return null
  const shown = limit ? people.slice(0, limit) : people
  return (
    <section className="box">
      <h2 className="box-title">People on sixdegrees</h2>
      <div className="box-body">
        {shown.map((person) => (
          <PersonRow key={person.id} person={person}>
            <FriendButton person={person} />
          </PersonRow>
        ))}
        {shown.length < people.length && <Link to="/friends">See everyone</Link>}
      </div>
    </section>
  )
}
