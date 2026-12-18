// Boufet Kitchen offline helper. Keeps the kitchen screen able to open with no internet:
// the /kds page and its files are saved on the tablet the first time they load.
// It only touches the kitchen screen page and the site's own static files; everything else goes to the network as usual.
const CACHE = 'boufet-kds-v1';
const SHELL = '/kds-shell';
const isKdsPage = (url) => url.pathname === '/kds' || url.pathname.startsWith('/kds/') || /^\/r\/[^/]+\/orders\/?$/.test(url.pathname);
const isStatic = (url) => url.pathname.startsWith('/assets/') || url.pathname.startsWith('/sounds/') || url.pathname === '/kds.webmanifest' || /\.(png|svg|ico|webp|woff2?)$/.test(url.pathname);

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('boufet-kds-') && k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));

const save = async (key, res) => { if (res && res.ok) (await caches.open(CACHE)).put(key, res.clone()); return res; };

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.mode === 'navigate' && isKdsPage(url)) {
    // Network first, so kitchens always get the newest version; the saved copy when offline.
    e.respondWith(fetch(req).then((r) => save(SHELL, r)).catch(async () => (await caches.match(SHELL, { ignoreVary: true })) || Response.error()));
    return;
  }
  if (isStatic(url)) {
    // File names change with every release, so a saved copy is always the right one.
    e.respondWith(caches.match(req, { ignoreVary: true }).then((hit) => hit || fetch(req).then((r) => save(req, r))));
  }
});

// The page lists the files it already loaded before this helper started, so they are saved too.
self.addEventListener('message', (e) => {
  const d = e.data || {};
  if (d.type !== 'kds-cache') return;
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    if (d.shell) { try { const r = await fetch(d.shell, { cache: 'no-store' }); if (r.ok) await c.put(SHELL, r); } catch { /* offline */ } }
    for (const u of d.urls || []) {
      try { const url = new URL(u); if (url.origin === self.location.origin && isStatic(url) && !(await c.match(u, { ignoreVary: true }))) { const r = await fetch(u); if (r.ok) await c.put(u, r); } } catch { /* skip */ }
    }
  })());
});
