// Offline cache for geolearn.
//
// - Built assets (/assets/*) have content hashes in their names, so they never
//   change: served cache-first.
// - The page itself is served from cache immediately and refreshed in the
//   background (stale-while-revalidate). A new deploy therefore shows up on
//   the visit after it is fetched.
// - Whenever a fresh page arrives, cached assets referenced by neither it nor
//   the page just served from cache are deleted, so old versions don't pile up
//   but the page currently loading never loses its files.

const CACHE = 'geolearn';
const scope = new URL(self.registration.scope);
const PAGE = scope.href;

const assetUrls = (html) =>
  [...html.matchAll(/(?:src|href)="([^"]*\/assets\/[^"]+)"/g)].map((m) => new URL(m[1], scope).href);

async function storePage(cache, res) {
  const html = await res.clone().text();
  await cache.put(PAGE, res);
  return html;
}

async function prune(cache, ...pages) {
  const keep = new Set(pages.flatMap(assetUrls));
  for (const req of await cache.keys()) {
    if (req.url !== PAGE && !keep.has(req.url)) await cache.delete(req);
  }
}

self.addEventListener('install', (e) => {
  e.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      const res = await fetch(PAGE, { cache: 'no-cache' });
      if (!res.ok) return;
      const html = await storePage(cache, res);
      await cache.addAll(assetUrls(html));
      await prune(cache, html);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;

  if (req.mode === 'navigate') {
    e.respondWith(
      (async () => {
        const cache = await caches.open(CACHE);
        const cached = await cache.match(PAGE);
        const servedHtml = cached ? await cached.clone().text() : '';
        const fresh = fetch(req, { cache: 'no-cache' }).then(async (res) => {
          if (res.ok && res.type === 'basic') {
            const html = await storePage(cache, res.clone());
            // Fetch any new assets now so the next visit is instant too.
            await cache.addAll(assetUrls(html));
            await prune(cache, html, servedHtml);
          }
          return res;
        });
        e.waitUntil(fresh.catch(() => {}));
        return cached ?? fresh;
      })(),
    );
    return;
  }

  if (url.pathname.startsWith(`${scope.pathname}assets/`)) {
    e.respondWith(
      (async () => {
        const cache = await caches.open(CACHE);
        // Hashed files never change, so Vary (e.g. `Vary: Origin` on
        // crossorigin module/preload requests) can be ignored safely.
        const cached = await cache.match(req, { ignoreVary: true });
        if (cached) return cached;
        const res = await fetch(req);
        if (res.ok) await cache.put(req, res.clone());
        return res;
      })(),
    );
  }
});
