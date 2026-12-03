// Service worker: guarda la app para abrirla sin internet (Android e iPhone).
// Al publicar una versión nueva, cambie VERSION para que los celulares la descarguen.
// Si agrega un archivo .js o .json a la app, agréguelo también a ARCHIVOS.
const VERSION = 'aph-v0.2.1';
const ARCHIVOS = [
  './', 'index.html', 'manifest.webmanifest', 'esquema_aph.json', 'catalogo_inicial.json',
  'css/app.css',
  'js/app.js', 'js/util.js', 'js/db.js', 'js/modelo.js', 'js/catalogos.js', 'js/campos.js',
  'js/ui.js', 'js/imprimir.js', 'js/nucleo.js', 'js/exportar.js', 'js/inventario.js', 'js/envio.js',
  'js/plataforma.js',
  'inventarios/indice.json', 'inventarios/ptt511.json', 'inventarios/m3.json',
  'icons/icono-180.png', 'icons/icono-192.png', 'icons/icono-512.png',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(ARCHIVOS)));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// La versión nueva espera hasta que el usuario toque "Actualizar" (no se cambia en medio de un APH).
self.addEventListener('message', e => { if (e.data === 'actualizar') self.skipWaiting(); });

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  const navegacion = e.request.mode === 'navigate';
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true })
      .then(r => r || fetch(e.request).catch(() => (navegacion
        ? caches.match('index.html')
        // Nunca devolver HTML en lugar de un módulo o un JSON: mejor un error claro.
        : new Response('Sin conexión y sin copia guardada', { status: 503, headers: { 'Content-Type': 'text/plain' } }))))
  );
});
