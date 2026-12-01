const CACHE = "hondana-static-v4";
const PRECACHE = [
  "/",
  "/index.html",
  "/css/app.css",
  "/js/app.js",
  "/js/finished.js",
  "/js/links.js",
  "/js/load.js",
  "/js/pick.js",
  "/js/search.js",
  "/js/store-links.config.js",
  "/placeholder.svg",
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(PRECACHE)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key)))).then(() => self.clients.claim()),
  );
});

// Only the static shell is cached. The bookshelf (/api/*) and Access
// endpoints (/cdn-cgi/*) always go straight to the network and are never
// stored on the device.
function shouldHandle(url, origin) {
  if (url.origin !== origin) return false;
  if (url.pathname.startsWith("/api/")) return false;
  if (url.pathname.startsWith("/cdn-cgi/")) return false;
  return true;
}

function cacheable(response) {
  // A redirected or non-basic response may be an Access login page.
  return response.ok && !response.redirected && response.type === "basic";
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (!shouldHandle(url, self.location.origin)) return;

  event.respondWith(
    fetch(request)
      .then((response) => {
        if (cacheable(response)) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(() => caches.match(request)),
  );
});
