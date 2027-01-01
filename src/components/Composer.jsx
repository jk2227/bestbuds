import { useEffect, useRef, useState } from 'react'
import * as api from '../lib/api'
import { googlePhotosEnabled } from '../lib/googlePhotos'
import { preparePhoto } from '../lib/images'
import { useSession } from '../lib/session'
import { useGooglePhotos } from '../lib/useGooglePhotos'

const MAX_PHOTOS = 10

export default function Composer({ onPosted }) {
  const { me, friends } = useSession()
  const [body, setBody] = useState('')
  const [photos, setPhotos] = useState([]) // [{ blob, url }]
  const [tagged, setTagged] = useState([])
  const [tagging, setTagging] = useState(false)
  const [busy, setBusy] = useState(null) // null | 'photos' | 'posting'
  const [error, setError] = useState(null)
  const fileInput = useRef(null)

  // Release previews that are still around when the composer goes away.
  const latest = useRef(photos)
  latest.current = photos
  useEffect(() => () => latest.current.forEach((p) => URL.revokeObjectURL(p.url)), [])

  const addBlobs = (blobs) => {
    const room = MAX_PHOTOS - latest.current.length
    const added = blobs.slice(0, room).map((blob) => ({ blob, url: URL.createObjectURL(blob) }))
    setPhotos((list) => [...list, ...added])
  }

  const google = useGooglePhotos({ userId: me.id, onPhotos: addBlobs, onError: setError })

  const addFiles = async (e) => {
    const files = [...e.target.files]
    e.target.value = '' // so the same file can be picked again
    const room = MAX_PHOTOS - photos.length
    setError(files.length > room ? `A post can have up to ${MAX_PHOTOS} photos.` : null)
    setBusy('photos')
    for (const file of files.slice(0, room)) {
      try {
        addBlobs([await preparePhoto(file)])
      } catch (err) {
        setError(err.message)
      }
    }
    setBusy(null)
  }

  const removePhoto = (photo) => {
    URL.revokeObjectURL(photo.url)
    setPhotos((list) => list.filter((p) => p !== photo))
  }

  const toggleTag = (person) =>
    setTagged((list) =>
      list.some((p) => p.id === person.id)
        ? list.filter((p) => p.id !== person.id)
        : [...list, person],
    )

  const submit = async (e) => {
    e.preventDefault()
    setBusy('posting')
    setError(null)
    try {
      await api.createPost({
        me: me.id,
        body,
        photos: photos.map((p) => p.blob),
        tagIds: tagged.map((p) => p.id),
      })
      photos.forEach((p) => URL.revokeObjectURL(p.url))
      setBody('')
      setPhotos([])
      setTagged([])
      setTagging(false)
      onPosted()
    } catch (err) {
      console.error(err)
      setError(`Couldn't post: ${err.message}`)
    }
    setBusy(null)
  }

  return (
    <form className="box composer" onSubmit={submit}>
      <h1 className="box-title">New post</h1>
      <div className="box-body">
        <textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder={`What are you up to, ${me.name.split(' ')[0]}?`}
          aria-label="Post text"
          rows={3}
          maxLength={5000}
        />
        {photos.length > 0 && (
          <ul className="previews">
            {photos.map((photo, i) => (
              <li key={photo.url}>
                <img src={photo.url} alt={`Photo ${i + 1}`} />
                <button
                  type="button"
                  aria-label={`Remove photo ${i + 1}`}
                  disabled={busy !== null}
                  onClick={() => removePhoto(photo)}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
        {tagged.length > 0 && (
          <p className="tagged">
            With{' '}
            {tagged.map((p) => (
              <button
                type="button"
                className="chip"
                key={p.id}
                aria-label={`Remove tag: ${p.name}`}
                onClick={() => toggleTag(p)}
              >
                {p.name} ×
              </button>
            ))}
          </p>
        )}
        {tagging && <TagPicker friends={friends} tagged={tagged} onToggle={toggleTag} />}
        {google.state && <GooglePhotosStatus state={google.state} onCancel={google.cancel} />}
        <div className="composer-actions">
          <input
            ref={fileInput}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif"
            multiple
            hidden
            onChange={addFiles}
          />
          <button
            type="button"
            disabled={busy !== null || photos.length >= MAX_PHOTOS}
            onClick={() => fileInput.current.click()}
          >
            {busy === 'photos' ? 'Adding…' : 'Add photos'}
          </button>
          {googlePhotosEnabled && (
            <button
              type="button"
              disabled={busy !== null || google.state !== null || photos.length >= MAX_PHOTOS}
              onClick={() => {
                setError(null)
                google.start(MAX_PHOTOS - photos.length)
              }}
            >
              Google Photos
            </button>
          )}
          <button type="button" aria-expanded={tagging} onClick={() => setTagging(!tagging)}>
            {tagging ? 'Done tagging' : 'Tag friends'}
          </button>
          <button
            className="primary"
            disabled={
              busy !== null || google.state !== null || (!body.trim() && photos.length === 0)
            }
          >
            {busy === 'posting' ? 'Posting…' : 'Post'}
          </button>
        </div>
        {error && <p className="error">{error}</p>}
      </div>
    </form>
  )
}

function GooglePhotosStatus({ state, onCancel }) {
  return (
    <p className="google-status" role="status">
      {state.step === 'connecting' && 'Connecting to Google Photos…'}
      {state.step === 'picking' && (
        <span>
          Choose photos in the Google Photos tab and press Done. They'll appear here. No tab?{' '}
          <a href={state.url} target="_blank" rel="noreferrer">
            Open Google Photos
          </a>
        </span>
      )}
      {state.step === 'importing' && 'Adding your photos…'}
      <button type="button" onClick={onCancel}>
        Cancel
      </button>
    </p>
  )
}

function TagPicker({ friends, tagged, onToggle }) {
  const [filter, setFilter] = useState('')
  if (friends.length === 0) return <p className="muted">You can tag people once you're friends.</p>

  const matches = friends.filter(({ person }) =>
    person.name.toLowerCase().includes(filter.trim().toLowerCase()),
  )
  return (
    <div className="tag-picker">
      <input
        type="search"
        autoFocus
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
        placeholder="Filter friends"
        aria-label="Filter friends"
      />
      <div className="tag-options">
        {matches.map(({ person }) => (
          <label key={person.id}>
            <input
              type="checkbox"
              checked={tagged.some((p) => p.id === person.id)}
              onChange={() => onToggle(person)}
            />
            {person.name}
          </label>
        ))}
        {matches.length === 0 && <p className="muted">No friends match.</p>}
      </div>
    </div>
  )
}
