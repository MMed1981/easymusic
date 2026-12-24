/* Service worker di EasyMusic: l'app funziona anche offline.
   - Tutti i file dell'app vengono salvati all'installazione; poi si prendono dalla rete quando
     c'è, così arrivano gli aggiornamenti.
   - Il motore di separazione (ONNX Runtime, ~29 MB, da jsDelivr a versione fissa) si salva una
     volta e poi si usa sempre la copia salvata: quella versione non cambia mai.
   - Il modello di separazione (285 MB, da Hugging Face) lo salva sep-worker.js in una cache sua.
   - YouTube e gli altri siti esterni non passano di qui.
   Percorsi relativi: l'app può stare in una sottocartella (es. GitHub Pages). */
const CACHE = "easymusic-v3";
const ORT = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/";
const SHELL = ["./", "index.html", "score.js", "local.js", "sep-worker.js", "transcribe-worker.js",
  "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png", "icons/maskable-512.png",
  "icons/apple-touch-icon.png", "vendor/ort/ort.webgpu.min.mjs"];
const ORT_FILES = [ORT + "ort-wasm-simd-threaded.asyncify.mjs", ORT + "ort-wasm-simd-threaded.asyncify.wasm"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => Promise.all([
    c.addAll(SHELL),
    // il motore pesante: se ora non si scarica, lo salverà il primo uso
    Promise.all(ORT_FILES.map(u => fetch(u, { mode: "cors" }).then(r => r.ok && c.put(u, r)))).catch(() => {})
  ])).then(() => self.skipWaiting()));
});

self.addEventListener("activate", e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith("easymusic-v") && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method === "GET" && url.href.startsWith(ORT)) { // versione fissa: prima la copia salvata
    e.respondWith(caches.match(url.href).then(r => r || fetch(e.request).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(url.href, copy)); }
      return res;
    })));
    return;
  }
  if (e.request.method !== "GET" || url.origin !== location.origin || e.request.headers.has("range")) return;
  e.respondWith(
    fetch(e.request).then(res => {
      if (res.ok && res.status === 200) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: true })
      .then(r => r || (e.request.mode === "navigate" ? caches.match("./") : Response.error())))
  );
});
