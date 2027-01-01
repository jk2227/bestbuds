import * as api from './api'

const KEY = import.meta.env.VITE_VAPID_PUBLIC_KEY

const isIos = () =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.userAgent.includes('Mac') && navigator.maxTouchPoints > 1) // iPads say they're Macs

const supported = () =>
  Boolean(KEY) && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window

const register = () => navigator.serviceWorker.register('/sw.js')

const currentSubscription = async () =>
  supported() ? ((await (await register()).pushManager.getSubscription()) ?? null) : null

// 'on' | 'off' | 'blocked' | 'install' (iPhone, not on the home screen yet) | 'unsupported'
export async function pushStatus() {
  if (!supported()) return KEY && isIos() ? 'install' : 'unsupported'
  if (Notification.permission === 'denied') return 'blocked'
  return Notification.permission === 'granted' && (await currentSubscription()) ? 'on' : 'off'
}

// Has to be called straight from a click, and ask before anything else: browsers
// ignore the request otherwise.
export async function enablePush() {
  if ((await Notification.requestPermission()) !== 'granted') return
  const { pushManager } = await register()
  await navigator.serviceWorker.ready
  const subscription =
    (await pushManager.getSubscription()) ??
    (await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: KEY }))
  await save(subscription)
}

export async function disablePush() {
  const subscription = await currentSubscription()
  if (!subscription) return
  await api.removePushSubscription(subscription.endpoint)
  await subscription.unsubscribe()
}

// On each visit, in case the browser changed the address or someone else signed in.
export async function refreshPush() {
  if (!supported() || Notification.permission !== 'granted') return
  const subscription = await currentSubscription()
  if (subscription) await save(subscription)
}

function save(subscription) {
  const { endpoint, keys } = subscription.toJSON()
  return api.savePushSubscription(endpoint, keys)
}
