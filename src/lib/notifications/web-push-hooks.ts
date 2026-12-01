/**
 * React hooks for Web Push (web-only behavior; safe to import anywhere but
 * only wired on web: shell index.web.tsx + NotificationSettings). The
 * React-free core lives in web-push.ts — keep this split so
 * src/state/session/reducer.ts can import the core without an ESM cycle.
 */
import {useEffect, useState} from 'react'

import {syncDmePushSettings} from '#/lib/dme-embed/dmePushSettingsSync'
import {useAgent, useSession} from '#/state/session'
import {IS_WEB} from '#/env'
import {
  getStoredWebPushEnabled,
  getWebPushPermissionState,
  getWebPushSupport,
  isWebPushEffectivelyEnabled,
  requestWebPushPermission,
  setStoredWebPushEnabled,
  subscribeWebPush,
  unsubscribeWebPush,
  type WebPushSupport,
} from './web-push'

/**
 * Auto-register the current account's (endpoint, did) mapping after login /
 * account switch, but ONLY when push permission is already granted AND the
 * user has not explicitly turned the main switch OFF for this did — the
 * permission prompt itself is always user-gesture-driven (see the settings
 * toggle). No-op when unsupported.
 *
 * There is deliberately NO "stored endpoint exists → skip" check here: iOS
 * Safari silently rotates/drops the push subscription when the installed PWA
 * is swiped away (no pushsubscriptionchange event), so a stale stored endpoint
 * must be reconciled against the live subscription on every mount. That
 * reconcile (with previousEndpoint takeover, no duplicate confirmation push)
 * lives inside subscribeWebPush, which no-ops cheaply when the registration is
 * already healthy.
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
    // by the page, so an explicit 'false' must win over a granted permission
    // (PRD Step 6.1). Also indirectly enforced inside subscribeWebPush's
    // queue re-check — this early return just avoids the queue entirely.
    if (getStoredWebPushEnabled(did) === false) return
    // Auth is handled by the agent (session manager, auto-refresh): the
    // register call goes through the PDS proxy like any other XRPC call.
    void subscribeWebPush({did, agent})
  }, [currentAccount, agent])
}

/**
 * State + toggle handler for the web-only "browser push notifications" item
 * in the notification settings screen. The toggle's ON path runs inside the
 * user's click gesture (requestPermission contract); both paths persist the
 * per-DID main-switch preference FIRST (so no in-flight auto-register can
 * resurrect an OFF), update the UI immediately, and sync the switch to the
 * embedded DME chat before the best-effort server round-trip.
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
  // Effective ON = supported + permission granted + per-DID preference not
  // explicitly OFF (PRD Step 6.1). Every recompute also best-effort re-syncs
  // the current value to the embed — ON and OFF are BOTH sent.
  useEffect(() => {
    setSupport(getWebPushSupport())
    const did = currentAccount?.did
    if (!IS_WEB || !did) {
      setEnabled(false)
      return
    }
    const effective = isWebPushEffectivelyEnabled(did)
    setEnabled(effective)
    syncDmePushSettings(effective, did)
  }, [currentAccount?.did])

  async function toggle() {
    const did = currentAccount?.did
    if (!IS_WEB || busy || !did || !support.supported) return
    setBusy(true)
    try {
      if (enabled) {
        // User intent is OFF: persist the preference FIRST (a granted
        // browser permission must never flip this back ON on remount), flip
        // the switch immediately, sync the embed, and only then run the
        // best-effort server-side mapping cleanup (queued behind any
        // in-flight ON by web-push.ts's per-did serialization).
        setStoredWebPushEnabled(did, false)
        setEnabled(false)
        syncDmePushSettings(false, did)
        await unsubscribeWebPush({did, agent})
      } else {
        if (getWebPushPermissionState() !== 'granted') {
          const result = await requestWebPushPermission()
          if (result !== 'granted') return
        }
        // Persist ON before the (best-effort) registration round-trip: the
        // switch reflects the user's grant, not the server round-trip.
        // Registration can fail while the backend is rolling out and is
        // retried by useAutoRegisterWebPush on the next mount / account
        // switch.
        setStoredWebPushEnabled(did, true)
        setEnabled(true)
        syncDmePushSettings(true, did)
        await subscribeWebPush({did, agent})
      }
    } finally {
      setBusy(false)
    }
  }

  return {support, enabled, busy, toggle}
}
