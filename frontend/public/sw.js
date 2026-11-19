// RetailOS POS service worker - Phase 0 scaffolding only.
//
// Scope right now: cache the static application shell so an already
// installed app can open while offline, and signal update availability.
// The durable offline transaction queue, IndexedDB sync engine and
// conflict-resolution workflow described in the blueprint are Phase 9
// work and are NOT implemented here.

const SHELL_CACHE = 'retailos-shell-v1';

const SHELL_ASSETS = ['/', '/index.html', '/manifest.webmanifest'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== SHELL_CACHE).map((key) => caches.delete(key))),
      )
      .then(() => self.clients.claim()),
  );
});

// Cache-first for the shell, network passthrough for everything else
// (in particular: never cache API responses here - that policy belongs to
// the Phase 9 offline data layer, which must make an explicit,
// business-reviewed decision about what is safe to serve while stale).
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') {
    return;
  }

  const url = new URL(event.request.url);
  if (!SHELL_ASSETS.includes(url.pathname)) {
    return;
  }

  event.respondWith(caches.match(event.request).then((cached) => cached ?? fetch(event.request)));
});

// Lets the page force an immediate activation after the user accepts an
// "update available" prompt, so updates never interrupt an in-progress
// checkout by swapping the app out from under the cashier.
self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});
