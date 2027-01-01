import { useEffect, useState } from 'react'
import * as push from './push'

// status is null until known, then one of those in pushStatus().
export function usePush() {
  const [status, setStatus] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  useEffect(() => {
    push.pushStatus().then(setStatus, () => setStatus('unsupported'))
  }, [])

  const act = async (action) => {
    setBusy(true)
    setError(null)
    try {
      await action()
    } catch (e) {
      console.error(e)
      setError(e.message)
    }
    setStatus(await push.pushStatus().catch(() => 'unsupported'))
    setBusy(false)
  }

  return {
    status,
    busy,
    error,
    act,
    enable: () => act(push.enablePush),
    disable: () => act(push.disablePush),
  }
}
