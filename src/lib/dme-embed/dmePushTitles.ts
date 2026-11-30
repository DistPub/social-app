/**
 * Delegated IndexedDB storage for DME push notification metadata (web-only).
 *
 * The fatesky service worker shows the DME notifications (the embed's
 * subscription is delegated to this origin), and an SW can only read
 * SAME-ORIGIN IndexedDB — never the dme origin's. So the two pieces of
 * metadata the SW needs are delegated here, mirroring dme standalone's
 * dme-push-sw.js (r8.5/r8.9) with the bridge as the transport:
 *
 * - token → conversation-title map (`dme-push-titles`/`titles`, full rewrite
 *   per `DME_PUSH_TITLES`): lets the SW render the conversation name from the
 *   wake payload's matched token (`k`), falling back to 「隐世」/「DME」.
 *   Privacy invariant unchanged: the map only ever lives on this device; the
 *   fatesky origin already holds the DME session tokens themselves.
 * - latest verify nonce (`dme-push-verify`/`nonces`, key `latest`): the SW
 *   stores it BEFORE relaying, so a verify push that arrives while no page is
 *   open (iOS cold start) is not lost — DME pulls it over the bridge
 *   (`DME_PUSH_VERIFY_LOAD` → `DME_PUSH_VERIFY_DATA`) once its push stack has
 *   assembled. The nonce is NOT cleared on read: dme's verify-nonce-cache
 *   dedupes repeats, and keeping it makes a lost reply recoverable on the
 *   next assembly (the store only ever holds the latest nonce).
 *
 * React-free, IS_WEB-guarded, best-effort everywhere (IDB unavailable →
 * graceful no-op, same posture as dme's own helpers).
 */
import {IS_WEB} from '#/env'

const TITLES_DB = 'dme-push-titles'
const TITLES_STORE = 'titles'

const VERIFY_DB = 'dme-push-verify'
const VERIFY_STORE = 'nonces'
const VERIFY_KEY = 'latest'

/** Soft cap protecting IDB / postMessage from pathological maps. */
const TITLES_MAX_ENTRIES = 500

function openDb(name: string, store: string): Promise<IDBDatabase | null> {
  return new Promise(resolve => {
    if (!IS_WEB) {
      resolve(null)
      return
    }
    try {
      const req = indexedDB.open(name, 1)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(store)) {
          db.createObjectStore(store)
        }
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

/**
 * Full rewrite of the token → title map. Called from the bridge on
 * `DME_PUSH_TITLES`; the caller always sends the CURRENT complete map, so
 * stale/rotated tokens disappear naturally.
 */
export async function saveDmePushTitles(
  raw: Record<string, unknown>,
): Promise<void> {
  try {
    const entries: [string, string][] = []
    for (const [token, title] of Object.entries(raw)) {
      if (token && typeof title === 'string' && title) {
        entries.push([token, title])
      }
      if (entries.length >= TITLES_MAX_ENTRIES) break
    }
    const db = await openDb(TITLES_DB, TITLES_STORE)
    if (!db) return
    await new Promise<void>(resolve => {
      try {
        const tx = db.transaction(TITLES_STORE, 'readwrite')
        tx.objectStore(TITLES_STORE).clear()
        for (const [token, title] of entries) {
          tx.objectStore(TITLES_STORE).put(title, token)
        }
        tx.oncomplete = () => resolve()
        tx.onerror = () => resolve()
        tx.onabort = () => resolve()
      } catch {
        resolve()
      }
    })
    db.close()
  } catch {
    // Best effort — the SW falls back to the generic title.
  }
}

/**
 * Latest verify nonce stored by the SW (`dmeIdbStoreNonce` in
 * public/sw-push.js), or null when none/unreadable. Not cleared on read —
 * see module docblock for why that is safe.
 */
export async function getDmePushVerifyNonce(): Promise<string | null> {
  try {
    const db = await openDb(VERIFY_DB, VERIFY_STORE)
    if (!db) return null
    const nonce = await new Promise<string | null>(resolve => {
      try {
        const tx = db.transaction(VERIFY_STORE, 'readonly')
        const get = tx.objectStore(VERIFY_STORE).get(VERIFY_KEY)
        get.onsuccess = () => {
          const v = get.result
          resolve(typeof v === 'string' && v ? v : null)
        }
        get.onerror = () => resolve(null)
      } catch {
        resolve(null)
      }
    })
    db.close()
    return nonce
  } catch {
    return null
  }
}
