import { useEffect, useState } from 'react'
import { useParams } from 'react-router-dom'
import Avatar from '../components/Avatar'
import FriendButton from '../components/FriendButton'
import PostList from '../components/PostList'
import * as api from '../lib/api'
import { useSession } from '../lib/session'

export default function ProfilePage() {
  const { id } = useParams()
  return <Profile key={id} id={id} />
}

function Profile({ id }) {
  const { me, linkTo } = useSession()
  const [person, setPerson] = useState(undefined)
  const isMe = id === me.id
  const isFriend = linkTo(id)?.state === 'friends'

  useEffect(() => {
    let current = true
    api.getProfile(id).then(
      (p) => current && setPerson(p),
      (e) => {
        console.error(e)
        if (current) setPerson(null)
      },
    )
    return () => {
      current = false
    }
  }, [id])

  if (person === undefined) return <p className="muted">Loading…</p>
  if (person === null) return <p>This person couldn't be found.</p>

  return (
    <>
      <section className="box">
        <h1 className="box-title">{isMe ? 'Your profile' : 'Profile'}</h1>
        <div className="box-body profile-head">
          <Avatar person={person} size={72} />
          <div>
            <h2>{person.name}</h2>
            {!isMe && <FriendButton person={person} />}
          </div>
        </div>
      </section>
      <PostList
        key={String(isFriend)}
        authorId={id}
        empty={
          isMe
            ? "You haven't posted anything yet."
            : isFriend
              ? `${person.name} hasn't posted anything yet.`
              : `You'll see ${person.name}'s posts here once you're friends.`
        }
      />
    </>
  )
}
