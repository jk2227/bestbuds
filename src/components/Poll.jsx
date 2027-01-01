import { useState } from 'react'
import * as api from '../lib/api'
import { useSession } from '../lib/session'
import ConfirmButton from './ConfirmButton'

const MAX_OPTIONS = 10

export default function Poll({ post, onChanged }) {
  const { me } = useSession()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const isMine = (v) => v.person.id === me.id
  const mine = post.votes.filter(isMine).map((v) => v.option_id)
  const people = new Set(post.votes.map((v) => v.person.id)).size
  const canAdd =
    (post.poll_open || post.author.id === me.id) && post.options.length < MAX_OPTIONS

  const act = async (action) => {
    setBusy(true)
    setError(null)
    try {
      await action()
      return true
    } catch (e) {
      console.error(e)
      setError(e.message)
      return false
    } finally {
      setBusy(false)
    }
  }

  const choose = (optionId) =>
    act(async () => {
      const undo = mine.includes(optionId)
      await (undo ? api.removeVote(optionId, me.id) : api.vote(optionId))
      onChanged((p) => {
        const kept = p.votes.filter(
          (v) => !isMine(v) || (p.poll_multiple && v.option_id !== optionId),
        )
        return { ...p, votes: undo ? kept : [...kept, { option_id: optionId, person: me }] }
      })
    })

  const add = (label) =>
    act(async () => {
      const id = await api.addPollOption(post.id, label)
      onChanged((p) => ({ ...p, options: [...p.options, { id, label, adder: me }] }))
    })

  const remove = (optionId) =>
    act(async () => {
      await api.removePollOption(optionId)
      onChanged((p) => ({
        ...p,
        options: p.options.filter((o) => o.id !== optionId),
        votes: p.votes.filter((v) => v.option_id !== optionId),
      }))
    })

  return (
    <div className="poll">
      {post.options.map(({ id, label, adder }) => {
        const voters = post.votes.filter((v) => v.option_id === id).map((v) => v.person)
        const names = voters.map((p) => (p.id === me.id ? 'You' : p.name)).join(', ')
        return (
          <div key={id}>
            <button
              className="poll-option"
              aria-pressed={mine.includes(id)}
              disabled={busy}
              onClick={() => choose(id)}
            >
              <span
                className="poll-bar"
                style={{ width: `${people ? (voters.length / people) * 100 : 0}%` }}
              />
              <span className="poll-label">{label}</span>
              <span>{voters.length}</span>
            </button>
            {names && <p className="likes">{names}</p>}
            {adder && (
              <p className="post-meta">
                <span>Added by {adder.id === me.id ? 'you' : adder.name}</span>
                {[adder.id, post.author.id].includes(me.id) && (
                  <ConfirmButton
                    label="Remove"
                    question="Remove this choice and its votes?"
                    disabled={busy}
                    onConfirm={() => remove(id)}
                  />
                )}
              </p>
            )}
          </div>
        )
      })}
      {canAdd && <AddChoice busy={busy} onAdd={add} />}
      <p className="likes">
        {people === 1 ? '1 person' : `${people} people`} voted.{' '}
        {post.poll_multiple ? 'Pick as many as you like.' : 'Pick one.'} Everyone here can see who
        voted.
      </p>
      {error && <p className="error">{error}</p>}
    </div>
  )
}

function AddChoice({ busy, onAdd }) {
  const [label, setLabel] = useState(null) // null until they ask to add one

  if (label === null) {
    return (
      <button className="link add-choice" onClick={() => setLabel('')}>
        Add a choice
      </button>
    )
  }
  return (
    <form
      className="search"
      onSubmit={async (e) => {
        e.preventDefault()
        if (await onAdd(label.trim())) setLabel(null)
      }}
    >
      <input
        type="text"
        autoFocus
        value={label}
        onChange={(e) => setLabel(e.target.value)}
        placeholder="Your choice"
        aria-label="New choice"
        maxLength={100}
      />
      <button disabled={busy || !label.trim()}>Add</button>
      <button type="button" disabled={busy} onClick={() => setLabel(null)}>
        Cancel
      </button>
    </form>
  )
}
