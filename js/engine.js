// Stockfish 18 (version « lite », un fil par instance), livré avec l'app.
//
// Le moteur est téléchargé une fois puis gardé dans le cache du téléphone : les analyses
// marchent ensuite sans réseau. Plusieurs instances tournent côte à côte et se partagent
// les positions d'une même partie, ce qui divise d'autant le temps d'attente.

const JS = new URL('../engine/stockfish-18-lite-single.js', import.meta.url).href;
const WASM = new URL('../engine/stockfish-18-lite-single.wasm', import.meta.url).href;
const WASM_SIZE = 7295411;
const CDN = 'https://cdn.jsdelivr.net/npm/stockfish@18.0.8/bin/'; // secours si l'hébergement n'a pas le moteur
const CACHE = 'engine-18.0.8'; // même nom dans sw.js

/* ---------- Téléchargement ---------- */

let files = null;
let downloaded = 0;
const watchers = new Set();

async function grab(url, type, size, onBytes) {
  const cache = 'caches' in globalThis ? await caches.open(CACHE).catch(() => null) : null;
  const hit = await cache?.match(url);
  if (hit) return hit.blob();

  let blob;
  try {
    blob = await download(url, type, size, onBytes);
  } catch {
    blob = await download(CDN + url.split('/').pop(), type, size, onBytes);
  }
  // Échec sans gravité (stockage plein) : on retéléchargera la prochaine fois.
  await cache?.put(url, new Response(blob, { headers: { 'Content-Type': type } })).catch(() => {});
  return blob;
}

async function download(url, type, size, onBytes) {
  const response = await fetch(url);
  // Certains hébergeurs répondent par une page d'accueil quand un fichier manque.
  if (!response.ok || /html/.test(response.headers.get('Content-Type') ?? '')) throw new Error(`${url} : ${response.status}`);
  const chunks = [];
  let bytes = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    bytes += value.length;
    onBytes?.(bytes);
  }
  if (size && bytes !== size) throw new Error(`${url} : ${bytes} octets au lieu de ${size}`);
  return new Blob(chunks, { type });
}

// onProgress reçoit une part de 0 à 1. Plusieurs appels partagent le même téléchargement.
export async function loadEngine(onProgress) {
  if (onProgress) watchers.add(onProgress);
  if (!files) {
    downloaded = 0;
    files = Promise.all([
      grab(JS, 'text/javascript').then((b) => b.text()),
      grab(WASM, 'application/wasm', WASM_SIZE, (n) => {
        downloaded = n / WASM_SIZE;
        watchers.forEach((w) => w(downloaded));
      }),
    ]).then(([js, wasm]) => ({ js, wasm }));
  } else if (downloaded) onProgress?.(downloaded);
  try {
    return await files;
  } catch (error) {
    files = null;
    throw error;
  } finally {
    watchers.delete(onProgress);
  }
}

/* ---------- Une instance ---------- */

class Engine {
  static async start({ js, wasm }) {
    // Le script et le .wasm viennent de la page, qui les a déjà : rien à redemander au réseau.
    const wasmUrl = URL.createObjectURL(wasm);
    const prelude = `{const get=self.fetch.bind(self);self.fetch=()=>get(${JSON.stringify(wasmUrl)})}\n`;
    const jsUrl = URL.createObjectURL(new Blob([prelude, js], { type: 'text/javascript' }));
    try {
      return await new Engine(new Worker(jsUrl)).handshake(20000);
    } catch {
      // Secours : chargement classique, le moteur va chercher lui-même son fichier .wasm.
      return await new Engine(new Worker(JS)).handshake(45000);
    } finally {
      URL.revokeObjectURL(jsUrl);
      URL.revokeObjectURL(wasmUrl);
    }
  }

  constructor(worker) {
    this.worker = worker;
    this.gone = new Promise((resolve) => (this.leave = resolve));
    this.turn = Promise.resolve();
    this.onLine = null;
    this.onFail = null;
    this.silence = 0;
    worker.onmessage = (e) => {
      this.silence = 0;
      this.onLine?.(String(e.data));
    };
    worker.onerror = (e) => {
      e.preventDefault?.();
      this.kill(new Error(e.message || 'Le moteur s’est arrêté'));
    };
  }

  kill(error = new Error('Moteur congédié')) {
    if (!this.worker) return;
    this.worker.terminate();
    this.worker = null;
    this.onFail?.(error);
    this.leave();
  }

  stop() {
    this.worker?.postMessage('stop');
  }

  // Envoie des commandes et attend la ligne qui commence par `until`. Les demandes passent
  // une par une : une nouvelle analyse attend que le moteur ait lâché la précédente.
  ask(...request) {
    const answer = this.turn.then(() => this.exchange(...request));
    this.turn = answer.catch(() => {});
    return answer;
  }

  // Sans nouvelle du moteur pendant `patience` ms (app visible), il est déclaré perdu. On compte
  // des battements plutôt qu'une heure de fin, car iOS gèle l'app en arrière-plan.
  exchange(commands, until, patience, onLine) {
    return new Promise((resolve, reject) => {
      if (!this.worker) return reject(new Error('Moteur arrêté'));
      this.silence = 0;
      const beat = setInterval(() => {
        if (document.visibilityState !== 'visible') return;
        this.silence += 1000;
        if (this.silence >= patience) this.kill(new Error('Le moteur ne répond plus'));
      }, 1000);
      const settle = (fn, value) => {
        clearInterval(beat);
        this.onLine = this.onFail = null;
        fn(value);
      };
      this.onFail = (error) => settle(reject, error);
      this.onLine = (line) => {
        if (line.startsWith(until)) settle(resolve, line);
        else onLine?.(line);
      };
      commands.forEach((c) => this.worker.postMessage(c));
    });
  }

  async handshake(patience) {
    await this.ask(['uci'], 'uciok', patience);
    await this.ask(['setoption name Hash value 32', 'isready'], 'readyok', patience);
    return this;
  }

  newGame() {
    return this.ask(['ucinewgame', 'isready'], 'readyok', 20000);
  }

  // Résultat vu par le camp au trait : { cp | mate, best, pv }. `among` limite la recherche à certains coups.
  async search(fen, depth, among) {
    let last = {};
    const go = `go depth ${depth}${among ? ` searchmoves ${among.join(' ')}` : ''}`;
    const line = await this.ask([`position fen ${fen}`, go], 'bestmove', 60000, (info) => {
      if (info.startsWith('info') && info.includes(' pv ') && !info.includes('bound')) last = parseInfo(info);
    });
    return { ...last, best: line.split(' ')[1] };
  }
}

function parseInfo(line) {
  const words = line.split(' ');
  const out = {};
  for (let i = 0; i < words.length; i++) {
    if (words[i] === 'depth' && out.depth == null) out.depth = Number(words[i + 1]);
    else if (words[i] === 'score') out[words[i + 1]] = Number(words[i + 2]);
    else if (words[i] === 'pv') {
      out.pv = words.slice(i + 1, i + 9); // huit demi-coups suffisent à l'affichage
      break;
    }
  }
  return out;
}

/* ---------- L'équipe ---------- */

const LANES = Math.min(3, Math.max(1, (navigator.hardwareConcurrency || 2) - 1));
const team = []; // démarrages en cours ou réussis
let running = 0;
let dismissal = null;

function member(k, sources) {
  if (!team[k]) {
    const starting = Engine.start(sources);
    const forget = () => {
      if (team[k] === starting) team[k] = null;
    };
    starting.then((engine) => engine.gone.then(forget), forget);
    team[k] = starting;
  }
  return team[k];
}

// Chaque instance occupe une bonne centaine de Mo : au repos on les congédie, sinon iOS
// ferme l'app dès qu'on passe à une autre. Elles redémarrent en une fraction de seconde.
function dismiss() {
  clearTimeout(dismissal);
  if (running) return;
  for (const starting of team.splice(0)) starting?.then((engine) => engine.kill(), () => {});
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'hidden') return;
  dismiss();
  rest();
});

// Les instances se répartissent la partie par blocs de positions qui se suivent, et chaque bloc
// part d'une mémoire vide : les notes sont les mêmes à chaque analyse, quel que soit l'appareil.
const BLOCK = 10;

// Pour chaque position de `todo`, appelle examine(i, search), où search(fen, coups) interroge Stockfish.
// Se termine sans erreur dès que tout est examiné, ou que `signal` est interrompu.
export async function analyse({ todo, depth, signal, examine, onProgress }) {
  running++;
  try {
    const sources = await loadEngine(onProgress);
    const blocks = new Map();
    for (const i of todo) {
      const b = Math.floor(i / BLOCK);
      if (!blocks.has(b)) blocks.set(b, []);
      blocks.get(b).push(i);
    }
    const queue = [...blocks.values()];
    let left = todo.length;
    let started = false;
    let over;
    const complete = new Promise((resolve) => (over = resolve));
    signal.addEventListener('abort', over, { once: true });

    const work = async (k) => {
      const engine = await member(k, sources);
      const stop = () => engine.stop();
      signal.addEventListener('abort', stop, { once: true });
      const search = async (fen, among) => {
        const raw = await engine.search(fen, depth, among);
        signal.throwIfAborted(); // recherche écourtée : la note ne vaut rien
        return raw;
      };
      while (queue.length && !signal.aborted) {
        const block = queue.shift();
        try {
          await engine.newGame();
          started = true;
          while (block.length && !signal.aborted) {
            await examine(block[0], search);
            block.shift();
            if (!--left) over();
          }
        } catch (error) {
          if (signal.aborted) return;
          queue.unshift(block); // ce qui reste du bloc repart dans la file
          throw error;
        }
      }
      signal.removeEventListener('abort', stop);
    };

    // Après un incident, on reprend ce qui reste avec une seule instance.
    let error = null;
    for (let attempt = 0; attempt < 3 && left && !signal.aborted; attempt++) {
      const lanes = Array.from({ length: attempt ? 1 : Math.min(LANES, queue.length) }, (_, k) => work(k));
      const ends = await Promise.race([Promise.allSettled(lanes), complete]);
      if (Array.isArray(ends)) error = ends.find((e) => e.status === 'rejected')?.reason ?? error;
      if (!started) break;
    }
    if (left && !signal.aborted) throw error ?? new Error('Analyse incomplète');
  } finally {
    running--;
    clearTimeout(dismissal);
    dismissal = setTimeout(dismiss, 20000);
  }
}

/* ---------- À la demande : les coups qu'on essaie ---------- */

// Une instance à part, pour répondre tout de suite même pendant l'analyse de la partie.
let solo = null;
let ticket = 0;
let idle = null;

// Évalue `fen` et rend compte à chaque profondeur atteinte (onInfo). Une nouvelle demande interrompt
// la précédente, qui rend alors null.
export async function think(fen, depth, onInfo) {
  const mine = ++ticket;
  clearTimeout(idle);
  const sources = await loadEngine();
  if (mine !== ticket) return null;
  if (!solo) {
    const starting = Engine.start(sources);
    const forget = () => {
      if (solo === starting) solo = null;
    };
    starting.then((engine) => engine.gone.then(forget), forget);
    solo = starting;
  }
  const engine = await solo;
  if (mine !== ticket) return null;
  engine.stop(); // la recherche précédente s'arrête, la nouvelle part juste après
  let last = {};
  try {
    const line = await engine.ask([`position fen ${fen}`, `go depth ${depth}`], 'bestmove', 60000, (info) => {
      if (mine !== ticket || !info.startsWith('info') || !info.includes(' pv ') || info.includes('bound')) return;
      last = parseInfo(info);
      onInfo?.(last);
    });
    if (mine !== ticket) return null;
    idle = setTimeout(rest, 60000);
    return { ...last, best: line.split(' ')[1] };
  } catch (error) {
    if (mine !== ticket) return null;
    throw error;
  }
}

// Congédie cette instance : écran de la partie quitté, app en arrière-plan, rien à faire depuis une minute.
export function rest() {
  clearTimeout(idle);
  ticket++;
  solo?.then((engine) => engine.kill(), () => {});
  solo = null;
}
