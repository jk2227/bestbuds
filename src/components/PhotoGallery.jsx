import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import * as api from '../lib/api'

const PREVIEW = 8
const KINDS = { all: 'All', uploaded: 'Uploaded', tagged: 'Tagged' }

// Photos the person posted or is tagged in, out of the posts you can see.
export default function PhotoGallery({ person, isMe }) {
  const [kind, setKind] = useState('all')
  const [photos, setPhotos] = useState(null)
  const [next, setNext] = useState(null) // where the following page starts, if there is one
  const [expanded, setExpanded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  useEffect(() => {
    let current = true
    setError(null)
    api.listPhotos({ personId: person.id, kind }).then(
      (page) => {
        if (!current) return
        setPhotos(page.photos)
        setNext(page.next)
      },
      (e) => {
        console.error(e)
        if (current) setError(e)
      },
    )
    return () => {
      current = false
    }
  }, [person.id, kind])

  const more = async () => {
    setExpanded(true)
    if (!expanded || !next) return
    setBusy(true)
    setError(null)
    try {
      const page = await api.listPhotos({ personId: person.id, kind, before: next })
      setPhotos((old) => [...old, ...page.photos])
      setNext(page.next)
    } catch (e) {
      console.error(e)
      setError(e)
    }
    setBusy(false)
  }

  // No empty box on other people's profiles, or while the first photos load.
  if (!error && (photos === null || (photos.length === 0 && kind === 'all' && !isMe))) return null

  const shown = expanded ? photos : photos?.slice(0, PREVIEW)
  const canShowMore = photos && (next || shown.length < photos.length)
  return (
    <section className="box" aria-label="Photos">
      <h2 className="box-title">Photos</h2>
      <div className="box-body">
        {(photos?.length > 0 || kind !== 'all') && (
          <span className="actions">
            {Object.entries(KINDS).map(([value, label]) => (
              <button
                key={value}
                className="chip"
                aria-pressed={kind === value}
                onClick={() => setKind(value)}
              >
                {label}
              </button>
            ))}
          </span>
        )}
        {photos?.length === 0 && (
          <p className="muted">
            {kind === 'all' ? "Photos you post or you're tagged in show up here." : 'None yet.'}
          </p>
        )}
        {shown?.length > 0 && (
          <div className="gallery">
            {shown.map(({ path, postId, small }, i) => (
              <Link key={path} to={`/posts/${postId}`}>
                <img src={small} alt={`Photo ${i + 1}, opens its post`} loading="lazy" />
              </Link>
            ))}
          </div>
        )}
        {canShowMore && (
          <button className="link show-all" disabled={busy} onClick={more}>
            {busy ? 'Loading…' : 'Show more'}
          </button>
        )}
        {error && <p className="error">Couldn't load photos: {error.message}</p>}
      </div>
    </section>
  )
}
