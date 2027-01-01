import { useState } from 'react'
import * as api from '../lib/api'
import TagPicker, { TaggedPeople } from './TagPicker'

export default function PostEditor({ post, onSaved, onCancel }) {
  const [body, setBody] = useState(post.body)
  const [tags, setTags] = useState(post.tags)
  const [tagging, setTagging] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const canTag = post.kind === 'post' && !post.wall
  const empty = !body.trim() && post.photos.length === 0

  const save = async (e) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const ids = (people) =>
        people
          .map((p) => p.id)
          .sort()
          .join()
      if (ids(tags) !== ids(post.tags))
        await api.setPostTags(
          post.id,
          tags.map((p) => p.id),
        )
      const saved = body.trim() === post.body ? {} : await api.editPost(post.id, body.trim())
      onSaved({ ...saved, tags })
    } catch (err) {
      console.error(err)
      setError(`Couldn't save: ${err.message}`)
      setBusy(false)
    }
  }

  return (
    <form className="editor" onSubmit={save}>
      <textarea
        autoFocus
        rows={3}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        aria-label="Edit post text"
        maxLength={post.kind === 'status' ? 200 : 5000}
      />
      {canTag && <TaggedPeople tagged={tags} onChange={setTags} />}
      {canTag && tagging && <TagPicker tagged={tags} onChange={setTags} />}
      <div className="actions">
        {canTag && (
          <button type="button" aria-expanded={tagging} onClick={() => setTagging(!tagging)}>
            {tagging ? 'Done tagging' : 'Change tags'}
          </button>
        )}
        <button className="primary" disabled={busy || empty}>
          {busy ? 'Saving…' : 'Save'}
        </button>
        <button type="button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
      {error && <p className="error">{error}</p>}
    </form>
  )
}
