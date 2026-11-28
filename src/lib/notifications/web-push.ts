/**
 * Web Push subscription management.
 *
 * React-free core module — safe to import from src/state/session/reducer.ts.
 * The hook layer lives in web-push-hooks.ts. Every public function is a no-op
 * on native (IS_WEB guards, dmeStorage.ts style), so native code paths can
 * call these unconditionally.
 *
 * SCHEMA MIRROR: `WebPushPayload` below must stay in sync with
 * public/sw-push.js (hand-written vanilla service worker). The authoritative
 * definition is docs/web-push-backend-requirements.md §4 — any schema change
 * must update BOTH files and the doc.
 *
 * Backend contract: docs/web-push-backend-requirements.md (fatesky.hukoubook.com).
 */
import {logger} from '#/logger'
import {IS_WEB} from '#/env'

/**
 * VAPID public key, injected at build time (trust anchored in the shipped
 * bundle rather than a runtime API call — see PRD v2 Step 2 / threat model).
 * Default: the fatesky production key pair (private key held by the backend,
 * see docs/web-push-backend-requirements.md §2). Override via
 * EXPO_PUBLIC_VAPID_PUBLIC_KEY for staging.
 */
const WEB_PUSH_VAPID_PUBLIC_KEY: string =
  process.env.EXPO_PUBLIC_VAPID_PUBLIC_KEY ||
  'BGiiE2mWRDwG6rHdlhpXRxRIA_LbDgeGokwr6qoRY3_AOXzzclRmOBcqTizLwRHkfSbeBj-WrYcNH4wpLTs9NTw'

/**
 * fatesky push API base, under the /xrpc/ path space (atproto XRPC NSID
 * convention). Override via EXPO_PUBLIC_PUSH_API_BASE for staging.
 */
const WEB_PUSH_API_BASE: string =
  process.env.EXPO_PUBLIC_PUSH_API_BASE || 'https://fatesky.hukoubook.com/xrpc'

/**
 * XRPC endpoints (docs/web-push-backend-requirements.md §3): register and
 * delete are two distinct NSID paths.
 */
const WEB_PUSH_REGISTER_URL = `${WEB_PUSH_API_BASE}/com.hukoubook.fatesky.push.registerSubscription`
const WEB_PUSH_DELETE_URL = `${WEB_PUSH_API_BASE}/com.hukoubook.fatesky.push.deleteSubscription`

/**
 * Push notification payload sent by the backend (plaintext JSON, encrypted in
 * transit per RFC 8291). Mirror of public/sw-push.js parsing.
 */
export type WebPushPayload = {
  v: 1
  /** The account this notification belongs to (multi-account disambiguation). */
  did: string
  /** app.bsky.notification.listNotifications reason enum. */
  reason: string
  /** at-uri of the notification subject (semantic reference). */
  uri: string
  /** Web path for deep links, e.g. `/profile/handle/post/rkey`. */
  url?: string
  title: string
  body: string
  avatar?: string
  unread?: number
}

export type WebPushSupportReason =
  | 'ok'
  | 'no-push-manager'
  | 'ios-not-installed'
  | 'permission-denied'
  | 'missing-vapid-key'

export type WebPushSupport = {
  supported: boolean
  reason: WebPushSupportReason
}

/**
 * Detection order per PRD v2 Step 2. On iOS, the `Notification` interface is
 * undefined in a regular Safari tab and `Notification.requestPermission()`
 * throws a ReferenceError (not a rejected promise) — hence every Notification
 * access here is feature-checked, and install state is derived from
 * display-mode / navigator.standalone instead of permission state.
 */
export function getWebPushSupport(): WebPushSupport {
  if (!IS_WEB) return {supported: false, reason: 'no-push-manager'}
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    return {supported: false, reason: 'no-push-manager'}
  }
  if (!WEB_PUSH_VAPID_PUBLIC_KEY) {
    return {supported: false, reason: 'missing-vapid-key'}
  }
  if (isIOSLike() && !isStandaloneWebApp()) {
    return {supported: false, reason: 'ios-not-installed'}
  }
  if (
    'Notification' in window &&
    (window as any).Notification.permission === 'denied'
  ) {
    return {supported: false, reason: 'permission-denied'}
  }
  return {supported: true, reason: 'ok'}
}

function isIOSLike(): boolean {
  const ua = navigator.userAgent
  if (/iPhone|iPod/.test(ua)) return true
  // iPadOS 13+ reports itself as Macintosh.
  if (/Macintosh/.test(ua) && (navigator as any).maxTouchPoints > 1) {
    return true
  }
  return false
}

function isStandaloneWebApp(): boolean {
  if (window.matchMedia?.('(display-mode: standalone)').matches) return true
  // Legacy iOS-only flag, set when launched from the home screen.
  return (navigator as any).standalone === true
}

/**
 * Grants must be requested inside a user gesture (browser requirement;
 * Firefox hard-enforces this since 72). Returns 'granted' | 'denied' |
 * 'default' | 'unsupported'.
 */
export async function requestWebPushPermission(): Promise<
  'granted' | 'denied' | 'default' | 'unsupported'
> {
  if (!IS_WEB) return 'unsupported'
  if (!('Notification' in window)) return 'unsupported'
  try {
    return await (window as any).Notification.requestPermission()
  } catch {
    // iOS Safari tab (not installed as home-screen web app) throws a
    // ReferenceError here; treat as unsupported.
    return 'unsupported'
  }
}

export function getWebPushPermissionState(): string {
  if (!IS_WEB || !('Notification' in window)) return 'unsupported'
  return (window as any).Notification.permission
}

/*
 * Per-DID endpoint bookkeeping (localStorage). One browser subscription can
 * serve multiple dids — the endpoint is stored per account so logout can
 * DELETE exactly that (endpoint, did) mapping.
 */
const ENDPOINT_KEY_PREFIX = 'web-push-endpoint:'

function endpointKey(did: string): string {
  return `${ENDPOINT_KEY_PREFIX}${did}`
}

export function getStoredWebPushEndpoint(did: string): string | null {
  if (!IS_WEB) return null
  try {
    return localStorage.getItem(endpointKey(did))
  } catch {
    return null
  }
}

function setStoredWebPushEndpoint(did: string, endpoint: string): void {
  if (!IS_WEB) return
  try {
    localStorage.setItem(endpointKey(did), endpoint)
  } catch {
    // Privacy mode / storage full — best effort.
  }
}

function clearStoredWebPushEndpoint(did: string): void {
  if (!IS_WEB) return
  try {
    localStorage.removeItem(endpointKey(did))
  } catch {
    // Best effort.
  }
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4)
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/')
  const rawData = window.atob(base64)
  const output = new Uint8Array(rawData.length)
  for (let i = 0; i < rawData.length; i++) {
    output[i] = rawData.charCodeAt(i)
  }
  return output
}

async function getWebPushRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (!IS_WEB || !('serviceWorker' in navigator)) return null
  try {
    return (await navigator.serviceWorker.getRegistration('/')) ?? null
  } catch {
    return null
  }
}

/**
 * Subscribe the browser (if needed) and register the (endpoint, did) mapping
 * with the fatesky push API. Returns true when the mapping is registered.
 */
export async function subscribeWebPush({
  did,
  accessJwt,
}: {
  did: string
  accessJwt: string
}): Promise<boolean> {
  if (!IS_WEB) return false
  const support = getWebPushSupport()
  if (!support.supported) {
    logger.debug('web-push: subscribe skipped', {reason: support.reason})
    return false
  }
  try {
    const registration = await getWebPushRegistration()
    if (!registration?.pushManager) {
      logger.debug('web-push: no service worker registration')
      return false
    }
    let subscription = await registration.pushManager.getSubscription()
    if (!subscription) {
      // Chrome dedupes subscribe() per (origin, applicationServerKey) — the
      // same subscription object is shared by every logged-in account.
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(WEB_PUSH_VAPID_PUBLIC_KEY),
      })
    }
    const res = await fetch(WEB_PUSH_REGISTER_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessJwt}`,
      },
      body: JSON.stringify({
        platform: 'web',
        subscription: subscription.toJSON(),
      }),
    })
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`)
    }
    setStoredWebPushEndpoint(did, subscription.endpoint)
    logger.debug('web-push: subscribed', {did})
    return true
  } catch (error) {
    logger.error('web-push: subscribe failed', {message: String(error)})
    return false
  }
}

/**
 * Delete this account's (endpoint, did) mapping on the fatesky push API.
 *
 * Contract (PRD v2 / requirements doc §3.2): the client NEVER guesses whether
 * it holds the last mapping — it unsubscribes locally only when the server
 * reports `remainingReferences === 0`. On failure (e.g. expired JWT) the
 * local endpoint record is kept so a later logout can retry; logout is never
 * blocked by this.
 */
export async function unsubscribeWebPush({
  did,
  accessJwt,
}: {
  did: string
  accessJwt: string
}): Promise<boolean> {
  if (!IS_WEB) return false
  const endpoint = getStoredWebPushEndpoint(did)
  if (!endpoint) return false
  try {
    const res = await fetch(WEB_PUSH_DELETE_URL, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessJwt}`,
      },
      body: JSON.stringify({endpoint}),
    })
    let remainingReferences = 1
    if (res.ok) {
      const data = (await res.json().catch(() => null)) as {
        remainingReferences?: number
      } | null
      if (typeof data?.remainingReferences === 'number') {
        remainingReferences = data.remainingReferences
      }
    } else if (res.status === 404 || res.status === 410) {
      // Server no longer knows this endpoint at all.
      remainingReferences = 0
    } else {
      throw new Error(`HTTP ${res.status}`)
    }
    if (remainingReferences === 0) {
      const registration = await getWebPushRegistration()
      const subscription = await registration?.pushManager?.getSubscription()
      if (subscription && subscription.endpoint === endpoint) {
        await subscription.unsubscribe()
      }
    }
    clearStoredWebPushEndpoint(did)
    logger.debug('web-push: mapping deleted', {
      did,
      remainingReferences,
    })
    return true
  } catch (error) {
    // Tolerate degraded state (expired JWT / network): keep the local record
    // so a retry can happen later. Logout proceeds regardless.
    logger.error('web-push: unsubscribe failed, kept local record', {
      did,
      message: String(error),
    })
    return false
  }
}

/**
 * Session-account shaped entry point for logout side effects
 * (src/state/session/reducer.ts). No-op on native and for accounts whose
 * tokens were already cleared.
 */
export async function unsubscribeWebPushForSessionAccount(account?: {
  did?: string
  accessJwt?: string
}): Promise<void> {
  if (!IS_WEB) return
  if (!account?.did || !account.accessJwt) return
  await unsubscribeWebPush({did: account.did, accessJwt: account.accessJwt})
}
