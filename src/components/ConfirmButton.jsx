import { useState } from 'react'

export default function ConfirmButton({ label, question, disabled, onConfirm }) {
  const [asking, setAsking] = useState(false)
  if (!asking) {
    return (
      <button className="link" disabled={disabled} onClick={() => setAsking(true)}>
        {label}
      </button>
    )
  }
  return (
    <span className="confirm">
      {question}{' '}
      <button
        className="link"
        disabled={disabled}
        onClick={() => {
          setAsking(false)
          onConfirm()
        }}
      >
        Yes
      </button>{' '}
      <button className="link" autoFocus onClick={() => setAsking(false)}>
        No
      </button>
    </span>
  )
}
