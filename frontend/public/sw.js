// RustRecipes Service Worker for Mobile PWA
const CACHE_NAME = 'rustrecipes-pwa-v4';
const DATA_CACHE_NAME = 'rustrecipes-data-v1';
const PRECACHE_URLS = [
  './',
  './favicon.svg',
  './manifest.json',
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
          .filter((key) => key !== CACHE_NAME && key !== DATA_CACHE_NAME)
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

  // Skip other uncached API endpoints
  if (url.pathname.includes('/api/')) {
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
