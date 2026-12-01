/**
 * React hooks for Web Push (web-only behavior; safe to import anywhere but
 * only wired on web: shell index.web.tsx + NotificationSettings). The
 * React-free core lives in web-push.ts — keep this split so
 * src/state/session/reducer.ts can import the core without an ESM cycle.
 */
import {useEffect, useState} from 'react'

import {clearAllDmePushReferences} from '#/lib/dme-embed/dmePushRefcount'
import {syncDmePushSettings} from '#/lib/dme-embed/dmePushSettingsSync'
import {logger} from '#/logger'
import {useAgent, useSession} from '#/state/session'
import {IS_WEB} from '#/env'
import {
  destroyWebPushSubscription,
  getStoredWebPushEnabled,
  getWebPushPermissionState,
  getWebPushSupport,
  isWebPushEffectivelyEnabled,
  recreateWebPushSubscription,
  requestWebPushPermission,
  setStoredWebPushEnabled,
  subscribeWebPush,
  unsubscribeWebPush,
  type WebPushSupport,
} from './web-push'

/**
 * OFF's steps ②③④ must each fail independently: a failure in one step only
 * gets logged and NEVER blocks the later steps — the final browser-level
 * destroy is mandatory (prd-web-push-app-toggle Step 3c, Critic hardening).
 */
async function safeStep(step: string, fn: () => unknown): Promise<void> {
  try {
    await fn()
  } catch (error) {
    logger.error('web-push: OFF step failed (continuing teardown)', {
      step,
      message: String(error),
    })
  }
}

/**
 * Auto-register the current account's (endpoint, did) mapping after login /
 * account switch, but ONLY when push permission is already granted AND the
 * app-level main switch is not explicitly OFF — the permission prompt itself
 * is always user-gesture-driven (see the settings toggle). No-op when
 * unsupported.
 *
 * There is deliberately NO "stored endpoint exists → skip" check here: iOS
 * Safari silently rotates/drops the push subscription when the installed PWA
 * is swiped away (no pushsubscriptionchange event), so a stale stored endpoint
 * must be reconciled against the live subscription on every mount. That
 * reconcile (with previousEndpoint takeover, no duplicate confirmation push)
 * lives inside subscribeWebPush, which no-ops cheaply when the registration is
 * already healthy. When the app switch is OFF this hook does NOTHING at all —
 * no subscribe, no register.
 */
export function useAutoRegisterWebPush() {
  const {currentAccount} = useSession()
  const agent = useAgent()

  useEffect(() => {
    if (!IS_WEB) return
    const did = currentAccount?.did
    if (!did || !currentAccount) return
    if (!getWebPushSupport().supported) return
    if (getWebPushPermissionState() !== 'granted') return
    // OFF is a persisted user intent: browser permission cannot be revoked
    // by the page, so an explicit 'false' must win over a granted permission.
    // Also indirectly enforced inside subscribeWebPush's queue re-check —
    // this early return just avoids the queue entirely.
    if (getStoredWebPushEnabled() === false) return
    // Auth is handled by the agent (session manager, auto-refresh): the
    // register call goes through the PDS proxy like any other XRPC call.
    void subscribeWebPush({did, agent})
  }, [currentAccount, agent])
}

/**
 * State + toggle handler for the web-only "browser push notifications" item
 * in the notification settings screen. The toggle is APP-level (one browser
 * subscription per origin serves every logged-in account): it persists the
 * app-level switch FIRST (so no in-flight auto-register can resurrect an
 * OFF), updates the UI immediately, and syncs the switch to the embedded DME
 * chat. Only the CURRENT account's server-side mapping is registered/deleted
 * with the current agent — other logged-in accounts heal on account switch
 * (auto-register) or get their stale mappings cleaned up server-side by the
 * dead endpoint's 404/410. Resuming other accounts' agents is forbidden
 * (resumeSession rotates their refreshJwt, v1.6).
 */
export function useWebPushSettings() {
  const {currentAccount} = useSession()
  const agent = useAgent()
  const [support, setSupport] = useState<WebPushSupport>(() =>
    getWebPushSupport(),
  )
  const [enabled, setEnabled] = useState(false)
  const [busy, setBusy] = useState(false)

  // Recompute per account switch and when the settings screen mounts —
  // permission state can change outside our control (browser settings).
  // Effective ON = supported + permission granted + app-level switch not
  // explicitly OFF. Every recompute also best-effort re-syncs the current
  // value to the embed — ON and OFF are BOTH sent.
  useEffect(() => {
    setSupport(getWebPushSupport())
    if (!IS_WEB || !currentAccount) {
      setEnabled(false)
      return
    }
    const effective = isWebPushEffectivelyEnabled()
    setEnabled(effective)
    syncDmePushSettings(effective)
  }, [currentAccount?.did])

  async function toggle() {
    const did = currentAccount?.did
    if (!IS_WEB || busy || !did || !support.supported) return
    setBusy(true)
    try {
      if (enabled) {
        // OFF — strict consensus order (prd-web-push-app-toggle Step 3c),
        // every step fails independently via safeStep:
        // ① Persist OFF FIRST (before any network op) — a granted browser
        //    permission must never flip this back ON on remount, and queued
        //    in-flight ONs observe the persisted value and bail.
        setStoredWebPushEnabled(false)
        setEnabled(false)
        // ② Drop the whole DME reference ledger (app is going dark).
        await safeStep('clear-dme-refcount', () => clearAllDmePushReferences())
        // ③ DELETE the current account's server-side mapping (best-effort,
        //    per-did queue, serialized behind any in-flight ON). Other
        //    accounts are deliberately NOT deleted (v1.6): the endpoint dies
        //    in ⑤, so their stale server mappings are cleaned up by the next
        //    send's 404/410.
        await safeStep('delete-mapping', () => unsubscribeWebPush({did, agent}))
        // ④ Sync DME AFTER the DELETE: sending earlier would let DME fire a
        //    delegated unsubscribe mid-DELETE with concurrent ledger writes
        //    (dme is a black box — zero-change constraint).
        await safeStep('dme-sync', () => syncDmePushSettings(false))
        // ⑤ MANDATORY teardown: unsubscribe the browser subscription
        //    unconditionally and clear ALL `web-push-endpoint:*` records,
        //    regardless of how ②③④ fared. Never throws.
        await destroyWebPushSubscription()
      } else {
        if (getWebPushPermissionState() !== 'granted') {
          const result = await requestWebPushPermission()
          if (result !== 'granted') return
        }
        // ① Persist ON + optimistic UI (the switch reflects the user's
        //    grant, not the server round-trip; registration failures are
        //    retried by useAutoRegisterWebPush on the next mount).
        setStoredWebPushEnabled(true)
        setEnabled(true)
        // ② Force a FRESH subscription ONCE, outside the per-did queue —
        //    never reuse the existing object (dead-endpoint reuse is exactly
        //    the iOS-restart bug). Endpoint records were all cleared by the
        //    preceding OFF, so no per-did registration can early-exit on
        //    "same endpoint".
        const fresh = await recreateWebPushSubscription()
        if (fresh) {
          // ③ Register the current account; other accounts heal via
          //    auto-register when the user switches to them (v1.6).
          await subscribeWebPush({did, agent})
        }
        // ④ DME sync LAST — strictly after the fresh subscription has
        //    landed. While our own subscribe() is in flight (slow on iOS: an
        //    APNs round trip) getSubscription() still returns null, so an
        //    earlier DME_PUSH_SETTINGS true would make DME delegate a
        //    PUSH_SUBSCRIBE whose reuse-first check sees "no subscription"
        //    and starts a SECOND concurrent subscribe() — two different
        //    endpoints, the later one replacing the earlier, and DME ends up
        //    registered against whichever ITS call returned (possibly the
        //    dead one: verify push never arrives). Sent even when recreate
        //    failed: then no subscribe is in flight and DME's delegated
        //    subscribe legitimately creates the subscription. The ordering
        //    here is belt; the suspenders is the recreate in-flight mutex in
        //    web-push.ts, which handleDmePushSubscribe awaits — that also
        //    covers the handshake re-sync path (deliverToken), which can
        //    fire a DME_PUSH_SETTINGS true at any time.
        syncDmePushSettings(true)
      }
    } finally {
      setBusy(false)
    }
  }

  return {support, enabled, busy, toggle}
}
