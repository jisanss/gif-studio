/*
 * Offline shell for GIF 스튜디오.
 * Bump VERSION on every release: activate() deletes every other cache, so a new build
 * never keeps serving yesterday's assets.
 */
const VERSION = 'v2-1.0.2';
const CACHE = `gif-studio-${VERSION}`;

const scopeUrl = (path) => new URL(path, self.registration.scope).href;
const SHELL = [scopeUrl('./'), scopeUrl('./index.html'), scopeUrl('./manifest.webmanifest'), scopeUrl('./icons/icon-192.png')];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .catch(() => undefined)
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Navigation: network first, so a fresh deploy is picked up on the next open.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).catch(() => caches.match(scopeUrl('./index.html')).then((r) => r || caches.match(scopeUrl('./'))))
    );
    return;
  }

  // Assets: answer from cache, refresh in the background (stale-while-revalidate).
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      const hit = await cache.match(req);
      const refresh = fetch(req)
        .then((res) => {
          if (res && res.ok && res.status === 200) cache.put(req, res.clone());
          return res;
        })
        .catch(() => null);
      if (hit) return hit;
      return (await refresh) || Response.error();
    })()
  );
});
