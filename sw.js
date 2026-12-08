const CACHE = 'moy-treasury-v1.0.1-navigation';
const SHELL = ['./', './index.html', './quotes.js', './commentary.js', './commentary.css', './research.js', './market-history.js', './market-history.css', './screener-factors.js', './screener.js', './screener.css', './portfolio-engine.js', './portfolio-paper.js', './portfolio-lab.js', './portfolio-lab.css', './workstation-core.js', './workstation.js', './workstation.css', './data/workstation.json', './data/portfolio/calendar.json', './manifest.webmanifest',
  './icon-192.png', './icon-512.png', './icon-180.png'];
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(
    keys.filter(key => key.startsWith('moy-treasury-') && key !== CACHE)
      .map(key => caches.delete(key))
  )));
});
self.addEventListener('fetch', event => {
  if (event.request.method === 'GET' && new URL(event.request.url).origin === self.location.origin) {
    event.respondWith(fetch(event.request).catch(async error => {
      const response = await caches.match(event.request);
      if (response) return response;
      throw error;
    }));
  }
});
