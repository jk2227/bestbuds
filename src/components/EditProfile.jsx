import { useEffect, useRef, useState } from 'react'
import * as api from '../lib/api'
import { daysInMonth, MONTHS } from '../lib/birthdays'
import { prepareAvatar } from '../lib/images'
import { useSession } from '../lib/session'
import Avatar from './Avatar'
import PushSettings from './PushSettings'

// Off while the digest's emails go to spam. See "Email digest" in the README.
const EMAILS = import.meta.env.VITE_EMAIL_DIGEST === 'on'

export default function EditProfile({ person, focusBirthday, onSaved, onCancel }) {
  const { updateMe, setMyBirthday } = useSession()
  const [name, setName] = useState(person.name)
  const [picture, setPicture] = useState(null) // null to keep, 'google', or { blob, url }
  const [month, setMonth] = useState(person.birthday?.month ?? 0)
  const [day, setDay] = useState(person.birthday?.day ?? 0)
  const [digest, setDigest] = useState(null) // null until loaded
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const fileInput = useRef(null)
  const custom = person.avatar_url?.startsWith('/api/avatar')

  useEffect(() => () => picture?.url && URL.revokeObjectURL(picture.url), [picture])

  useEffect(() => {
    if (EMAILS) api.getDigest(person.id).then(setDigest, console.error)
  }, [person.id])

  const pick = async (e) => {
    const [file] = e.target.files
    e.target.value = ''
    if (!file) return
    setError(null)
    try {
      const blob = await prepareAvatar(file)
      setPicture({ blob, url: URL.createObjectURL(blob) })
    } catch (err) {
      setError(err.message)
    }
  }

  const changeMonth = (value) => {
    setMonth(value)
    if (!value) setDay(0)
    else if (day > daysInMonth(value)) setDay(daysInMonth(value))
  }

  const save = async (e) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const avatar = picture === 'google' ? 'google' : picture && picture.blob
      updateMe(await api.updateProfile({ name: name.trim(), avatar }))
      const birthday = month ? { month, day } : null
      await api.setBirthday(person.id, birthday)
      setMyBirthday(birthday)
      if (digest !== null) await api.setDigest(person.id, digest)
      onSaved()
    } catch (err) {
      console.error(err)
      setError(`Couldn't save: ${err.message}`)
      setBusy(false)
    }
  }

  return (
    <form className="box-body edit-profile" onSubmit={save}>
      <div className="person-row">
        {picture === 'google' ? (
          <span className="muted">Your Google picture</span>
        ) : (
          <Avatar
            key={picture?.url ?? 'current'}
            person={picture ? { ...person, avatar_url: picture.url } : person}
            size={72}
          />
        )}
        <span className="actions">
          <input
            ref={fileInput}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif"
            hidden
            aria-label="Profile picture"
            onChange={pick}
          />
          <button type="button" disabled={busy} onClick={() => fileInput.current.click()}>
            Change picture
          </button>
          {(custom || picture) && picture !== 'google' && (
            <button type="button" disabled={busy} onClick={() => setPicture('google')}>
              Use my Google picture
            </button>
          )}
        </span>
      </div>
      <label>
        Name
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={80}
          autoComplete="name"
        />
      </label>
      <fieldset>
        <legend>Birthday</legend>
        <span className="actions">
          <select
            aria-label="Birthday month"
            autoFocus={focusBirthday}
            value={month}
            onChange={(e) => changeMonth(Number(e.target.value))}
          >
            <option value={0}>Not set</option>
            {MONTHS.map((label, i) => (
              <option key={label} value={i + 1}>
                {label}
              </option>
            ))}
          </select>
          {month > 0 && (
            <select
              aria-label="Birthday day"
              value={day}
              onChange={(e) => setDay(Number(e.target.value))}
            >
              <option value={0}>Day</option>
              {Array.from({ length: daysInMonth(month) }, (_, i) => (
                <option key={i} value={i + 1}>
                  {i + 1}
                </option>
              ))}
            </select>
          )}
        </span>
        <p className="muted">
          Only your friends see this, and they'll get a post about it. No year needed.
        </p>
      </fieldset>
      {EMAILS && (
        <>
          <label className="check">
            <input
              type="checkbox"
              checked={digest ?? false}
              disabled={digest === null}
              onChange={(e) => setDigest(e.target.checked)}
            />
            Email me what I missed, at most once a day
          </label>
          <p className="muted">
            Emails come from app.bestbuds@gmail.com. If one lands in spam, press Report not spam and
            add the address to your contacts.
          </p>
        </>
      )}
      <fieldset>
        <legend>Notifications</legend>
        <PushSettings />
      </fieldset>
      <div className="actions">
        <button className="primary" disabled={busy || !name.trim() || (month > 0 && !day)}>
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
