import { useState } from 'react'
import { useSession } from '../lib/session'
import { usePush } from '../lib/usePush'
import PushSettings from './PushSettings'

// Offers notifications on the feed until they're on or the person says not now.
export default function PushPrompt() {
  const { me } = useSession()
  const { status } = usePush()
  const key = `bestbuds_no_push_${me.id}`
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(key) !== null)
  if (dismissed || !['off', 'install'].includes(status)) return null

  const dismiss = () => {
    localStorage.setItem(key, '1')
    setDismissed(true)
  }

  return (
    <section className="box">
      <h2 className="box-title">Don't miss a poke</h2>
      <div className="box-body">
        <PushSettings />
        <p>
          <button className="link" onClick={dismiss}>
            Close this
          </button>
        </p>
      </div>
    </section>
  )
}
