import { useState } from 'react'

// Shares a link, never the content: whoever opens it has to sign in and only
// sees what they're already allowed to.
export default function ShareButton({ path, title, className }) {
  const [note, setNote] = useState(null)
  const url = window.location.origin + path

  const share = async () => {
    try {
      if (navigator.share && window.matchMedia('(pointer: coarse)').matches) {
        await navigator.share({ title, url })
        return
      }
      await navigator.clipboard.writeText(url)
      setNote('Link copied')
      setTimeout(() => setNote(null), 2500)
    } catch (e) {
      if (e.name !== 'AbortError') setNote(`Copy this link: ${url}`)
    }
  }

  return (
    <span>
      <button className={className} onClick={share}>
        Share
      </button>{' '}
      <span role="status" className="muted">
        {note}
      </span>
    </span>
  )
}
