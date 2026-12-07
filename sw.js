importScripts('./version.js');
const VERSION = `games-calendar-v${globalThis.GAMES_APP_VERSION || '3.12.28'}`;
const SHELL_CACHE = `${VERSION}-shell`;
const DATA_CACHE = `${VERSION}-data`;
const SHELL = [
  './',
  './index.html',
  './tokens.css',
  './styles.css',
  './components.css',
  './icons.css',
  './detail-polish.css',
  './layout-fixes.css',
  './compact-controls.css',
  './ui-upgrades.css',
  './advanced-features.css',
  './badge-filter-controls.css',
  './filter-section-accordion.css',
  './detail-gesture-fix.css',
  './themes.css',
  './version.js',
  './compact-controls.js',
  './advanced-features.js',
  './release-tracker.js',
  './badge-filter-controls.js',
  './filter-section-accordion.js',
  './detail-gesture-fix.js',
  './live-detail-enrichment.js',
  './themes.js',
  './js/app.js',
  './js/api.js',
  './js/search.js',
  './js/data.js',
  './js/calendar.js',
  './js/icons.js',
  './js/ui.js',
  './manifest.webmanifest',
  './CaseyCZ-192.png',
  './CaseyCZ-512.png',
  './CaseyCZ.png',
  './CaseyCZ.webp'
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(SHELL_CACHE).then(cache => cache.addAll(SHELL.map(asset => new Request(new URL(asset, self.location.href), { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(name => /^games-calendar-v.*-(shell|data)$/.test(name) && ![SHELL_CACHE, DATA_CACHE].includes(name)).map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !url.href.startsWith(self.registration.scope)) return;
  // API data must stay fresh and must never enter the static shell cache.
  if (url.pathname.startsWith('/games-api/') || url.pathname.startsWith('/api/') || url.pathname === '/games-health') return;

  if (
    url.pathname.endsWith('/games.json') || url.pathname.endsWith('games.json')
    || url.pathname.endsWith('/games-index.json') || url.pathname.endsWith('games-index.json')
  ) {
    event.respondWith(networkFirst(request));
    return;
  }

  const isShellAsset = SHELL.some(asset => new URL(asset, self.location.href).pathname === url.pathname);
  // Revalidate the web shell on each online visit, including unchanged-version deployments.
  if (request.mode === 'navigate' || isShellAsset || ['script','style','manifest'].includes(request.destination)) {
    event.respondWith(freshShell(request));
  } else {
    event.respondWith(staleWhileRevalidate(request));
  }
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || './', self.location.href).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      if ('focus' in client) {
        if ('navigate' in client) await client.navigate(target);
        return client.focus();
      }
    }
    return self.clients.openWindow(target);
  })());
});

self.addEventListener('push', event => {
  let data = {};
  try { data = event.data?.json() || {}; } catch { data = { body:event.data?.text() || '' }; }
  event.waitUntil(self.registration.showNotification(data.title || 'Herní Kalendář', {
    body: data.body || 'U sledované hry máme novou informaci.',
    icon: './CaseyCZ.png',
    badge: './CaseyCZ.png',
    tag: data.tag || 'games-calendar-update',
    data: { url:data.url || './' }
  }));
});

async function networkFirst(request) {
  const cache = await caches.open(DATA_CACHE);
  try {
    const response = await fetch(request);
    if (response.ok) cache.put(request, response.clone());
    return response;
  } catch {
    return (await cache.match(request)) || new Response(JSON.stringify({version:5,games:[]}), {
      status: 503,
      headers: {'Content-Type':'application/json'}
    });
  }
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(SHELL_CACHE);
  const cached = await cache.match(request);
  const network = fetch(request).then(response => {
    if (response.ok) cache.put(request, response.clone());
    return response;
  }).catch(() => null);
  return cached || (await network) || Response.error();
}

async function freshShell(request) {
  const cache = await caches.open(SHELL_CACHE);
  try {
    const response = await fetch(request, { cache: 'no-cache' });
    if (response.ok) {
      await cache.put(request, response.clone()).catch(() => {});
      return response;
    }
    // A real 4xx must not be hidden by an old cached page.
    if (response.status < 500) return response;
    return (await cache.match(request)) || response;
  } catch {
    return (await cache.match(request))
      || (request.mode === 'navigate' && await cache.match(new URL('./', self.location.href)))
      || Response.error();
  }
}
