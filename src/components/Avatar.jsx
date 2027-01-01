import { useState } from 'react'

export default function Avatar({ person, size = 40 }) {
  const [failed, setFailed] = useState(false)
  const style = { width: size, height: size, fontSize: size * 0.45 }
  if (person.avatar_url && !failed) {
    // Google refuses some avatar requests that carry a referrer.
    return (
      <img
        className="avatar"
        style={style}
        src={person.avatar_url}
        alt=""
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
      />
    )
  }
  return (
    <span className="avatar" style={style} aria-hidden="true">
      {[...person.name][0]?.toUpperCase()}
    </span>
  )
}
