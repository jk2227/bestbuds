import { useEffect, useRef, useState } from 'react'
import * as google from './googlePhotos'
import { preparePhoto } from './images'

// Runs one trip to Google Photos. `state` is null when idle, otherwise
// { step: 'connecting' } | { step: 'picking', url } | { step: 'importing' }.
export function useGooglePhotos({ userId, onPhotos, onError }) {
  const [state, setState] = useState(null)
  const run = useRef(null)

  useEffect(() => () => run.current?.abort(), [])

  const cancel = () => {
    run.current?.abort()
    setState(null)
  }

  const start = async (maxPhotos) => {
    cancel()
    const controller = new AbortController()
    const { signal } = controller
    run.current = controller
    setState({ step: 'connecting' })

    let token, session
    try {
      token = await google.connect(userId)
      signal.throwIfAborted()
      session = await google.createSession(token, maxPhotos)
      signal.throwIfAborted()

      // autoclose: Google shuts its tab when the user is done. Browsers may block
      // this open() after the consent step, so the panel also shows a link.
      const url = `${session.pickerUri}/autoclose`
      window.open(url, '_blank')
      setState({ step: 'picking', url })
      await google.waitForPick(token, session, signal)

      setState({ step: 'importing' })
      const items = await google.listPicked(token, session.id, signal)
      const photos = items.filter((item) => item.type === 'PHOTO')
      const results = await Promise.allSettled(
        photos.map(async (item) => preparePhoto(await google.downloadPhoto(token, item, signal))),
      )
      signal.throwIfAborted()

      onPhotos(results.filter((r) => r.status === 'fulfilled').map((r) => r.value))
      const failed = results.filter((r) => r.status === 'rejected')
      if (failed.length) {
        onError(`${failed.length} of ${photos.length} photos didn't come through: ${failed[0].reason.message}`)
      } else if (photos.length < items.length) {
        onError('Videos were skipped. Posts can only have photos.')
      }
    } catch (error) {
      if (!signal.aborted && !(error instanceof google.Cancelled)) {
        console.error(error)
        onError(error.message)
      }
    }
    if (session) google.deleteSession(token, session.id)
    if (run.current === controller) setState(null)
  }

  return { state, start, cancel }
}
