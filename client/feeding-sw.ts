/// <reference lib="webworker" />

declare const FEEDING_BUILD: { id: string; urls: string[] };

const workerScope = globalThis as unknown as ServiceWorkerGlobalScope;
const cacheName = 'feeding-shell-' + FEEDING_BUILD.id;
const files = new Set(FEEDING_BUILD.urls);

workerScope.addEventListener('install', event => {
    event.waitUntil(caches.open(cacheName).then(cache => cache.addAll([...files].map(url => new Request(url, { cache: 'reload' })))));
});

workerScope.addEventListener('activate', event => {
    event.waitUntil(caches.keys().then(keys => Promise.all(keys
        .filter(key => key.startsWith('feeding-shell-') && key !== cacheName)
        .map(key => caches.delete(key)))).then(() => workerScope.clients.claim()));
});

workerScope.addEventListener('fetch', event => {
    const request = event.request, url = new URL(request.url);
    if (request.method !== 'GET' || url.origin !== workerScope.location.origin || !files.has(url.pathname)) return;
    if (request.mode === 'navigate') {
        const cached = () => caches.open(cacheName).then(cache => cache.match(url.pathname));
        event.respondWith(fetch(request).then(async response => {
            if ([502, 503, 504].includes(response.status)) return await cached() ?? response;
            return response;
        }).catch(async () => await cached() ?? Response.error()));
    } else {
        event.respondWith(caches.open(cacheName).then(async cache => await cache.match(url.pathname) ?? fetch(request)));
    }
});

workerScope.addEventListener('message', event => {
    if (event.data !== 'feeding:check' || !event.ports[0]) return;
    event.waitUntil(caches.open(cacheName).then(cache => Promise.all([...files].map(file => cache.match(file))))
        .then(entries => event.ports[0].postMessage({ ready: entries.every(Boolean) }))
        .catch(() => event.ports[0].postMessage({ ready: false })));
});
