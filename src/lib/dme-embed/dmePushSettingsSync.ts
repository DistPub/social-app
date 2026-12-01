/**
 * Module-level single-slot buffer for the fatesky → DME push main-switch
 * sync (`DME_PUSH_SETTINGS {enabled}`).
 *
 * Mirrors the dmeShare.ts pattern: the value is buffered here and flushed by
 * the bridge (which owns `sendToDme`) once the embed is authenticated. The
 * AUTHORITATIVE persistence is web-push.ts's app-level `web-push-enabled`
 * switch — this module only carries the DELIVERY of the latest value, it
 * never stores a second (forkable) copy of the desired state (PRD Step 6.2).
 *
 * The intent is deliberately app-level and cross-account: the switch governs
 * the single per-origin browser subscription, so an intent recorded under one
 * account MUST still be delivered after an account switch — not dropping it
 * is the fix for the old per-DID slot-overwrite defect
 * (prd-web-push-app-toggle Step 4).
 *
 * Delivery contract: `sendToDme` returning true only means the browser
 * accepted the postMessage — the DME side re-asserts via its own pending
 * replay + our handshake reconcile on every token delivery. No ACK protocol.
 */

export type DmePushSettingsIntent = {
  enabled: boolean
}

let pending: DmePushSettingsIntent | null = null

/**
 * Whether the embed has completed its handshake (token delivered) and is
 * therefore listening for `DME_PUSH_SETTINGS`.
 */
let bridgeReady = false

/**
 * The flush routine, supplied by the bridge. Registered on mount, nulled on
 * unmount so a stale frame can never be messaged.
 */
let flushHandler: (() => void) | null = null

/**
 * Record the latest main-switch intent and try to flush it immediately. Only
 * the newest intent survives (single slot).
 */
export function syncDmePushSettings(enabled: boolean): void {
  pending = {enabled}
  if (bridgeReady) {
    flushHandler?.()
  }
}

/**
 * Called by the bridge when the embed transitions into/out of the
 * authenticated state. On becoming ready, any pending intent is flushed.
 */
export function setDmePushSettingsBridgeReady(ready: boolean): void {
  bridgeReady = ready
  if (ready) {
    flushHandler?.()
  }
}

/**
 * Register (or clear, with `null`) the flush routine owned by the bridge.
 */
export function registerDmePushSettingsFlushHandler(
  handler: (() => void) | null,
): void {
  flushHandler = handler
}

/**
 * Peek at the pending intent WITHOUT clearing it. Returns null when nothing
 * is pending. App-level: the intent is delivered regardless of which account
 * currently holds the token.
 */
export function peekDmePushSettings(): DmePushSettingsIntent | null {
  return pending
}

/**
 * Clear the pending intent, but only if it is still the exact intent the
 * caller peeked at (a newer intent may have replaced it mid-send).
 */
export function clearDmePushSettings(intent: DmePushSettingsIntent): void {
  if (pending === intent) {
    pending = null
  }
}
