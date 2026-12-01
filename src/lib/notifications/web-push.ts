/**
 * Web Push subscription management.
 *
 * React-free core module — safe to import from src/state/session/reducer.ts.
 * The hook layer lives in web-push-hooks.ts. Every public function is a no-op
 * on native (IS_WEB guards, dmeStorage.ts style), so native code paths can
 * call these unconditionally.
 *
 * SCHEMA MIRROR: `WebPushPayload` below must stay in sync with
 * public/sw-push.js (hand-written vanilla service worker). The payload shape
 * (plaintext JSON, encrypted by the backend per RFC 8291) is: v/did/reason/
 * uri/url/title/body/avatar/unread — any schema change must update BOTH
 * files.
 *
 * Backend contract: fatesky.hukoubook.com, reached via the user's PDS proxy
 * (atproto-proxy, service auth).
 */
import {type AtpAgent} from '@atproto/api'

import {logger} from '#/logger'
import {IS_WEB} from '#/env'

/**
 * VAPID public key, injected at build time (trust anchored in the shipped
 * bundle rather than a runtime API call). Default: the fatesky production
 * key pair (private key held by the backend). Override via
 * EXPO_PUBLIC_VAPID_PUBLIC_KEY for staging.
 *
 * Exported for the DME delegation path (dmePush.ts): DME must send back the
 * SAME key it got from its AppView, and the two backends share one VAPID key
 * pair — a mismatch is a hard `unsupported` (subscriptions are
 * cryptographically bound to the applicationServerKey).
 */
export const WEB_PUSH_VAPID_PUBLIC_KEY: string =
  process.env.EXPO_PUBLIC_VAPID_PUBLIC_KEY ||
  'BGiiE2mWRDwG6rHdlhpXRxRIA_LbDgeGokwr6qoRY3_AOXzzclRmOBcqTizLwRHkfSbeBj-WrYcNH4wpLTs9NTw'

/**
 * XRPC endpoints: register and delete are two distinct procedures. Like every
 * other authed XRPC call, they are invoked through the user's PDS (agent
 * session service), NOT directly against fatesky — the PDS validates the
 * user's access JWT (with automatic refresh) and forwards the request with
 * service auth when the `atproto-proxy` header below is set. Direct
 * Bearer-token calls to fatesky are wrong and must not come back.
 */
const WEB_PUSH_REGISTER_NSID = 'com.hukoubook.fatesky.push.registerSubscription'
const WEB_PUSH_DELETE_NSID = 'com.hukoubook.fatesky.push.deleteSubscription'

/**
 * Proxy target, from fatesky's DID document (did:web:fatesky.hukoubook.com,
 * service id `#fatesky_notif`, type FateskyNotificationService). Same shape
 * as BLUESKY_NOTIF_SERVICE_HEADERS / DM_SERVICE_HEADERS in
 * src/lib/constants.ts.
 */
const FATESKY_NOTIF_PROXY_HEADER = 'did:web:fatesky.hukoubook.com#fatesky_notif'

/**
 * The AtpAgent's Lexicons only ship with the official Bluesky lexicon bundle,
 * and XrpcClient.call() throws on NSIDs it doesn't know — so register the two
 * fatesky push procedures into the agent's lex instance before calling.
 */
const WEB_PUSH_LEXICON_DOCS = [
  {
    lexicon: 1,
    id: WEB_PUSH_REGISTER_NSID,
    defs: {
      main: {type: 'procedure'},
    },
  },
  {
    lexicon: 1,
    id: WEB_PUSH_DELETE_NSID,
    defs: {
      main: {type: 'procedure'},
    },
  },
] as const

function ensurePushLexicons(agent: AtpAgent): void {
  for (const doc of WEB_PUSH_LEXICON_DOCS) {
    if (!agent.lex.getDef(doc.id)) {
      try {
        agent.lex.add(doc)
      } catch {
        // Already registered by a concurrent call — fine.
      }
    }
  }
}

function webPushCallOptions() {
  return {
    encoding: 'application/json',
    headers: {'atproto-proxy': FATESKY_NOTIF_PROXY_HEADER},
  }
}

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
 * Detection order. On iOS, the `Notification` interface is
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

/**
 * Whether ANY fatesky account still maps to `endpoint` in localStorage
 * (`web-push-endpoint:*`). Consulted by BOTH shared-subscription unsubscribe
 * guards (fatesky's own unsubscribe below, and DME's delegated unsubscribe in
 * dmePush.ts) before killing the browser-level subscription.
 */
export function hasWebPushEndpointMapping(endpoint: string): boolean {
  if (!IS_WEB || !endpoint) return false
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key && key.startsWith(ENDPOINT_KEY_PREFIX)) {
        if (localStorage.getItem(key) === endpoint) return true
      }
    }
  } catch {
    return false
  }
  return false
}

/*
 * App-level main switch (localStorage, single key `web-push-enabled` — no
 * did suffix). The browser subscription is a per-ORIGIN resource shared by
 * every logged-in account, so the switch matches that physical model instead
 * of being per-account. Browser notification permission CANNOT be revoked by
 * the page, so a plain "granted" must not be read as ON once the user
 * explicitly turned the switch OFF — otherwise remounts would silently flip
 * OFF back ON and auto re-register. No record = legacy behavior: granted
 * counts as ON.
 *
 * Migration: legacy per-DID keys (`web-push-enabled:<did>`) are swept once on
 * the first read after upgrade. Deliberately NO seeding of the app key (user
 * ruling, prd-web-push-app-toggle v1.5): after upgrade the switch reads as
 * null = ON, and a user who had it OFF just flips it off again.
 */
const APP_ENABLED_KEY = 'web-push-enabled'
const LEGACY_ENABLED_KEY_PREFIX = 'web-push-enabled:'
let legacyEnabledSwept = false

function sweepLegacyEnabledKeys(): void {
  if (legacyEnabledSwept) return
  legacyEnabledSwept = true
  try {
    const doomed: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key && key.startsWith(LEGACY_ENABLED_KEY_PREFIX)) doomed.push(key)
    }
    for (const key of doomed) localStorage.removeItem(key)
  } catch {
    // Best effort — retried reads just won't sweep again.
  }
}

/** `null` = no explicit record (legacy: permission granted ⇒ ON). */
export function getStoredWebPushEnabled(): boolean | null {
  if (!IS_WEB) return null
  try {
    sweepLegacyEnabledKeys()
    const raw = localStorage.getItem(APP_ENABLED_KEY)
    if (raw === 'true') return true
    if (raw === 'false') return false
    return null
  } catch {
    return null
  }
}

export function setStoredWebPushEnabled(enabled: boolean): void {
  if (!IS_WEB) return
  try {
    sweepLegacyEnabledKeys()
    localStorage.setItem(APP_ENABLED_KEY, enabled ? 'true' : 'false')
  } catch {
    // Best effort.
  }
}

/**
 * Effective main-switch state for the whole app: supported + permission
 * granted + the app-level switch not explicitly OFF. This is what the
 * settings screen renders and what gets synced to the embedded DME chat
 * (dmePushSettingsSync / useDmeEmbedBridge handshake reconcile).
 */
export function isWebPushEffectivelyEnabled(): boolean {
  if (!IS_WEB) return false
  if (!getWebPushSupport().supported) return false
  if (getWebPushPermissionState() !== 'granted') return false
  return getStoredWebPushEnabled() !== false
}

/*
 * Per-DID operation serialization (PRD Step 6.1, review MUST). Auto-register
 * may already be in flight while the user flips the switch OFF — the local
 * endpoint record is only written after the register round-trip, so OFF
 * would otherwise return early and the in-flight ON would land afterwards,
 * resurrecting the mapping. Queueing per did makes an OFF queued behind an
 * in-flight ON observe (and delete) the freshly written mapping. UI state
 * and the DME sync fire OUTSIDE the queue, immediately.
 */
const webPushOpQueues = new Map<string, Promise<unknown>>()

function enqueueWebPushOp<T>(did: string, op: () => Promise<T>): Promise<T> {
  const previous = webPushOpQueues.get(did) ?? Promise.resolve()
  const next = previous.then(op, op)
  // Keep the stored chain settled so it can never reject unhandled.
  webPushOpQueues.set(
    did,
    next.then(
      () => undefined,
      () => undefined,
    ),
  )
  return next
}

export function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4)
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/')
  const rawData = window.atob(base64)
  const output = new Uint8Array(rawData.length)
  for (let i = 0; i < rawData.length; i++) {
    output[i] = rawData.charCodeAt(i)
  }
  return output
}

export async function getWebPushRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (!IS_WEB || !('serviceWorker' in navigator)) return null
  try {
    return (await navigator.serviceWorker.getRegistration('/')) ?? null
  } catch {
    return null
  }
}

/**
 * Subscribe the browser (if needed) and register the (endpoint, did) mapping
 * with the fatesky push API via the user's PDS proxy. Returns true when the
 * mapping is registered (or already healthy).
 *
 * Rotation-safe: compares the live browser subscription against the stored
 * endpoint and carries `previousEndpoint` when Safari silently rotated/dropped
 * the subscription (iOS PWA relaunch), letting the backend swap the mapping in
 * place without re-sending the "推送已开启" confirmation push.
 *
 * Serialized per did (see `enqueueWebPushOp`): an OFF queued behind an
 * in-flight ON must observe and delete the freshly written mapping.
 */
export async function subscribeWebPush({
  did,
  agent,
}: {
  did: string
  agent: AtpAgent
}): Promise<boolean> {
  if (!IS_WEB) return false
  return enqueueWebPushOp(did, () => subscribeWebPushInner({did, agent}))
}

async function subscribeWebPushInner({
  did,
  agent,
}: {
  did: string
  agent: AtpAgent
}): Promise<boolean> {
  // Queue-acquired re-check (PRD 6.1 MUST): an explicit OFF recorded while
  // this op waited in the queue wins over the queued ON. App-level (no did):
  // the persisted switch is the single source of truth for every queued op.
  if (getStoredWebPushEnabled() === false) {
    logger.debug('web-push: subscribe skipped, main switch OFF', {did})
    return false
  }
  const support = getWebPushSupport()
  if (!support.supported) {
    logger.debug('web-push: subscribe skipped', {reason: support.reason})
    return false
  }
  try {
    ensurePushLexicons(agent)
    const registration = await getWebPushRegistration()
    if (!registration?.pushManager) {
      logger.debug('web-push: no service worker registration')
      return false
    }
    // Rotation reconcile (mirrors dme-client push/registration.ts r8.2/r8.3):
    // iOS Safari neither fires pushsubscriptionchange (WebKit Bug 273063) nor
    // keeps the subscription across a PWA relaunch — it silently replaces or
    // drops it when the app is swiped away. Compare the live subscription
    // against the stored endpoint on every registration attempt:
    //  - identical → registration healthy, skip the network round-trip;
    //  - rotated   → adopt the live subscription and register it carrying
    //    `previousEndpoint`; the backend sees the old endpoint it still has
    //    on file and swaps the mapping in place WITHOUT re-sending the
    //    "推送已开启" confirmation push (that re-send is exactly the
    //    every-relaunch duplicate notification bug);
    //  - dropped   → re-subscribe and register with `previousEndpoint` for
    //    the same silent takeover.
    const storedEndpoint = getStoredWebPushEndpoint(did)
    let subscription = await registration.pushManager.getSubscription()
    let previousEndpoint: string | undefined
    if (!subscription) {
      if (storedEndpoint) previousEndpoint = storedEndpoint
      // Chrome dedupes subscribe() per (origin, applicationServerKey) — the
      // same subscription object is shared by every logged-in account.
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(WEB_PUSH_VAPID_PUBLIC_KEY),
      })
    } else if (storedEndpoint) {
      if (storedEndpoint === subscription.endpoint) {
        // Already registered and healthy — nothing to do.
        return true
      }
      // Safari rotated the subscription: the live one wins, the stale stored
      // endpoint becomes previousEndpoint (consumed by the register call
      // below; the stored record is overwritten right after).
      previousEndpoint = storedEndpoint
    }
    await agent.call(
      WEB_PUSH_REGISTER_NSID,
      undefined,
      {
        platform: 'web',
        subscription: subscription.toJSON(),
        ...(previousEndpoint ? {previousEndpoint} : {}),
      },
      webPushCallOptions(),
    )
    setStoredWebPushEndpoint(did, subscription.endpoint)
    logger.debug('web-push: subscribed', {
      did,
      rotated: Boolean(previousEndpoint),
    })
    return true
  } catch (error) {
    logger.error('web-push: subscribe failed', {message: String(error)})
    return false
  }
}

/**
 * Delete this account's (endpoint, did) mapping on the fatesky push API via
 * the user's PDS proxy. SERVER-SIDE ONLY: this never touches the browser
 * subscription — the browser-level teardown belongs exclusively to the
 * app-level primitives below (destroyWebPushSubscription on OFF,
 * recreateWebPushSubscription on ON) and DME's delegated unsubscribe guard
 * (dmePush.ts). On failure (e.g. expired JWT) the local endpoint record is
 * kept so a later logout can retry; logout is never blocked by this.
 *
 * Serialized per did (see `enqueueWebPushOp`) with `subscribeWebPush`.
 */
export async function unsubscribeWebPush({
  did,
  agent,
}: {
  did: string
  agent: AtpAgent
}): Promise<boolean> {
  if (!IS_WEB) return false
  return enqueueWebPushOp(did, () => unsubscribeWebPushInner({did, agent}))
}

async function unsubscribeWebPushInner({
  did,
  agent,
}: {
  did: string
  agent: AtpAgent
}): Promise<boolean> {
  const endpoint = getStoredWebPushEndpoint(did)
  if (!endpoint) return false
  try {
    ensurePushLexicons(agent)
    try {
      await agent.call(
        WEB_PUSH_DELETE_NSID,
        undefined,
        {endpoint},
        webPushCallOptions(),
      )
    } catch (error) {
      // Server no longer knows this endpoint at all — the mapping we wanted
      // gone is already gone. Any other status is a real failure.
      const status = (error as {status?: number}).status
      if (status !== 404 && status !== 410) throw error
    }
    clearStoredWebPushEndpoint(did)
    logger.debug('web-push: mapping deleted', {did})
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
 * (src/state/session/reducer.ts). Deletes the web push mapping for every
 * resumed agent (keyed by its session did). No-op on native and when no
 * sessions could be resumed — the local endpoint records are kept either way.
 */
export async function unsubscribeWebPushForSessionAgents(
  agents: AtpAgent[],
): Promise<void> {
  if (!IS_WEB) return
  await Promise.allSettled(
    agents.map(async agent => {
      const did = agent.session?.did
      if (!did) return
      await unsubscribeWebPush({did, agent})
    }),
  )
}

/**
 * Unconditionally remove EVERY per-did endpoint record (`web-push-endpoint:*`).
 * Private helper for the app-level primitives below. Mirrors the
 * `hasWebPushEndpointMapping` scan pattern. Best effort.
 */
function clearAllStoredWebPushEndpoints(): void {
  if (!IS_WEB) return
  try {
    const doomed: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key && key.startsWith(ENDPOINT_KEY_PREFIX)) doomed.push(key)
    }
    for (const key of doomed) localStorage.removeItem(key)
  } catch {
    // Best effort.
  }
}

/**
 * App-level OFF teardown: kill the browser subscription unconditionally and
 * clear ALL per-did endpoint records. Server-side leftovers (if any DELETE
 * failed) are harmless: the endpoint is dead, so the next send gets 404/410
 * and the server cleans them up itself. Never throws.
 */
export async function destroyWebPushSubscription(): Promise<void> {
  if (!IS_WEB) return
  try {
    const registration = await getWebPushRegistration()
    const subscription = await registration?.pushManager?.getSubscription()
    if (subscription) await subscription.unsubscribe()
  } catch (error) {
    logger.error('web-push: browser unsubscribe failed', {
      message: String(error),
    })
  }
  clearAllStoredWebPushEndpoints()
}

/**
 * App-level ON: force a FRESH subscription — never reuse the existing object
 * (reusing a dead endpoint is exactly the iOS-restart bug). Unsubscribes any
 * existing subscription first, then subscribes anew. Returns null on failure
 * (the UI has already flipped ON optimistically; the next mount's
 * auto-register will retry). Never throws.
 *
 * Serialized: at most ONE recreate runs at a time (concurrent callers share
 * the same in-flight promise). This matters because while
 * pushManager.subscribe() is in flight, getSubscription() returns null for
 * EVERYONE — any other code path that does a "reuse-or-create" check during
 * that window would start a SECOND concurrent subscribe() and produce a
 * second endpoint (the delegated DME subscribe in dmePush.ts is exactly such
 * a path, which is why it awaits waitForWebPushRecreate first).
 */
let recreateInFlight: Promise<PushSubscription | null> | null = null

export async function recreateWebPushSubscription(): Promise<PushSubscription | null> {
  if (recreateInFlight) return recreateInFlight
  const op = recreateWebPushSubscriptionInner()
  recreateInFlight = op
  try {
    return await op
  } finally {
    if (recreateInFlight === op) recreateInFlight = null
  }
}

/**
 * Resolves once any in-flight recreate has settled (success or failure).
 * Never rejects, never throws, instant when nothing is in flight.
 */
export async function waitForWebPushRecreate(): Promise<void> {
  if (recreateInFlight) await recreateInFlight.catch(() => undefined)
}

async function recreateWebPushSubscriptionInner(): Promise<PushSubscription | null> {
  if (!IS_WEB) return null
  try {
    const registration = await getWebPushRegistration()
    if (!registration?.pushManager) return null
    const existing = await registration.pushManager.getSubscription()
    if (existing) {
      try {
        await existing.unsubscribe()
      } catch {
        // Dead subscription object — proceed with the fresh subscribe anyway.
      }
    }
    return await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(WEB_PUSH_VAPID_PUBLIC_KEY),
    })
  } catch (error) {
    logger.error('web-push: recreate subscription failed', {
      message: String(error),
    })
    return null
  }
}
