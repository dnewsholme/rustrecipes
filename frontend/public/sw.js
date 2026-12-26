// RustRecipes Service Worker for Mobile PWA
const CACHE_NAME = 'rustrecipes-pwa-v10';
const DATA_CACHE_NAME = 'rustrecipes-data-v1';
const SHARED_CSV_CACHE = 'rustrecipes-shared-csv';

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      if (clients.length > 0) {
        return clients[0].focus();
      }
      return self.clients.openWindow('./');
    })
  );
});
const PRECACHE_URLS = [
  './',
  './favicon.svg',
  './icon-192.png',
  './icon-512.png'
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_URLS))
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME && key !== DATA_CACHE_NAME && key !== SHARED_CSV_CACHE)
          .map((key) => caches.delete(key))
      );
    }).then(() => self.clients.claim())
  );
});

function isCacheableDataRequest(pathname) {
  return (
    pathname.includes('/api/v1/recipes') ||
    pathname.includes('/api/v1/shopping-list') ||
    pathname.includes('/api/v1/meal-plan') ||
    pathname.includes('/api/v1/images/thumb/') ||
    pathname.includes('/uploads/')
  );
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Handle Web Share Target POST (e.g. sharing a Combustion CSV from the Combustion app)
  if (
    event.request.method === 'POST' &&
    url.origin === self.location.origin &&
    url.pathname.endsWith('/share-target')
  ) {
    event.respondWith(
      (async () => {
        const formData = await event.request.formData();
        const file = formData.get('file');
        const basePath = url.pathname.replace(/share-target$/, '');
        if (file && typeof file !== 'string') {
          const text = await file.text();
          const cache = await caches.open(SHARED_CSV_CACHE);
          const safeName = (file.name || 'combustion.csv').replace(/[^\w.\- ]/g, '_');
          await cache.put(
            new Request(`${basePath}__shared_csv__`),
            new Response(text, {
              headers: {
                'Content-Type': 'text/csv; charset=utf-8',
                'X-Shared-Filename': safeName,
              },
            })
          );
          return Response.redirect(`${basePath}?shared_csv=1`, 303);
        }
        const params = new URLSearchParams();
        for (const key of ['share_title', 'share_text', 'share_url']) {
          const val = formData.get(key);
          if (typeof val === 'string' && val.trim()) {
            params.set(key, val);
          }
        }
        const qs = params.toString();
        return Response.redirect(qs ? `${basePath}?${qs}` : basePath, 303);
      })()
    );
    return;
  }

  // Only handle same-origin GET requests
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) {
    return;
  }

  // Never cache auth, admin, or mutation endpoints
  if (
    url.pathname.includes('/api/v1/auth') ||
    url.pathname.includes('/api/v1/admin') ||
    url.pathname.includes('/api/v1/user/')
  ) {
    return;
  }

  // Network-first with offline cache fallback for recipes, shopping list, meal plan, and thumbnails
  if (isCacheableDataRequest(url.pathname)) {
    event.respondWith(
      fetch(event.request)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const copy = networkResponse.clone();
            caches.open(DATA_CACHE_NAME).then((cache) => cache.put(event.request, copy));
          }
          return networkResponse;
        })
        .catch(() => caches.match(event.request))
    );
    return;
  }

  // Never cache non-SPA server-rendered HTML or auth/admin/api/oauth endpoints
  if (
    url.pathname.includes('/api/') ||
    url.pathname.includes('/admin') ||
    url.pathname.includes('/login') ||
    url.pathname.includes('/oauth') ||
    url.pathname.endsWith('/manifest.json')
  ) {
    return;
  }

  // Network-first for app shell & static assets
  event.respondWith(
    fetch(event.request)
      .then((networkResponse) => {
        if (networkResponse && networkResponse.status === 200 && networkResponse.type === 'basic') {
          const responseToCache = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(event.request, responseToCache);
          });
        }
        return networkResponse;
      })
      .catch(() => {
        return caches.match(event.request);
      })
  );
});
