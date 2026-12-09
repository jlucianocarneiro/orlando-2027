/* Service Worker — Guia Orlando 2027 */
const CACHE = 'orl2027-v10';
const ASSETS = [
  './',
  './index.html',
  './voz.js',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css',
  'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js'
];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE).then(c => c.addAll(ASSETS.map(u => new Request(u, {mode:'no-cors'}))).catch(()=>{}))
  );
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
  );
  self.clients.claim();
});

self.addEventListener('message', e => { if (e.data === 'SKIP_WAITING') self.skipWaiting(); });

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  // tiles OSM, APIs e Firebase: não intercepta
  if (url.hostname.includes('tile.openstreetmap') ||
      url.hostname.includes('api.') ||
      url.hostname.includes('firebaseio') ||
      url.hostname.includes('huggingface') ||
      url.hostname.includes('jsdelivr')) return;
  // CDN (Leaflet) e assets próprios: cache-first
  if (url.origin === location.origin || url.hostname.includes('cdnjs')) {
    e.respondWith(
      caches.match(e.request).then(r => r || fetch(e.request).then(resp => {
        const copy = resp.clone();
        caches.open(CACHE).then(c => c.put(e.request, copy)).catch(()=>{});
        return resp;
      }).catch(() => caches.match('./index.html')))
    );
  }
});
