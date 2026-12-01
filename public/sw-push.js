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

// Fallback notification title when the token→title map misses. Not
// localized on purpose (product decision).
var DME_FALLBACK_TITLE = '私信'

// Simple zh/en copy for zero-content payloads. No lingui in the SW.
function localText() {
  var lang = (navigator.language || 'en').toLowerCase()
  if (lang.indexOf('zh') === 0) {
    return {
      zh: true,
      wake: '你有新消息',
      verify: '推送已开启',
      fallback: '你有一条新通知',
    }
  }
  return {
    zh: false,
    wake: 'You have a new message',
    verify: 'Push notifications enabled',
    fallback: 'You have a new notification',
  }
}

// r8.9 parity (delegated storage), with product tweaks: wake payload carries
// the matched wake token ({"t":"w","k":<token>}); look up the token→title map
// in THIS origin's IndexedDB — the dme embed saves it here over the bridge
// (DME_PUSH_TITLES → dmePushTitles.ts), because an SW can only read
// same-origin IDB. Titles arrive PRE-FIXED from dme ([私聊]xxx / [群聊]xxx);
// fatesky renders them with a 「私信：」 prefix on top. Match miss (map not
// ready / token rotated / IDB down) falls back to plain 「私信」.
function dmeIdbGetTitle(token) {
  return new Promise(function (resolve) {
    if (!token) {
      resolve(null)
      return
    }
    try {
      var req = indexedDB.open('dme-push-titles', 1)
      req.onsuccess = function () {
        var db = req.result
        try {
          var tx = db.transaction('titles', 'readonly')
          var get = tx.objectStore('titles').get(token)
          get.onsuccess = function () {
            db.close()
            var v = get.result
            resolve(typeof v === 'string' && v ? v : null)
          }
          get.onerror = function () {
            db.close()
            resolve(null)
          }
        } catch (e) {
          try {
            db.close()
          } catch (e2) {}
          resolve(null)
        }
      }
      req.onerror = function () {
        resolve(null)
      }
    } catch (e) {
      resolve(null)
    }
  })
}

// r8.5 parity (delegated storage): store the verify nonce in THIS origin's
// IndexedDB BEFORE relaying, so a verify push that lands while no page client
// is open (iOS cold start) is not lost — the dme embed pulls it over the
// bridge (DME_PUSH_VERIFY_LOAD) once assembled; its nonce cache dedupes.
function dmeIdbStoreNonce(nonce) {
  return new Promise(function (resolve) {
    try {
      var req = indexedDB.open('dme-push-verify', 1)
      req.onupgradeneeded = function () {
        var db = req.result
        if (!db.objectStoreNames.contains('nonces')) {
          db.createObjectStore('nonces')
        }
      }
      req.onsuccess = function () {
        var db = req.result
        try {
          var tx = db.transaction('nonces', 'readwrite')
          tx.objectStore('nonces').put(nonce, 'latest')
          tx.oncomplete = function () {
            db.close()
            resolve()
          }
          tx.onerror = function () {
            db.close()
            resolve()
          }
          tx.onabort = function () {
            db.close()
            resolve()
          }
        } catch (e) {
          try {
            db.close()
          } catch (e2) {}
          resolve()
        }
      }
      req.onerror = function () {
        resolve()
      }
    } catch (e) {
      resolve()
    }
  })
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
  event.waitUntil(
    (async function () {
      // r8.9 parity (delegated): matched title gets a uniform 「私信：」
      // prefix on top of dme's [私聊]/[群聊] pre-fix; fallback plain 「私信」.
      var matchedTitle =
        !isVerify && typeof payload.k === 'string'
          ? await dmeIdbGetTitle(payload.k)
          : null
      var title = matchedTitle ? '私信：' + matchedTitle : DME_FALLBACK_TITLE
      var show = self.registration.showNotification(title, {
        body: isVerify ? text.verify : text.wake,
        icon: NOTIF_ICON,
        tag: isVerify ? 'dme-verify' : 'dme-wake',
        // r8.6 parity with dme's dme-push-sw.js: a fixed tag silently REPLACES
        // the previous notification in the notification center (no sound, no
        // banner) — every new wake must re-alert. verify replaces silently.
        renotify: !isVerify,
        data: {url: DME_DEEPLINK},
      })
      // r8.5 parity: persist the verify nonce before relaying so a verify
      // that lands with no page open is never lost (dme pulls it over the
      // bridge after assembly).
      if (isVerify && typeof payload.n === 'string' && payload.n) {
        await dmeIdbStoreNonce(payload.n)
      }
      var relay = self.clients
        .matchAll({type: 'window', includeUncontrolled: true})
        .then(function (clientList) {
          for (var i = 0; i < clientList.length; i++) {
            clientList[i].postMessage({type: 'DME_PUSH_WAKE', payload: payload})
          }
        })
      await Promise.all([show, relay])
    })(),
  )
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
