import { useState } from 'react'
import * as api from '../lib/api'

export default function StatusBubble({ status, editable, onChanged }) {
  const [editing, setEditing] = useState(false)
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  if (!status && !editable) return null

  const save = async (text) => {
    setBusy(true)
    setError(null)
    try {
      await api.setStatus(text)
      setEditing(false)
      setBody('')
      onChanged()
    } catch (e) {
      console.error(e)
      setError(e.message)
    }
    setBusy(false)
  }

  return (
    <div>
      <div className="bubble" aria-label="Status">
        {editing ? (
          <form
            className="search"
            onSubmit={(e) => {
              e.preventDefault()
              save(body)
            }}
          >
            <input
              type="text"
              autoFocus
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder="What are you thinking?"
              aria-label="Your status"
              maxLength={200}
            />
            <button className="primary" disabled={busy || !body.trim()}>
              Set
            </button>
          </form>
        ) : (
          (status?.body ?? <span className="muted">No status right now</span>)
        )}
      </div>
      {editable && (
        <p className="post-meta bubble-actions">
          <button className="link" disabled={busy} onClick={() => setEditing(!editing)}>
            {editing ? 'Cancel' : status ? 'Change status' : 'Set a status'}
          </button>
          {status && !editing && (
            <button className="link" disabled={busy} onClick={() => save('')}>
              Clear
            </button>
          )}
        </p>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  )
}
