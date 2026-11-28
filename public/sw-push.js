// Web Push handler for the Fatesky web app.
//
// Imported into the Workbox-generated sw.js via `importScripts` (see
// scripts/generate-sw.mjs). This file is hand-written vanilla JS — it does NOT
// go through the bundler, so no `#/` aliases and no npm imports.
//
// SCHEMA MIRROR: the push payload parsed here must stay in sync with
// src/lib/notifications/web-push.ts. The authoritative definition is
// docs/web-push-backend-requirements.md §4 — any schema change must update
// BOTH files and the doc.
//
// i18n constraint: this SW cannot run the app's lingui runtime, so there are
// NO user-visible strings here. title/body always come from the backend
// payload; a payload missing them is a backend contract violation and the
// notification is dropped (backend must never send silent pushes — see the
// requirements doc §4 hard constraint (b)).

var NOTIF_ICON = '/192.png'
// NOTE: /192.png is NOT precached (scripts/generate-sw.mjs globIgnores
// excludes the root icons) — it is fetched at runtime, covered by the
// same-origin-media runtime cache. showNotification still succeeds if the
// icon fails to load; that is expected behavior.

function isValidPayload(p) {
  return (
    !!p &&
    p.v === 1 &&
    typeof p.did === 'string' &&
    typeof p.reason === 'string' &&
    typeof p.uri === 'string' &&
    typeof p.title === 'string' &&
    typeof p.body === 'string'
  )
}

self.addEventListener('push', function (event) {
  var payload = null
  try {
    payload = event.data ? event.data.json() : null
  } catch (e) {
    payload = null
  }
  if (!isValidPayload(payload)) {
    console.warn('[sw-push] invalid payload, dropping notification')
    return
  }
  var title = payload.title
  var body = payload.body
  var options = {
    body: body,
    icon: NOTIF_ICON,
    // Namespace the tag by did so notifications for different accounts
    // (multi-account: one origin, one subscription, several dids) replace
    // only their own account's notifications.
    tag: payload.did + ':' + payload.reason,
    data: {
      did: payload.did,
      uri: payload.uri,
      // Backend-provided web path (e.g. /profile/handle/post/rkey).
      url: typeof payload.url === 'string' ? payload.url : '/',
      reason: payload.reason,
    },
  }
  event.waitUntil(self.registration.showNotification(title, options))
})

self.addEventListener('notificationclick', function (event) {
  var notification = event.notification
  notification.close()
  var data = notification.data || {}
  var path =
    typeof data.url === 'string' && data.url.charAt(0) === '/' ? data.url : '/'
  event.waitUntil(
    self.clients
      .matchAll({type: 'window', includeUncontrolled: true})
      .then(function (clientList) {
        // Existing visible client: focus it and hand it the deep link via
        // postMessage (the SPA router navigates in-place). postMessage is
        // only reliable for already-running clients — a freshly opened
        // window may not have the app booted yet, which is why that case
        // uses openWindow with the full URL instead.
        for (var i = 0; i < clientList.length; i++) {
          var client = clientList[i]
          if (client.visibilityState === 'visible' || client.focused) {
            client.postMessage({type: 'fatesky-web-push-navigate', uri: path})
            return client.focus()
          }
        }
        // No visible client: open a new window at the deep link URL. The
        // SPA router resolves the path on boot.
        return self.clients.openWindow(new URL(path, self.location.origin).href)
      }),
  )
})
