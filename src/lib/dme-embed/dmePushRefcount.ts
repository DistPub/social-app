/**
 * Shared-subscription reference ledger for the DME embed (web-only).
 *
 * The browser allows exactly ONE active push subscription per origin. Both
 * fatesky's own notifications and the embedded DME chat ride on that single
 * endpoint, so a plain "reference count" of who still needs it lives here:
 * `{[endpoint]: did[]}` in localStorage (`dme-push-refcount`).
 *
 * Contract (PRD Step 2.1 / dme-push-settings-sync-requirement.md):
 * - `addDmePushReference` is called when DME successfully delegates a
 *   subscribe; `removeDmePushReference` when it delegates an unsubscribe.
 * - BOTH unsubscribe directions must consult this ledger before calling the
 *   browser-level `subscription.unsubscribe()` — fatesky's own
 *   `unsubscribeWebPush` (Step 2.3) and DME's delegated unsubscribe
 *   (`dmePush.ts`) — so neither side can kill the other's notifications.
 * - When an account is REMOVED (not just logged out), the shell calls
 *   `removeDidFromDmePushReferences(did)` next to `clearDmeStorage(did)` so a
 *   stale did can never permanently block a legit unsubscribe.
 *
 * React-free on purpose and MUST NOT import `web-push.ts` — the dependency
 * direction is `web-push.ts → here` and `dmePush.ts → web-push.ts + here`,
 * which keeps the graph acyclic. localStorage failures are tolerated
 * best-effort; the tiny multi-tab read-modify-write race window is
 * documented and accepted (PRD Step 2.1).
 */
import {IS_WEB} from '#/env'

const REFCOUNT_KEY = 'dme-push-refcount'

type RefcountMap = {[endpoint: string]: string[]}

function loadMap(): RefcountMap {
  if (!IS_WEB) return {}
  try {
    const raw = localStorage.getItem(REFCOUNT_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {}
    }
    // Defensive re-shape: tolerate hand-edited/corrupted entries.
    const out: RefcountMap = {}
    for (const [endpoint, dids] of Object.entries(
      parsed as Record<string, unknown>,
    )) {
      if (Array.isArray(dids)) {
        const valid = dids.filter(
          (did): did is string => typeof did === 'string',
        )
        if (valid.length > 0) out[endpoint] = valid
      }
    }
    return out
  } catch {
    return {}
  }
}

function saveMap(map: RefcountMap): void {
  if (!IS_WEB) return
  try {
    if (Object.keys(map).length > 0) {
      localStorage.setItem(REFCOUNT_KEY, JSON.stringify(map))
    } else {
      localStorage.removeItem(REFCOUNT_KEY)
    }
  } catch {
    // Privacy mode / storage full — best effort.
  }
}

/**
 * Record that `did` (via the DME embed) now relies on `endpoint` surviving.
 * Idempotent per (endpoint, did).
 */
export function addDmePushReference(endpoint: string, did: string): void {
  if (!IS_WEB || !endpoint || !did) return
  const map = loadMap()
  const dids = map[endpoint] ?? []
  if (!dids.includes(did)) {
    dids.push(did)
    map[endpoint] = dids
    saveMap(map)
  }
}

/**
 * Drop `did`'s reference to `endpoint`. Removes the endpoint key entirely
 * when the last reference goes away.
 */
export function removeDmePushReference(endpoint: string, did: string): void {
  if (!IS_WEB || !endpoint || !did) return
  const map = loadMap()
  const dids = map[endpoint]
  if (!dids) return
  const next = dids.filter(entry => entry !== did)
  if (next.length > 0) {
    map[endpoint] = next
  } else {
    delete map[endpoint]
  }
  saveMap(map)
}

/**
 * Whether ANY did still references this endpoint. The single question both
 * unsubscribe directions must ask before a browser-level unsubscribe.
 */
export function hasDmePushReferences(endpoint: string): boolean {
  if (!IS_WEB || !endpoint) return false
  return (loadMap()[endpoint]?.length ?? 0) > 0
}

/**
 * Remove `did` from EVERY endpoint's reference list. Called from the shell's
 * account-removal GC (next to `clearDmeStorage(did)`) so a removed account
 * can never pin a shared endpoint forever.
 */
export function removeDidFromDmePushReferences(did: string): void {
  if (!IS_WEB || !did) return
  const map = loadMap()
  let changed = false
  for (const endpoint of Object.keys(map)) {
    const next = map[endpoint].filter(entry => entry !== did)
    if (next.length !== map[endpoint].length) {
      if (next.length > 0) {
        map[endpoint] = next
      } else {
        delete map[endpoint]
      }
      changed = true
    }
  }
  if (changed) saveMap(map)
}

/**
 * Drop the ENTIRE ledger at once. Used by the app-level main switch OFF: when
 * push is disabled for the whole app, no DME reference may survive to pin the
 * (about-to-be-destroyed) browser subscription (prd-web-push-app-toggle Step
 * 1). Equivalent to saveMap({}) — removeItem on the empty map — but direct.
 */
export function clearAllDmePushReferences(): void {
  if (!IS_WEB) return
  try {
    localStorage.removeItem(REFCOUNT_KEY)
  } catch {
    // Best effort.
  }
}
