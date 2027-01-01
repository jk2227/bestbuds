import { useState } from 'react'
import * as api from '../lib/api'
import { usePush } from '../lib/usePush'

// Turns notifications on or off for the device you're on.
export default function PushSettings() {
  const { status, busy, error, act, enable, disable } = usePush()
  const [tested, setTested] = useState(false)
  if (status === null) return null

  const test = () =>
    act(async () => {
      const { sent } = await api.testPush()
      if (!sent) throw new Error("That didn't go through. Turn notifications off and on again.")
      setTested(true)
    })

  return (
    <div className="push">
      {status === 'on' && (
        <>
          <p>Notifications are on for this device.</p>
          <span className="actions">
            <button type="button" disabled={busy} onClick={test}>
              Send a test
            </button>
            <button type="button" disabled={busy} onClick={disable}>
              Turn off
            </button>
          </span>
          {tested && <p className="muted">Sent. It should show up in a few seconds.</p>}
        </>
      )}
      {status === 'off' && (
        <>
          <p>Get a notification on this device when a friend pokes you, comments or tags you.</p>
          <span className="actions">
            <button type="button" className="primary" disabled={busy} onClick={enable}>
              Turn on notifications
            </button>
          </span>
        </>
      )}
      {status === 'install' && <InstallSteps />}
      {status === 'blocked' && (
        <p className="muted">
          Notifications are blocked for bestbuds on this device. You can allow them in your browser's
          settings for this site, then reload.
        </p>
      )}
      {status === 'unsupported' && (
        <p className="muted">This browser can't show notifications from websites.</p>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  )
}

function InstallSteps() {
  return (
    <>
      <p>To get notifications on an iPhone or iPad, add bestbuds to your home screen first:</p>
      <ol>
        <li>In Safari, tap the Share button.</li>
        <li>Choose Add to Home Screen.</li>
        <li>Open bestbuds from its new icon, sign in, and turn on notifications.</li>
      </ol>
    </>
  )
}
