const cacheName = 'market-pulse-v10';
const assets = ['./index.html','./style.css?v=10','./klinecharts.min.js','./live.js?v=10','./app.js?v=10','./manifest.webmanifest','./icon-192.png','./icon-512.png'];
self.addEventListener('install',event => event.waitUntil((async () => {
  const cache = await caches.open(cacheName);
  await cache.addAll(assets.map(asset => new Request(asset,{cache:'reload'})));
  await self.skipWaiting();
})()));
self.addEventListener('activate',event => event.waitUntil((async () => {
  await self.clients.claim();
  const keys = (await caches.keys()).filter(key => key.startsWith('market-pulse-')).sort((a,b) => Number(b.split('-v').at(-1))-Number(a.split('-v').at(-1)));
  await Promise.all(keys.slice(2).map(key => caches.delete(key)));
})()));
self.addEventListener('fetch',event => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(async () => (await caches.open(cacheName)).match('./index.html')));
    return;
  }
  if (!assets.some(asset => new URL(asset,self.location.href).href === request.url)) return;
  event.respondWith((async () => (await (await caches.open(cacheName)).match(request)) || fetch(request))());
});
