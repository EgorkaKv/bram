// Service worker PWA (docs/design/mobile.md): оболочка приложения из кэша, чтобы открытие
// на слабом мобильном интернете почти не тратило трафик.
//  - /assets/* (имена с хешем, не меняются) — из кэша, иначе сеть и в кэш;
//  - страница — сначала сеть (свежая версия после выкатки), без сети — из кэша;
//  - /api, /ws, /h/ — всегда сеть, не трогаем.
const CACHE = "bram-shell-v1";
const NAV_TIMEOUT_MS = 3000;

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  const path = url.pathname;
  if (path.startsWith("/api/") || path === "/ws" || path.startsWith("/h/")) return;

  if (path.startsWith("/assets/")) {
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ??
          fetch(req).then((res) => {
            if (res.ok) {
              const copy = res.clone();
              void caches.open(CACHE).then((c) => c.put(req, copy));
            }
            return res;
          }),
      ),
    );
    return;
  }

  if (req.mode === "navigate") {
    // На медленной сети не ждём дольше NAV_TIMEOUT_MS: открываем кэш, свежая страница
    // всё равно ляжет в кэш к следующему открытию.
    const net = fetch(req).then((res) => {
      if (res.ok) {
        const copy = res.clone();
        void caches.open(CACHE).then((c) => c.put("/", copy));
      }
      return res;
    });
    event.respondWith(
      caches.match("/").then((hit) =>
        hit
          ? Promise.race([net.catch(() => hit), new Promise((r) => setTimeout(() => r(hit), NAV_TIMEOUT_MS))])
          : net,
      ),
    );
    return;
  }

  // Иконки, манифест: из кэша, если есть, и обновить в фоне.
  event.respondWith(
    caches.match(req).then((hit) => {
      const fresh = fetch(req).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          void caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      });
      return hit ?? fresh;
    }),
  );
});
