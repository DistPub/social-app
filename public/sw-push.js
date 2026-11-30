// Web Push handler for the Fatesky web app.
//
// Imported into the Workbox-generated sw.js via `importScripts` (see
// scripts/generate-sw.mjs). This file is hand-written vanilla JS — it does NOT
// go through the bundler, so no `#/` aliases and no npm imports.
//
// SCHEMA MIRROR: the push payload parsed here must stay in sync with
// src/lib/notifications/web-push.ts (`WebPushPayload`) — any schema change
// must update BOTH files.
//
// Bare relay envelopes posted to page clients (re-wrapped into the dme-embed
// protocol by src/view/shell/index.web.tsx):
//   {type: 'DME_PUSH_WAKE', payload: <raw push payload>}
//   {type: 'DME_PUSH_SUBSCRIPTION_CHANGED', payload: <flat PushSubscriptionJSON | null>}
//
// i18n constraint: this SW cannot run the app's lingui runtime. Fatesky's own
// notifications still take title/body from the backend payload; a payload
// missing them is a backend contract violation. The DME wake/verify envelopes
// and the fallback notification are zero-content by design, so the SW supplies
// local copy via a simple zh/en branch on navigator.language (PRD Step 5 —
// every push event MUST show a notification or iOS revokes the web push grant).

var NOTIF_ICON = '/192.png'
// NOTE: /192.png is NOT precached (scripts/generate-sw.mjs globIgnores
// excludes the root icons) — it is fetched at runtime, covered by the
// same-origin-media runtime cache. showNotification still succeeds if the
// icon fails to load; that is expected behavior.

// Reserved notification tags. Fatesky's own notifications use
// `did:reason` tags, which cannot collide with these.
//   dme-wake / dme-verify  — DME relay notifications
//   fatesky-fallback       — unknown/malformed payload fallback

// DME deep link: notifications land on fatesky's private messages route
// (mirror of DME_PUSH_DEEPLINK_PATH in src/lib/dme-embed/dmePush.ts).
var DME_DEEPLINK = '/messages'

// Simple zh/en copy for zero-content payloads. No lingui in the SW.
function localText() {
  var lang = (navigator.language || 'en').toLowerCase()
  if (lang.indexOf('zh') === 0) {
    return {
      wake: '你有新消息',
      verify: '推送已开启',
      fallback: '你有一条新通知',
    }
  }
  return {
    wake: 'You have a new message',
    verify: 'Push notifications enabled',
    fallback: 'You have a new notification',
  }
}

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

// DME wake (t=0/"w") / verify ("v") envelopes: zero-content, so the SW must
// supply visible copy locally. Show a notification FIRST (iOS revokes the
// push grant on silent pushes), then relay the raw payload to every open
// page client — the shell forwards it into the embedded DME iframe.
function handleDmePush(event, payload) {
  var text = localText()
  var isVerify = payload.t === 'v'
  var show = self.registration.showNotification('fatesky', {
    body: isVerify ? text.verify : text.wake,
    icon: NOTIF_ICON,
    tag: isVerify ? 'dme-verify' : 'dme-wake',
    data: {url: DME_DEEPLINK},
  })
  var relay = self.clients
    .matchAll({type: 'window', includeUncontrolled: true})
    .then(function (clientList) {
      for (var i = 0; i < clientList.length; i++) {
        clientList[i].postMessage({type: 'DME_PUSH_WAKE', payload: payload})
      }
    })
  event.waitUntil(Promise.all([show, relay]))
}

self.addEventListener('push', function (event) {
  var payload = null
  try {
    payload = event.data ? event.data.json() : null
  } catch (e) {
    payload = null
  }
  // Dispatch order: DME → fatesky's own → fallback (PRD Step 5).
  if (payload && (payload.t === 'w' || payload.t === 'v')) {
    handleDmePush(event, payload)
    return
  }
  if (!isValidPayload(payload)) {
    // Unknown or malformed payload: never drop silently — a silent push can
    // revoke the iOS web push grant. Show a generic visible notification.
    var text = localText()
    event.waitUntil(
      self.registration.showNotification('fatesky', {
        body: text.fallback,
        icon: NOTIF_ICON,
        tag: 'fatesky-fallback',
        data: {url: '/'},
      }),
    )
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

self.addEventListener('pushsubscriptionchange', function (event) {
  // Subscription rotated (e.g. the push service expired it). Do NOT
  // re-subscribe here: no permission guarantee and no user gesture. Instead
  // broadcast the new subscription — flat PushSubscriptionJSON, or null when
  // event.newSubscription is missing — so the shell can forward it into the
  // DME embed, which reconciles via previousEndpoint. If no client is open,
  // the broadcast is lost and the DME side self-heals on its next mount sync
  // (documented boundary, PRD Step 5).
  var json = null
  try {
    json = event.newSubscription ? event.newSubscription.toJSON() : null
  } catch (e) {
    json = null
  }
  event.waitUntil(
    self.clients
      .matchAll({type: 'window', includeUncontrolled: true})
      .then(function (clientList) {
        for (var i = 0; i < clientList.length; i++) {
          clientList[i].postMessage({
            type: 'DME_PUSH_SUBSCRIPTION_CHANGED',
            payload: json,
          })
        }
      }),
  )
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
