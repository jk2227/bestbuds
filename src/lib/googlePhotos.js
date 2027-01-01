// Google Photos Picker: the user chooses photos in Google's own window and the
// app gets access to those only. https://developers.google.com/photos/picker

const CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID
const SCOPE = 'https://www.googleapis.com/auth/photospicker.mediaitems.readonly'
const API = 'https://photospicker.googleapis.com/v1'

export const googlePhotosEnabled = Boolean(CLIENT_ID)

// Thrown when the user backs out, which needs no error message.
export class Cancelled extends Error {}

// Access token ---------------------------------------------------------------

let gisScript = null
let saved = null // { userId, token, expiresAt }, in memory only

function loadGis() {
  gisScript ??= new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'https://accounts.google.com/gsi/client'
    script.onload = resolve
    script.onerror = () => {
      gisScript = null
      script.remove()
      reject(new Error("Couldn't load Google sign-in. Check your connection or ad blocker."))
    }
    document.head.append(script)
  })
  return gisScript
}

// Tied to the ogfb user, so signing in as someone else in the same tab never
// reuses the previous person's Google Photos access.
export async function connect(userId) {
  if (saved?.userId === userId && saved.expiresAt > Date.now()) return saved.token
  await loadGis()
  const oauth2 = window.google.accounts.oauth2
  return new Promise((resolve, reject) => {
    const client = oauth2.initTokenClient({
      client_id: CLIENT_ID,
      scope: SCOPE,
      include_granted_scopes: false,
      callback: (response) => {
        if (response.error === 'access_denied') return reject(new Cancelled())
        if (response.error) return reject(new Error(response.error_description ?? response.error))
        if (!oauth2.hasGrantedAllScopes(response, SCOPE)) {
          return reject(new Error('Google Photos access was left unticked, so nothing was connected.'))
        }
        // Renew a minute early so a token doesn't expire mid-import.
        const expiresAt = Date.now() + (Number(response.expires_in) - 60) * 1000
        saved = { userId, token: response.access_token, expiresAt }
        resolve(saved.token)
      },
      error_callback: (error) =>
        reject(
          error.type === 'popup_closed'
            ? new Cancelled()
            : error.type === 'popup_failed_to_open'
              ? new Error('Your browser blocked the Google window. Allow pop-ups and try again.')
              : new Error(error.message ?? "Couldn't connect to Google."),
        ),
    })
    client.requestAccessToken()
  })
}

// Picker sessions ------------------------------------------------------------

async function call(token, path, options = {}) {
  const response = await fetch(`${API}/${path}`, {
    ...options,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
  })
  const body = await response.json().catch(() => ({}))
  if (response.ok) return body
  if (response.status === 401) saved = null
  const error = new Error(body.error?.message ?? `Google Photos error ${response.status}`)
  error.status = body.error?.status ?? String(response.status)
  throw error
}

export async function createSession(token, maxItems) {
  try {
    return await call(token, 'sessions', {
      method: 'POST',
      body: JSON.stringify({ pickingConfig: { maxItemCount: String(maxItems) } }),
    })
  } catch (error) {
    if (error.status !== 'FAILED_PRECONDITION') throw error
    throw new Error("This Google account doesn't have Google Photos set up.")
  }
}

// Google limits open sessions per user, so close each one when done with it.
export const deleteSession = (token, id) =>
  call(token, `sessions/${id}`, { method: 'DELETE' }).catch(() => {})

const seconds = (duration, fallback) => (parseFloat(duration) || fallback) * 1000

// Resolves once the user presses Done in Google Photos.
export async function waitForPick(token, session, signal) {
  const deadline = Date.now() + seconds(session.pollingConfig?.timeoutIn, 1800)
  let current = session
  while (!current.mediaItemsSet) {
    if (Date.now() > deadline) throw new Error('Google Photos timed out. Please try again.')
    await pause(seconds(current.pollingConfig?.pollInterval, 5), signal)
    try {
      current = await call(token, `sessions/${session.id}`, { signal })
    } catch (error) {
      signal.throwIfAborted()
      if (error.status) throw error // an answer from Google; anything else is a network blip
    }
  }
}

function pause(ms, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const stop = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop)
      resolve()
    }, ms)
    signal.addEventListener('abort', stop, { once: true })
  })
}

// A session holds at most 10 items here, so one page is always enough.
export async function listPicked(token, sessionId, signal) {
  const query = new URLSearchParams({ sessionId, pageSize: '100' })
  return (await call(token, `mediaItems?${query}`, { signal })).mediaItems ?? []
}

export async function downloadPhoto(token, { mediaFile }, signal) {
  const response = await fetch('/api/google-photo', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ baseUrl: mediaFile.baseUrl }),
    signal,
  })
  if (!response.ok) {
    const { message } = await response.json().catch(() => ({}))
    throw new Error(message ?? `Couldn't fetch "${mediaFile.filename}"`)
  }
  return new File([await response.blob()], mediaFile.filename ?? 'photo')
}
