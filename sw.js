// Garde l'app sur le téléphone pour qu'elle s'ouvre sans réseau.
// Après une modification d'un fichier, changer VERSION : la nouvelle version
// est téléchargée en arrière-plan et sert au lancement suivant.
const VERSION = '5';
const APP = `app-${VERSION}`;
const ENGINE = 'engine-18.0.8'; // rempli par js/engine.js, conservé d'une version à l'autre

const FILES = [
  './',
  'app.css',
  'pieces.css',
  'manifest.webmanifest',
  'fonts/archivo.woff2',
  'icons/icon.svg',
  'icons/icon-180.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'js/app.js',
  'js/board.js',
  'js/book.js',
  'js/chesscom.js',
  'js/curve.js',
  'js/engine.js',
  'js/game.js',
  'js/icons.js',
  'js/repertoire.js',
  'js/store.js',
  'js/tactics.js',
  'js/trends.js',
  'js/why.js',
  'vendor/chess.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(APP)
      .then((cache) => cache.addAll(FILES.map((file) => new Request(file, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((n) => n !== APP && n !== ENGINE).map((n) => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  // chess.com passe toujours par le réseau ; l'app garde elle-même les parties déjà lues.
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  const wanted = request.mode === 'navigate' ? './' : request;
  event.respondWith(caches.match(wanted, { ignoreSearch: true }).then((hit) => hit ?? fetch(request)));
});
