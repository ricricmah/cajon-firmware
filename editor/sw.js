// Lets the page open without internet after the first visit (FR-EDW-07). Online, the newest version always wins.
const CACHE = 'settings-page';
const FILES = ['./', 'editor.css', 'editor.js', 'link.js', 'presets.js', '../shared/logo.svg', '../shared/ports.js', '../shared/sysex.js'];
const SLOW_MS = 4000; // a network that connects but does not answer

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'no-cache' })))));
});
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (e) => {
  const page = e.request.mode === 'navigate';
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== self.location.origin) return;
  const key = page ? './' : e.request.url.split('?')[0];
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const answer = await fetch(e.request.url, { cache: 'no-cache', signal: AbortSignal.timeout(SLOW_MS) });
      if (!answer.ok) throw new Error(answer.status);
      e.waitUntil(cache.put(key, answer.clone()));
      return answer;
    } catch {
      return await cache.match(key) ?? Response.error();
    }
  })());
});
