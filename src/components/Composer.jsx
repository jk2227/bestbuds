import { useEffect, useRef, useState } from 'react'
import * as api from '../lib/api'
import { preparePhoto } from '../lib/images'
import { useSession } from '../lib/session'
import TagPicker, { TaggedPeople } from './TagPicker'

const MAX_PHOTOS = 10
const MAX_CHOICES = 6

const firstName = (person) => person.name.split(' ')[0]

// wall: the friend whose profile this posts to, if it isn't an ordinary post.
export default function Composer({ wall, onPosted }) {
  const { me } = useSession()
  const [body, setBody] = useState('')
  const [photos, setPhotos] = useState([]) // [{ full, small, url }]
  const [tagged, setTagged] = useState([])
  const [tagging, setTagging] = useState(false)
  const [choices, setChoices] = useState(null) // the poll's choices, or null for a normal post
  const [pollRules, setPollRules] = useState({ multiple: true, open: true })
  const [busy, setBusy] = useState(null) // null | 'photos' | 'posting'
  const [error, setError] = useState(null)
  const fileInput = useRef(null)

  // Release previews that are still around when the composer goes away.
  const latest = useRef(photos)
  latest.current = photos
  useEffect(() => () => latest.current.forEach((p) => URL.revokeObjectURL(p.url)), [])

  const addPhotos = async (e) => {
    const files = [...e.target.files]
    e.target.value = '' // so the same file can be picked again
    const room = MAX_PHOTOS - photos.length
    setError(files.length > room ? `A post can have up to ${MAX_PHOTOS} photos.` : null)
    setBusy('photos')
    for (const file of files.slice(0, room)) {
      try {
        const photo = await preparePhoto(file)
        setPhotos((list) => [...list, { ...photo, url: URL.createObjectURL(photo.small) }])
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

  const filled = choices?.map((c) => c.trim()).filter(Boolean)
  const ready = choices ? body.trim() && filled.length >= 2 : body.trim() || photos.length > 0

  const placeholder = choices
    ? 'Ask your friends something'
    : wall
      ? `Write something to ${firstName(wall)}`
      : `What are you up to, ${firstName(me)}?`

  const submit = async (e) => {
    e.preventDefault()
    setBusy('posting')
    setError(null)
    try {
      await (choices
        ? api.createPoll({ question: body, options: filled, ...pollRules })
        : api.createPost({
            me: me.id,
            body,
            photos,
            tagIds: tagged.map((p) => p.id),
            wallId: wall?.id,
          }))
      photos.forEach((p) => URL.revokeObjectURL(p.url))
      setBody('')
      setPhotos([])
      setTagged([])
      setTagging(false)
      setChoices(null)
      onPosted()
    } catch (err) {
      console.error(err)
      setError(`Couldn't post: ${err.message}`)
    }
    setBusy(null)
  }

  return (
    <form className="box composer" onSubmit={submit}>
      <h2 className="box-title">{wall ? `Post on ${wall.name}'s profile` : 'New post'}</h2>
      <div className="box-body">
        <textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder={placeholder}
          aria-label="Post text"
          rows={3}
          maxLength={5000}
        />
        {choices && (
          <PollChoices
            choices={choices}
            onChange={setChoices}
            rules={pollRules}
            onRulesChange={setPollRules}
          />
        )}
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
        <TaggedPeople tagged={tagged} onChange={setTagged} />
        {tagging && <TagPicker tagged={tagged} onChange={setTagged} />}
        <div className="composer-actions">
          <input
            ref={fileInput}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif"
            multiple
            hidden
            onChange={addPhotos}
          />
          {!choices && (
            <>
              <button
                type="button"
                disabled={busy !== null || photos.length >= MAX_PHOTOS}
                onClick={() => fileInput.current.click()}
              >
                {busy === 'photos' ? 'Adding…' : 'Add photos'}
              </button>
              {!wall && (
                <button type="button" aria-expanded={tagging} onClick={() => setTagging(!tagging)}>
                  {tagging ? 'Done tagging' : 'Tag friends'}
                </button>
              )}
            </>
          )}
          {/* A poll is a question and its choices, so it's offered until you add something else. */}
          {!wall && photos.length === 0 && tagged.length === 0 && !tagging && (
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => setChoices(choices ? null : ['', ''])}
            >
              {choices ? 'Remove poll' : 'Add a poll'}
            </button>
          )}
          <button
            className="primary"
            disabled={busy !== null || !ready}
          >
            {busy === 'posting' ? 'Posting…' : 'Post'}
          </button>
        </div>
        {wall && <p className="likes">{firstName(wall)}'s friends will see this.</p>}
        {error && <p className="error">{error}</p>}
      </div>
    </form>
  )
}

function PollChoices({ choices, onChange, rules, onRulesChange }) {
  const set = (i, value) => onChange(choices.map((c, j) => (j === i ? value : c)))
  return (
    <div className="poll-choices">
      {choices.map((choice, i) => (
        <input
          key={i}
          type="text"
          value={choice}
          onChange={(e) => set(i, e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
          placeholder={`Choice ${i + 1}`}
          aria-label={`Choice ${i + 1}`}
          maxLength={100}
        />
      ))}
      {choices.length < MAX_CHOICES && (
        <button type="button" className="link" onClick={() => onChange([...choices, ''])}>
          Add another choice
        </button>
      )}
      <label className="check">
        <input
          type="checkbox"
          checked={rules.multiple}
          onChange={(e) => onRulesChange({ ...rules, multiple: e.target.checked })}
        />
        People can pick more than one
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={rules.open}
          onChange={(e) => onRulesChange({ ...rules, open: e.target.checked })}
        />
        Friends can add choices
      </label>
    </div>
  )
}
