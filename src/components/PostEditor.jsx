import { useState } from 'react'
import * as api from '../lib/api'

export default function PostEditor({ post, onSaved, onCancel }) {
  const [body, setBody] = useState(post.body)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const empty = !body.trim() && post.photos.length === 0

  const save = async (e) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      onSaved(await api.editPost(post.id, body.trim()))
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
      <div className="actions">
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
