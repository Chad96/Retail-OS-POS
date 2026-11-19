// RetailOS POS service worker — app-shell scope only.
//
// What it does:
//   - Navigations (any in-app URL, e.g. /products): network-first, falling
//     back to the cached index.html when offline, so client-side routes open
//     offline. Network-first means a fresh deploy is picked up on the next
//     load instead of serving a stale index.html that points at old assets.
//   - /assets/* (Vite output, content-hashed, immutable): cache-first, cached
//     on first use. Old hashes are pruned when a new worker activates.
//   - Static shell files (manifest, icons, theme bootstrap): cache-first.
//
// What it deliberately does NOT do: cache API responses. Serving business
// data while stale needs an explicit, business-reviewed policy — that is the
// Phase 9 offline data layer (IndexedDB queue, sync, conflict handling).

const VERSION = 'v2';
const SHELL_CACHE = `retailos-shell-${VERSION}`;
const ASSET_CACHE = `retailos-assets-${VERSION}`;

const SHELL_ASSETS = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/theme-init.js',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  // No skipWaiting() here: a new version waits until the page asks for it
  // (user presses "Reload now" in the update toast), so an update never
  // swaps code out from under a cashier mid-sale.
  event.waitUntil(caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL_ASSETS)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter(
              (key) => key.startsWith('retailos-') && key !== SHELL_CACHE && key !== ASSET_CACHE,
            )
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(networkFirstNavigation(request));
    return;
  }

  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(cacheFirst(request, ASSET_CACHE));
    return;
  }

  if (SHELL_ASSETS.includes(url.pathname)) {
    event.respondWith(cacheFirst(request, SHELL_CACHE));
  }
});

async function networkFirstNavigation(request) {
  try {
    const response = await fetch(request);
    if (response.ok) {
      const cache = await caches.open(SHELL_CACHE);
      await cache.put('/index.html', response.clone());
    }
    return response;
  } catch {
    const cached = await caches.match('/index.html');
    return cached ?? Response.error();
  }
}

async function cacheFirst(request, cacheName) {
  const cached = await caches.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) {
    const cache = await caches.open(cacheName);
    await cache.put(request, response.clone());
  }
  return response;
}

// Lets the page activate a waiting worker after the user accepts the
// "update available" prompt.
self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});
