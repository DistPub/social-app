/**
 * DME push subscription delegation (web-only).
 *
 * The embedded DME chat cannot create its own push subscription: there is
 * exactly ONE active subscription per origin and it is cryptographically
 * bound to the applicationServerKey it was created with. fatesky therefore
 * holds the browser subscription on DME's behalf (PRD Step 2.2):
 *
 * - `handleDmePushSubscribe` validates the VAPID key DME sends (both backends
 *   share ONE key pair — a mismatch is a hard `unsupported`, never a silent
 *   half-open), reuses the existing subscription when present, and records a
 *   per-did reference in the shared ledger (dmePushRefcount).
 * - `handleDmePushUnsubscribe` drops that reference and only performs the
 *   browser-level unsubscribe when NEITHER the DME ledger NOR any fatesky
 *   account (`web-push-endpoint:*` mapping) still depends on the endpoint.
 *
 * React-free, IS_WEB-guarded. Imports web-push.ts + dmePushRefcount.ts (the
 * dependency graph stays acyclic: web-push.ts no longer imports either).
 */
import {
  addDmePushReference,
  hasDmePushReferences,
  removeDmePushReference,
} from '#/lib/dme-embed/dmePushRefcount'
import {
  getStoredWebPushEnabled,
  getWebPushPermissionState,
  getWebPushRegistration,
  getWebPushSupport,
  hasWebPushEndpointMapping,
  requestWebPushPermission,
  urlBase64ToUint8Array,
  waitForWebPushRecreate,
  WEB_PUSH_VAPID_PUBLIC_KEY,
} from '#/lib/notifications/web-push'
import {logger} from '#/logger'
import {IS_WEB} from '#/env'

/**
 * Deep link every DME notification lands on: fatesky's private messages
 * route. Mirrored by public/sw-push.js (`data: {url: ...}`) — keep the two
 * in sync.
 */
export const DME_PUSH_DEEPLINK_PATH = '/messages'

export type DmePushSubscribePayload = {
  did: string
  requestId: number
  vapidPublicKey: string
}

export type DmePushSubscribeResult = {
  did: string
  requestId: number
  /** PushSubscriptionJSON on success, null on failure. */
  subscription: unknown
  error?: 'unsupported' | 'denied'
}

export type DmePushUnsubscribePayload = {
  did: string
  endpoint: string
}

/**
 * Handle `DME_PUSH_SUBSCRIBE` from the embed. Never throws — every failure
 * path returns a structured result so the bridge can always answer with
 * `DME_PUSH_SUBSCRIPTION`.
 */
export async function handleDmePushSubscribe({
  did,
  requestId,
  vapidPublicKey,
}: DmePushSubscribePayload): Promise<DmePushSubscribeResult> {
  const fail = (error: 'unsupported' | 'denied'): DmePushSubscribeResult => ({
    did,
    requestId,
    subscription: null,
    error,
  })

  if (!IS_WEB) return fail('unsupported')

  // 0. App-level main switch: when the user has turned push OFF at the app
  //    level, DME must not (re)create a subscription behind our back — a
  //    PUSH_SUBSCRIBE racing an in-flight OFF would resurrect the browser
  //    subscription after destroyWebPushSubscription ran. 'denied' matches
  //    the existing permission-denied mapping: "the user turned it off"
  //    (prd-web-push-app-toggle v1.6).
  if (getStoredWebPushEnabled() === false) return fail('denied')

  // 1. Hard VAPID check — the subscription is cryptographically bound to the
  //    applicationServerKey at subscribe() time and push services reject
  //    deliveries signed with a different key (401/403). Do not reuse or
  //    create anything on mismatch: that would look "on" but never deliver.
  if (vapidPublicKey !== WEB_PUSH_VAPID_PUBLIC_KEY) {
    logger.error(
      'dme-push: VAPID public key mismatch — fatesky and DME must share one key pair',
    )
    return fail('unsupported')
  }

  // 2. Support detection (reuses the fatesky self-subscribe heuristics,
  //    including the iOS-not-installed case).
  const support = getWebPushSupport()
  if (!support.supported) {
    return fail(
      support.reason === 'permission-denied' ? 'denied' : 'unsupported',
    )
  }

  // 3. Permission. The MAIN path is the user gesture on fatesky's settings
  //    toggle (embed-internal requests hit browser restrictions); this is a
  //    best-effort fallback for a still-default permission.
  if (getWebPushPermissionState() !== 'granted') {
    const result = await requestWebPushPermission()
    if (result !== 'granted') return fail('denied')
  }

  try {
    // 4. Wait out any in-flight app-level recreate (web-push.ts) BEFORE the
    //    reuse-first check. While recreate's pushManager.subscribe() is in
    //    flight (slow on iOS: an APNs round trip), getSubscription() returns
    //    null for everyone — checking here would see "no subscription" and
    //    start a SECOND concurrent subscribe(), producing a second endpoint
    //    (the later one wins; DME would register whichever ITS call
    //    returned, possibly the dead one, so the verify push never arrives).
    //    After the wait: reuse the landed subscription — or, when the
    //    recreate failed, legitimately create one (nothing is in flight).
    await waitForWebPushRecreate()
    const registration = await getWebPushRegistration()
    if (!registration?.pushManager) return fail('unsupported')

    // 4. Reuse first — never blindly re-subscribe: a second subscribe() with
    //    a different key would invalidate the shared subscription.
    let subscription = await registration.pushManager.getSubscription()
    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
      })
    }

    // 5. Ledger: this did now shares the endpoint with fatesky's own push.
    addDmePushReference(subscription.endpoint, did)

    return {did, requestId, subscription: subscription.toJSON()}
  } catch (error) {
    if ((error as {name?: string}).name === 'NotAllowedError') {
      return fail('denied')
    }
    logger.error('dme-push: subscribe failed', {message: String(error)})
    return fail('unsupported')
  }
}

/**
 * Handle `DME_PUSH_UNSUBSCRIBE` from the embed. The ack (`DME_PUSH_UNSUBSCRIBED`)
 * is unconditional — the guard below only decides whether the BROWSER-level
 * subscription dies now or is kept for the other side.
 */
export async function handleDmePushUnsubscribe({
  did,
  endpoint,
}: DmePushUnsubscribePayload): Promise<void> {
  if (!IS_WEB) return

  // 1. Drop this did's reference first.
  removeDmePushReference(endpoint, did)

  // 2. Another DME account still needs the endpoint — keep the subscription.
  if (hasDmePushReferences(endpoint)) return

  // 3. Any fatesky account still maps to this endpoint — keep it. (DME
  //    unsubscribing first must not kill fatesky's own push; fatesky's own
  //    later unsubscribe sees the empty ledger and performs the teardown.)
  if (hasWebPushEndpointMapping(endpoint)) return

  // 4. Nobody depends on it: final browser-level teardown, only if the live
  //    subscription is actually the endpoint being relinquished.
  const registration = await getWebPushRegistration()
  const subscription = await registration?.pushManager?.getSubscription()
  if (subscription && subscription.endpoint === endpoint) {
    await subscription.unsubscribe()
  }
}
