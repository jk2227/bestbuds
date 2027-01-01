import { useEffect, useState } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import Avatar from '../components/Avatar'
import Composer from '../components/Composer'
import ConfirmButton from '../components/ConfirmButton'
import EditProfile from '../components/EditProfile'
import FriendButton from '../components/FriendButton'
import FriendList from '../components/FriendList'
import PhotoGallery from '../components/PhotoGallery'
import PostList from '../components/PostList'
import ShareButton from '../components/ShareButton'
import StatusBubble from '../components/StatusBubble'
import * as api from '../lib/api'
import { formatBirthday } from '../lib/birthdays'
import { useSession } from '../lib/session'

export default function ProfilePage() {
  const { id } = useParams()
  return <Profile key={id} id={id} />
}

function Profile({ id }) {
  const { me, linkTo, pokes } = useSession()
  const [person, setPerson] = useState(undefined)
  const [version, setVersion] = useState(0)
  // ?edit=birthday opens the form, which is where birthday suggestions lead.
  const [params, setParams] = useSearchParams()
  const isMe = id === me.id
  const editing = isMe && params.has('edit')
  const setEditing = (on) => setParams(on ? { edit: 'profile' } : {}, { replace: true })
  const streak = pokes.streakWith(id)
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
  }, [id, version, isFriend])

  if (person === undefined) return <p className="muted">Loading…</p>
  if (person === null) return <p>This person couldn't be found.</p>

  return (
    <>
      <section className="box">
        <h1 className="box-title">{isMe ? 'Your profile' : 'Profile'}</h1>
        {editing ? (
          <EditProfile
            person={person}
            focusBirthday={params.get('edit') === 'birthday'}
            onCancel={() => setEditing(false)}
            onSaved={() => {
              setEditing(false)
              setVersion((v) => v + 1)
            }}
          />
        ) : (
          <div className="box-body profile-head">
            <Avatar key={person.avatar_url} person={person} size={72} />
            <div>
              <h2>{person.name}</h2>
              <StatusBubble
                status={person.status}
                editable={isMe}
                onChanged={() => setVersion((v) => v + 1)}
              />
              {person.birthday && <p>Birthday: {formatBirthday(person.birthday)}</p>}
              {isFriend && streak > 1 && <p>Poke streak: {streak} in a row</p>}
              <div className="actions">
                {isMe && <button onClick={() => setEditing(true)}>Edit profile</button>}
                {!isMe && <FriendButton person={person} />}
                <ShareButton path={`/people/${id}`} title={`${person.name} on bestbuds`} />
              </div>
            </div>
          </div>
        )}
      </section>
      {(isMe || isFriend) && <FriendList person={person} />}
      <PhotoGallery key={`photos-${isFriend}-${version}`} person={person} isMe={isMe} />
      {(isMe || isFriend) && (
        <Composer wall={isMe ? undefined : person} onPosted={() => setVersion((v) => v + 1)} />
      )}
      <PostList
        key={`${isFriend}-${version}`}
        profileId={id}
        empty={
          isMe
            ? "You haven't posted anything yet."
            : isFriend
              ? `Nothing here yet. Leave ${person.name} the first post.`
              : `You'll see ${person.name}'s posts here once you're friends.`
        }
      />
      {isMe && <DeleteAccount />}
    </>
  )
}

function DeleteAccount() {
  const { me, signOut } = useSession()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  const remove = async () => {
    setBusy(true)
    setError(null)
    try {
      await api.deleteAccount(me.id)
      await signOut()
    } catch (e) {
      console.error(e)
      setError(`Your account wasn't fully deleted: ${e.message} Please try again.`)
      setBusy(false)
    }
  }

  return (
    <section className="box">
      <h2 className="box-title">Delete account</h2>
      <div className="box-body">
        <p>
          This permanently deletes your bestbuds profile and everything you've added: posts, photos,
          statuses, polls, tags, likes, comments, pokes, friendships and your birthday. It can't be
          undone.
        </p>
        <p>
          <ConfirmButton
            label={busy ? 'Deleting…' : 'Delete my account'}
            question="Delete everything for good?"
            disabled={busy}
            onConfirm={remove}
          />
        </p>
        {error && <p className="error">{error}</p>}
      </div>
    </section>
  )
}
