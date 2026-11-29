/**
 * React hooks for Web Push (web-only behavior; safe to import anywhere but
 * only wired on web: shell index.web.tsx + NotificationSettings). The
 * React-free core lives in web-push.ts — keep this split so
 * src/state/session/reducer.ts can import the core without an ESM cycle.
 */
import {useEffect, useState} from 'react'

import {useAgent, useSession} from '#/state/session'
import {IS_WEB} from '#/env'
import {
  getStoredWebPushEndpoint,
  getWebPushPermissionState,
  getWebPushSupport,
  requestWebPushPermission,
  subscribeWebPush,
  unsubscribeWebPush,
  type WebPushSupport,
} from './web-push'

/**
 * Auto-register the current account's (endpoint, did) mapping after login /
 * account switch, but ONLY when push permission is already granted — the
 * permission prompt itself is always user-gesture-driven (see the settings
 * toggle). No-op when unsupported or already registered for this did.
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
    if (getStoredWebPushEndpoint(did)) return
    const accessJwt =
      currentAccount.accessJwt ?? agent.session?.accessJwt ?? undefined
    if (!accessJwt) return
    void subscribeWebPush({did, accessJwt})
  }, [currentAccount, agent])
}

/**
 * State + toggle handler for the web-only "browser push notifications" item
 * in the notification settings screen. The toggle's ON path runs inside the
 * user's click gesture (requestPermission contract), the OFF path deletes
 * this account's mapping server-side first (server decides whether the
 * browser subscription itself must be unsubscribed — remainingReferences).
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
  // Default ON whenever permission is granted: the subscription itself is
  // ensured by useAutoRegisterWebPush (and retried by toggling), so the
  // switch reflects the user's grant rather than transient registration
  // state.
  useEffect(() => {
    setSupport(getWebPushSupport())
    const did = currentAccount?.did
    if (!IS_WEB || !did || !getWebPushSupport().supported) {
      setEnabled(false)
      return
    }
    setEnabled(getWebPushPermissionState() === 'granted')
  }, [currentAccount?.did])

  async function toggle() {
    const did = currentAccount?.did
    const accessJwt = agent.session?.accessJwt
    if (!IS_WEB || busy || !did || !accessJwt || !support.supported) return
    setBusy(true)
    try {
      if (enabled) {
        // User intent is off: flip the switch immediately; server-side
        // mapping cleanup is best-effort (no-op + log when nothing was
        // registered).
        await unsubscribeWebPush({did, accessJwt})
        setEnabled(false)
      } else {
        if (getWebPushPermissionState() !== 'granted') {
          const result = await requestWebPushPermission()
          if (result !== 'granted') return
        }
        // The switch reflects the user's grant, not the server round-trip:
        // flip it immediately. Registration is best-effort (it can fail
        // while the backend is rolling out) and is retried by
        // useAutoRegisterWebPush on the next mount / account switch.
        setEnabled(true)
        await subscribeWebPush({did, accessJwt})
      }
    } finally {
      setBusy(false)
    }
  }

  return {support, enabled, busy, toggle}
}
