// Écrans, gestes et enchaînements. La lecture des parties est dans game.js,
// le moteur dans engine.js, la mémoire dans store.js.
import { parsePgn, readEval, rate, rivals, tally, lineToSan, moveNumber, KINDS, KIND_ORDER, isFault, isFeat } from './game.js';
import { fetchMonths, fetchMonth, monthOf, fromPgn, ChesscomError } from './chesscom.js';
import { loadEngine, analyse } from './engine.js';
import * as store from './store.js';
import { prefs } from './store.js';
import { Board } from './board.js';
import { Scrubber, curveSvg } from './curve.js';
import { icons, paces, mark } from './icons.js';

const $ = (selector, root = document) => root.querySelector(selector);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const DEFAULT_USER = 'weedend02';

const S = {
  user: prefs.get('user', DEFAULT_USER),
  depth: prefs.get('depth', 15),
  filter: 'all',
  months: [], // adresses des mois joués, du plus ancien au plus récent
  loaded: new Map(), // adresse du mois -> { at, games }
  imports: new Map(),
  reviews: new Map(), // résumé des analyses, pour la liste
  games: [],
  game: null, // partie ouverte
  ply: 0,
  flipped: false,
};

/* ================================================================== */
/* Mots et coups                                                       */
/* ================================================================== */

// Une figurine remplace la lettre anglaise ; VoiceOver lit la notation française.
const FRENCH = { K: 'R', Q: 'D', R: 'T', B: 'F', N: 'C' };
const PIECES = { n: 'cavalier', b: 'fou', r: 'tour', q: 'dame' };
const san = (text) =>
  `<span class="san"><span class="vh">${esc(text.replace(/[KQRBN]/g, (c) => FRENCH[c]))}</span>` +
  `<span aria-hidden="true">${esc(text).replace(/[KQRBN]/g, (c) => `<i class="fig w${c}"></i>`)}</span></span>`;

const pct = (v) => `${Math.round(v)} %`;
const score = (v) => (v == null ? '' : v.toFixed(1));
const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`;

const clock = new Intl.DateTimeFormat('fr-CH', { hour: '2-digit', minute: '2-digit' });
const dayLong = new Intl.DateTimeFormat('fr-CH', { weekday: 'long', day: 'numeric', month: 'long' });
const dayYear = new Intl.DateTimeFormat('fr-CH', { day: 'numeric', month: 'long', year: 'numeric' });
const monthName = new Intl.DateTimeFormat('fr-CH', { month: 'long', year: 'numeric' });

function dayLabel(at) {
  const date = new Date(at);
  const now = new Date();
  const midnight = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((midnight(now) - midnight(date)) / 864e5);
  if (days === 0) return 'Aujourd’hui';
  if (days === 1) return 'Hier';
  return date.getFullYear() === now.getFullYear() ? dayLong.format(date) : dayYear.format(date);
}

/* ================================================================== */
/* Liste des parties                                                   */
/* ================================================================== */

const ui = {
  home: $('#home'),
  games: $('#games'),
  filters: $('#filters'),
  notice: $('#notice'),
  older: $('#older'),
  refresh: $('#refresh'),
  game: $('#game'),
  verdict: $('#verdict'),
  bar: $('#bar'),
  faults: $('#faults'),
};

function notice(text, bad = false) {
  ui.notice.textContent = text;
  ui.notice.classList.toggle('bad', bad);
}

function gather() {
  S.games = [...[...S.loaded.values()].flatMap((m) => m.games), ...S.imports.values()].sort((a, b) => b.at - a.at);
}

function rowHtml(g) {
  const [letter, word] = g.mine
    ? { win: ['V', 'Victoire contre'], draw: ['N', 'Nulle contre'], loss: ['D', 'Défaite contre'] }[g.result] ?? ['–', 'Partie contre']
    : [{ win: '1-0', draw: '½', loss: '0-1' }[g.result] ?? '–', g.how];
  const other = g.me === 'w' ? g.black : g.white;
  const who = g.mine
    ? `${esc(other.name)} <small>${esc(other.rating)}</small>`
    : `${esc(g.white.name)} <small>contre</small> ${esc(g.black.name)}`;
  const review = S.reviews.get(g.key);
  const acc = review?.done && g.mine ? review.acc[g.me] : null;
  const gems = g.mine ? review?.brilliant?.[g.me] : 0;
  return `<button class="row" type="button" data-key="${esc(g.key)}">
    <span class="res ${(g.mine && g.result) || 'none'}"><span class="vh">${word}</span><span aria-hidden="true">${letter}</span></span>
    <span class="who">${who}</span>
    <span class="score">${gems ? `${mark('brilliant')}<span class="vh">${plural(gems, 'coup brillant', 'coups brillants')}, </span>` : ''}${
      acc == null ? '' : `<span class="vh">précision</span>${score(acc)}`
    }</span>
    <span class="meta">${paces[g.pace]?.icon ?? ''}<span>${g.imported ? 'PGN' : clock.format(g.at)}</span>${
      g.mine ? `<span>${g.me === 'w' ? 'Blancs' : 'Noirs'}</span>` : ''
    }<span class="op">${esc(g.opening)}</span></span>
    ${review ? `<span class="ribbon">${curveSvg(review.curve, g.me)}</span>` : ''}
  </button>`;
}

let listed = null;
function renderList() {
  $('#account span').textContent = S.user || 'Ton pseudo';

  const played = Object.keys(paces).filter((p) => S.games.some((g) => g.pace === p));
  if (S.filter !== 'all' && !played.includes(S.filter)) S.filter = 'all';
  ui.filters.innerHTML =
    played.length < 2
      ? ''
      : [['all', 'Toutes'], ...played.map((p) => [p, paces[p].label])]
          .map(([id, label]) => `<button type="button" data-pace="${id}" aria-pressed="${S.filter === id}">${label}</button>`)
          .join('');

  let day = null;
  let html = '';
  for (const g of S.games) {
    if (S.filter !== 'all' && g.pace !== S.filter) continue;
    const label = dayLabel(g.at);
    if (label !== day) {
      html += `${day ? '</ul>' : ''}<h2 class="day">${label}</h2><ul>`;
      day = label;
    }
    html += `<li>${rowHtml(g)}</li>`;
  }
  // Rien de neuf : on laisse la liste en place, là où le doigt l'a laissée.
  if (html !== listed) ui.games.innerHTML = day ? `${html}</ul>` : '';
  listed = html;

  const next = nextMonth();
  ui.older.hidden = !next;
  if (next) {
    const { year, month } = monthOf(next);
    ui.older.textContent = `Charger ${monthName.format(new Date(year, month - 1, 1))}`;
  }
}

function updateRow(key) {
  const row = ui.games.querySelector(`[data-key="${CSS.escape(key)}"]`);
  const g = row && S.games.find((x) => x.key === key);
  if (!g) return;
  row.outerHTML = rowHtml(g);
  listed = null;
}

/* ---------- Mois chess.com, gardés sur le téléphone ---------- */

const nextMonth = () => S.months.findLast((m) => !S.loaded.has(m));
const cacheKey = (user, month) => `${user.toLowerCase()}|${month}`;
const finished = (month, at) => at > monthOf(month).end;

async function loadMonth(user, month, { fresh = false } = {}) {
  let entry = fresh ? null : await store.get('months', cacheKey(user, month));
  if (!entry || (!finished(month, entry.at) && navigator.onLine)) {
    try {
      entry = { at: Date.now(), games: await fetchMonth(month, user) };
      store.set('months', cacheKey(user, month), entry);
      const known = prefs.get(`months:${user.toLowerCase()}`, []);
      if (!known.includes(month)) prefs.set(`months:${user.toLowerCase()}`, [...known, month].sort());
    } catch (error) {
      if (!entry) throw error;
    }
  }
  if (user !== S.user) return;
  S.loaded.set(month, entry);
  gather();
  renderList();
}

// Ce qu'on a déjà sur le téléphone s'affiche tout de suite, avant toute requête.
async function showCached() {
  const user = S.user;
  S.loaded.clear();
  S.months = prefs.get(`months:${user.toLowerCase()}`, []);
  let count = 0;
  for (const month of S.months.toReversed()) {
    if (count >= 20) break;
    const entry = await store.get('months', cacheKey(user, month));
    if (user !== S.user) return;
    if (!entry) continue;
    S.loaded.set(month, entry);
    count += entry.games.length;
  }
  gather();
  renderList();
}

let refreshing = null;
let readAt = 0;

function refresh() {
  refreshing ??= doRefresh().finally(() => {
    refreshing = null;
    ui.refresh.classList.remove('busy');
  });
  return refreshing;
}

async function doRefresh() {
  const user = S.user;
  if (!user) return openSheet('#accountSheet');
  ui.refresh.classList.add('busy');
  if (!S.games.length) notice('Récupération de tes parties sur chess.com…');
  try {
    const months = await fetchMonths(user);
    if (user !== S.user) return;
    S.months = months;
    // Le mois en cours, et ceux qui n'étaient pas finis quand on les a lus.
    const open = months.filter((m) => m === months.at(-1) || (S.loaded.has(m) && !finished(m, S.loaded.get(m).at)));
    for (const month of open.reverse()) await loadMonth(user, month, { fresh: true });
    while (user === S.user && nextMonth() && [...S.loaded.values()].reduce((n, m) => n + m.games.length, 0) < 20) {
      await loadMonth(user, nextMonth());
    }
    if (user !== S.user) return;
    readAt = Date.now();
    notice([...S.loaded.values()].some((m) => m.games.length) ? '' : `Aucune partie trouvée pour ${user}.`);
    renderList();
  } catch (error) {
    if (user !== S.user) return;
    const code = error instanceof ChesscomError ? error.message : '';
    const have = S.loaded.size > 0;
    if (code === 'unknown') notice(`Le pseudo «\u00a0${user}\u00a0» n’existe pas sur chess.com. Touche-le pour le corriger.`, true);
    else if (code === 'offline') {
      notice(have ? 'Pas de connexion\u00a0: voici les parties déjà chargées.' : 'chess.com est injoignable. Vérifie ta connexion, puis actualise.', !have);
    } else notice('chess.com ne répond pas correctement pour l’instant. Réessaie dans une minute.', true);
  }
}

/* ================================================================== */
/* Analyse                                                             */
/* ================================================================== */

let job = null; // { game, controller }

function buildGame(record) {
  const parsed = parsePgn(record.pgn);
  const n = parsed.fens.length;
  const game = {
    ...record,
    ...parsed,
    raws: new Array(n).fill(null),
    evals: new Array(n).fill(null),
    seconds: new Array(n - 1).fill(null), // ce que valait le deuxième choix, quand le joueur a trouvé le premier
    verdicts: new Array(n - 1).fill(null),
    depth: S.depth,
    status: 'idle', // idle | running | done | error
    download: null,
  };
  return settle(game);
}

function settle(game) {
  game.evals = game.positions.map((p, i) => readEval(p, game.raws[i]));
  rate(game);
  return game;
}

function setEval(game, i, raw) {
  game.raws[i] = raw;
  game.evals[i] = readEval(game.positions[i], raw);
  rate(game, [i - 1, i, i + 1]);
}

function setSecond(game, i, { cp, mate, best }) {
  game.seconds[i] = { cp, mate, best };
  rate(game, [i]);
}

const rated = (game) => game.evals.every(Boolean);
const unfinished = (game) =>
  game.positions.flatMap((_, i) => (!game.evals[i] || (game.moves[i] && !game.seconds[i] && rivals(game, i)) ? [i] : []));

const curveOf = (game) => game.evals.map((e) => (e ? Math.round(e.wp * 10) / 10 : null));

let saveTimer = null;
function save(game, soon) {
  if (game.dropped) return;
  if (soon) {
    saveTimer ??= setTimeout(() => save(game), 2000);
    return;
  }
  clearTimeout(saveTimer);
  saveTimer = null;
  const counts = tally(game);
  const review = {
    depth: game.depth,
    done: rated(game),
    acc: { w: counts.w.acc, b: counts.b.acc },
    brilliant: { w: counts.w.n.brilliant || 0, b: counts.b.n.brilliant || 0 },
    curve: curveOf(game),
  };
  S.reviews.set(game.key, review);
  updateRow(game.key);
  store.set('reviews', game.key, review);
  store.set('analyses', game.key, { depth: game.depth, raws: game.raws, seconds: game.seconds });
}

async function startAnalysis(game, { fresh = false } = {}) {
  job?.controller.abort();
  const controller = new AbortController();
  job = { game, controller };
  if (fresh) {
    game.raws.fill(null);
    game.seconds.fill(null);
    game.depth = S.depth;
    settle(game);
  }
  game.status = 'running';
  keepAwake(true);
  paintAnalysis(game);
  let status;
  try {
    const show = () => {
      game.download = null;
      save(game, true);
      paintAnalysis(game);
    };
    await analyse({
      todo: unfinished(game),
      depth: game.depth,
      signal: controller.signal,
      onProgress: (part) => {
        game.download = part < 1 ? part : null;
        paintAnalysis(game);
      },
      examine: async (i, search) => {
        if (!game.evals[i]) {
          setEval(game, i, await search(game.fens[i]));
          show();
        }
        const others = rivals(game, i);
        if (others) {
          setSecond(game, i, await search(game.fens[i], others));
          show();
        }
      },
    });
    status = controller.signal.aborted ? 'idle' : 'done';
  } catch (error) {
    console.error(error);
    status = rated(game) ? 'done' : 'error'; // sans les deuxièmes choix, le bilan reste bon
  }
  // Relancée entre-temps : c'est la nouvelle analyse qui tient l'état de la partie.
  if (job?.game === game && job.controller !== controller) return;
  game.status = status;
  game.download = null;
  if (game.raws.some(Boolean)) save(game);
  if (job?.controller === controller) {
    job = null;
    keepAwake(false);
  }
  paintAnalysis(game);
}

// L'écran reste allumé pendant l'analyse : téléphone verrouillé, iOS met l'app en pause.
let lock = null;
async function keepAwake(on) {
  try {
    if (!on) {
      await lock?.release();
      lock = null;
    } else if (!lock && document.visibilityState === 'visible') {
      lock = (await navigator.wakeLock?.request('screen')) ?? null;
      lock?.addEventListener('release', () => (lock = null));
    }
  } catch { /* refusé (batterie faible) : l'analyse reprendra au retour dans l'app */ }
}

/* ================================================================== */
/* Écran d'une partie                                                  */
/* ================================================================== */

const board = new Board($('#board'));
const scrubber = new Scrubber($('#scrub'), (ply) => go(ply));

let opening = false;
async function openGame(key, options) {
  if (opening) return; // double appui
  opening = true;
  try {
    await enterGame(key, options);
  } finally {
    opening = false;
  }
}

async function enterGame(key, { ply = 0, push = true, instant = false } = {}) {
  const record = S.games.find((g) => g.key === key);
  if (!record) return;
  let game = job?.game.key === key ? job.game : null;
  if (!game) {
    try {
      game = buildGame(record);
    } catch {
      notice('Cette partie n’est pas lisible.', true);
      return;
    }
    const saved = await store.get('analyses', key);
    if (saved?.raws.length === game.fens.length) {
      game.raws = saved.raws;
      game.seconds = saved.seconds ?? game.seconds; // absents des analyses d'avant la version 3
      game.depth = saved.depth;
      settle(game);
    }
  }
  S.game = game;
  S.ply = Math.min(ply, game.moves.length);
  S.flipped = game.me === 'b';

  $('#outcome').textContent = game.how;
  scrubber.ply = S.ply;
  paintCurve();
  paint();
  ui.verdict.scrollTop = 0;

  if (push) history.pushState({ game: key }, '');
  show(true, instant);
  remember();

  if (!unfinished(game).length) {
    game.status = 'done';
    paint();
  } else if (job?.game !== game) startAnalysis(game);
}

function closeGame({ instant = false } = {}) {
  if (!S.game) return;
  document.querySelectorAll('dialog[open]').forEach((d) => d.close());
  S.game = null;
  show(false, instant);
  remember();
}

function show(open, instant) {
  ui.game.classList.toggle('instant', instant);
  ui.game.classList.toggle('open', open);
  ui.game.inert = !open;
  ui.home.inert = open;
  document.documentElement.classList.toggle('locked', open);
}

// iOS peut fermer l'app en arrière-plan : on note où on en était pour y revenir.
function remember() {
  prefs.set('last', S.game ? { key: S.game.key, ply: S.ply, at: Date.now() } : null);
}

const myFaults = (game) =>
  game.moves.flatMap((m, i) => (isFault(game.verdicts[i]) && (!game.mine || m.color === game.me) ? [i + 1] : []));

function go(ply) {
  const game = S.game;
  if (!game) return;
  const to = Math.max(0, Math.min(game.moves.length, ply));
  if (to === S.ply) return;
  const slide = Math.abs(to - S.ply) === 1;
  S.ply = to;
  ui.verdict.scrollTop = 0;
  paint(slide);
}

function nextFault() {
  const faults = myFaults(S.game);
  if (faults.length) go(faults.find((p) => p > S.ply) ?? faults[0]);
}

/* ---------- Dessin ---------- */

// Verdicts après lesquels il n'y a pas de meilleur coup à montrer.
const NO_ADVICE = new Set(['brilliant', 'great', 'best', 'book', 'forced']);

let verdictHtml = '';
let scheduled = false;
function paintAnalysis(game) {
  if (game !== S.game || scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => {
    scheduled = false;
    if (game !== S.game) return;
    paintCurve();
    paint();
    if ($('#sheet').open) paintSheet();
  });
}

function paintCurve() {
  const game = S.game;
  const dots = game.moves.flatMap((m, i) =>
    isFault(game.verdicts[i]) || isFeat(game.verdicts[i])
      ? [{ ply: i + 1, wp: game.evals[i + 1].wp, kind: game.verdicts[i].kind, mine: !game.mine || m.color === game.me }]
      : []
  );
  // Les coups du joueur par-dessus ceux de l'adversaire.
  scrubber.draw(game.evals.map((e) => e?.wp ?? null), S.flipped ? 'b' : 'w', dots.sort((a, b) => a.mine - b.mine));
}

function paint(slide = false) {
  const game = S.game;
  const i = S.ply - 1;
  const move = game.moves[i] ?? null;
  const verdict = game.verdicts[i] ?? null;
  const before = game.evals[i];
  const now = game.evals[S.ply];
  const near = S.flipped ? 'b' : 'w';

  board.show({
    fen: game.fens[S.ply],
    flipped: S.flipped,
    move,
    kind: verdict?.kind,
    better: verdict && !NO_ADVICE.has(verdict.kind) ? before.best : null,
    slide,
  });

  const wp = now?.wp ?? 50;
  ui.bar.className = `bar near-${near}`;
  ui.bar.firstElementChild.style.transform = `scaleY(${(near === 'w' ? wp : 100 - wp) / 100})`;

  const counts = tally(game);
  const player = (c) => {
    const p = c === 'w' ? game.white : game.black;
    const acc = rated(game) ? counts[c].acc : null;
    return `<i class="side ${c}"></i><b>${esc(p.name)}</b><small>${esc(p.rating)}</small>${
      acc == null ? '' : `<output aria-label="Précision">${score(acc)}</output>`
    }`;
  };
  $('#top').innerHTML = player(near === 'w' ? 'b' : 'w');
  $('#bottom').innerHTML = player(near);

  const html = move ? moveHtml(game, i, verdict) : startHtml(game, counts);
  if (html !== verdictHtml) ui.verdict.innerHTML = verdictHtml = html;

  scrubber.move(S.ply, move ? `${moveNumber(game, i)} ${move.san}${verdict ? `, ${KINDS[verdict.kind].label}` : ''}` : 'Position de départ');
  $('#prev').disabled = S.ply === 0;
  $('#next').disabled = S.ply === game.moves.length;

  const faults = myFaults(game);
  const label = game.mine ? 'Mes erreurs' : 'Erreurs';
  const rank = faults.indexOf(S.ply) + 1;
  ui.faults.disabled = !faults.length;
  ui.faults.innerHTML =
    !faults.length && game.status === 'done'
      ? 'Aucune erreur'
      : `${label}${faults.length ? ` <b>${rank ? `${rank}/` : ''}${faults.length}</b>` : ''}`;
}

// Avant le premier coup : où en est l'analyse, puis le bilan.
function startHtml(game, counts) {
  if (game.status === 'error') {
    return `<h2>Stockfish n’a pas pu démarrer</h2>
      <p class="soft">Le moteur (7 Mo) se télécharge à la première analyse. Vérifie ta connexion, puis relance.</p>
      <button class="quiet" type="button" data-act="retry">Relancer l’analyse</button>`;
  }
  if (game.status !== 'done') {
    if (game.download != null) {
      return `<h2>Téléchargement de Stockfish, ${pct(game.download * 100)}</h2>
        <p class="soft">7 Mo, une seule fois. Ensuite, les analyses marchent sans réseau.</p>`;
    }
    if (rated(game)) {
      return `<h2>Stockfish cherche les coups brillants</h2>
        <p class="soft">Tout le reste est noté. Tu peux déjà parcourir la partie.</p>`;
    }
    const n = game.verdicts.filter(Boolean).length;
    return `<h2>Stockfish relit la partie</h2>
      <p class="soft">${plural(n, 'coup noté', 'coups notés')} sur ${game.moves.length}. Tu peux déjà la parcourir.</p>`;
  }

  const sides = game.mine ? [game.me] : ['w', 'b'];
  const n = (kind) => sides.reduce((s, c) => s + (counts[c].n[kind] || 0), 0);
  const faults = myFaults(game);
  const worst = faults.reduce((a, p) => (!a || game.verdicts[p - 1].loss > game.verdicts[a - 1].loss ? p : a), 0);
  const title = faults.length ? plural(faults.length, 'coup à revoir', 'coups à revoir') : game.mine ? 'Aucune erreur de ta part' : 'Aucune erreur';
  const gem = game.moves.findIndex((m, i) => game.verdicts[i].kind === 'brilliant' && sides.includes(m.color)) + 1;
  const link = (label, ply) =>
    `<button type="button" data-ply="${ply}">${label}\u00a0: ${moveNumber(game, ply - 1)} ${san(game.moves[ply - 1].san)}</button>`;
  return `<h2>${title}</h2>
    <div class="counts">${KIND_ORDER.filter((k) => k !== 'forced' && n(k)).map(
      (k) => `<span>${mark(k)}<span class="vh">${KINDS[k].label}</span>${n(k)}</span>`
    ).join('')}</div>
    <div class="turning">${gem ? link('Brillant', gem) : ''}${
      worst && game.verdicts[worst - 1].loss >= 10 ? link('Le tournant', worst) : ''
    }</div>`;
}

function moveHtml(game, i, verdict) {
  const move = game.moves[i];
  const name = `${moveNumber(game, i)} ${san(move.san)}`;
  if (!verdict) {
    const gone = game.status === 'error' || game.status === 'idle';
    return `<div class="v-head"><h2>${name}</h2></div>
      <p class="soft">${gone ? 'Ce coup n’est pas encore analysé.' : 'Stockfish n’est pas encore arrivé à ce coup.'}</p>
      ${gone ? '<button class="quiet" type="button" data-act="retry">Relancer l’analyse</button>' : ''}`;
  }
  const before = game.evals[i];
  const after = game.evals[i + 1];
  const { kind } = verdict;
  let html = `<div class="v-head">${mark(kind)}<h2>${name} ${KINDS[kind].says}</h2><output aria-label="Évaluation">${after.text}</output></div>`;

  if (kind === 'forced') return `${html}<p class="soft">C’était le seul coup légal.</p>`;
  if (kind === 'best') return html;
  if (kind === 'book') {
    const last = i === game.theory - 1 && i < game.moves.length - 1;
    const notes = [esc(game.opening), last && 'La partie quitte ensuite les ouvertures connues'].filter(Boolean);
    return html + (notes.length ? `<p class="soft">${notes.join('. ')}.</p>` : '');
  }
  if (kind === 'brilliant') {
    const next = lineToSan(game.fens[i + 1], after.pv ?? [], 5);
    return `${html}<p>C’est un sacrifice de ${PIECES[verdict.gift.piece]}.${
      next.length ? ` <span class="line">La suite prévue\u00a0: ${next.map((m) => san(m.san)).join(' ')}</span>` : ''
    }</p>`;
  }
  if (kind === 'great') {
    const other = lineToSan(game.fens[i], [game.seconds[i].best], 1)[0];
    return `${html}<p>Le deuxième choix${other ? `, ${san(other.san)},` : ''} ne laissait que ${pct(verdict.second)} de chances de gain au lieu de ${pct(verdict.from)}.</p>`;
  }

  const line = lineToSan(game.fens[i], before.pv?.length ? before.pv : [before.best], 6);
  if (line.length) {
    html += `<p>Le meilleur coup était <span class="better">${san(line[0].san)}</span>${
      line.length > 1 ? ` <span class="line">puis ${line.slice(1).map((m) => san(m.san)).join(' ')}</span>` : ''
    }</p>`;
  }
  if (isFault(verdict)) {
    const own = move.color === game.me;
    const whose = !game.mine ? `Les chances des ${move.color === 'w' ? 'Blancs' : 'Noirs'}` : own ? 'Tes chances de gain' : 'Ses chances de gain';
    html += '<p class="soft">';
    if (kind === 'miss') {
      const slip = !game.mine
        ? `Les ${move.color === 'w' ? 'Noirs' : 'Blancs'} venaient de se tromper`
        : own ? 'Ton adversaire venait de se tromper' : 'Tu venais de te tromper';
      html += verdict.mate ? `Il y avait mat en ${verdict.mate}. ` : `${slip} avec ${san(game.moves[i - 1].san)}. `;
    }
    html += `${whose} passent de ${pct(verdict.from)} à ${pct(verdict.to)}.`;
    if ((kind === 'mistake' || kind === 'blunder') && after.pv?.length) {
      const reply = lineToSan(game.fens[i + 1], after.pv, 1)[0];
      if (reply) html += ` ${!game.mine ? 'La meilleure réponse est' : own ? 'La meilleure réponse adverse est' : 'Ta meilleure réponse est'} ${san(reply.san)}.`;
    }
    html += '</p>';
  }
  return html;
}

/* ---------- Feuille de partie ---------- */

function paintSheet() {
  const game = S.game;
  const counts = tally(game);
  const [a, b] = game.mine && game.me === 'b' ? ['b', 'w'] : ['w', 'b'];
  const name = (c) => esc((c === 'w' ? game.white : game.black).name);
  const acc = (c) => (rated(game) ? score(counts[c].acc) : '') || '–';
  $('#tally').innerHTML = `<thead><tr><td></td><th scope="col">${name(a)}</th><th scope="col">${name(b)}</th></tr></thead>
    <tbody><tr class="acc"><th scope="row">Précision</th><td>${acc(a)}</td><td>${acc(b)}</td></tr>
    ${KIND_ORDER.filter((k) => counts[a].n[k] || counts[b].n[k]).map(
      (k) => `<tr><th scope="row"><span>${mark(k)}${KINDS[k].label}</span></th><td>${counts[a].n[k] || 0}</td><td>${counts[b].n[k] || 0}</td></tr>`
    ).join('')}</tbody>`;

  const cell = (i) =>
    `<button type="button" data-ply="${i + 1}"${S.ply === i + 1 ? ' class="now" aria-current="true"' : ''}>${san(game.moves[i].san)}${
      game.verdicts[i] ? `${mark(game.verdicts[i].kind)}<span class="vh">${KINDS[game.verdicts[i].kind].label}</span>` : ''
    }</button>`;
  let rows = '';
  for (let i = 0; i < game.moves.length; ) {
    const number = game.positions[i].number;
    const white = game.moves[i].color === 'w' ? cell(i++) : '<span></span>';
    const black = game.moves[i]?.color === 'b' ? cell(i++) : '';
    rows += `<div><small>${number}</small>${white}${black}</div>`;
  }
  $('#moves').innerHTML = rows;

  const date = game.imported ? pgnDate(game.headers.Date) : `${dayYear.format(game.at)}, ${clock.format(game.at)}`;
  $('#facts').innerHTML = [
    ['Résultat', esc(game.how)],
    ['Ouverture', esc(game.opening)],
    ['Cadence', esc(paces[game.pace]?.label)],
    ['Jouée le', esc(date)],
    ['Analyse', game.status === 'done' ? `Stockfish 18, profondeur ${game.depth}` : ''],
    ['En ligne', game.url ? `<a href="${esc(game.url)}" target="_blank" rel="noopener">Voir la partie${icons.out}</a>` : ''],
  ]
    .filter(([, v]) => v)
    .map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`)
    .join('');
  $('#depth').value = String(S.depth);
  $('#drop').hidden = !game.imported;
}

function pgnDate(text = '') {
  const [y, m, d] = text.split('.').map(Number);
  return y && m && d ? dayYear.format(new Date(y, m - 1, d)) : '';
}

/* ================================================================== */
/* Feuilles : ouverture, fermeture en tirant vers le bas               */
/* ================================================================== */

function openSheet(selector) {
  const sheet = $(selector);
  sheet.style.removeProperty('--drag');
  sheet.showModal();
  document.documentElement.classList.add('locked');
  $('.sheet-body', sheet).scrollTop = 0;
}

for (const sheet of document.querySelectorAll('.sheet')) {
  $('.close', sheet).innerHTML = icons.close;
  $('.close', sheet).addEventListener('click', () => sheet.close());
  sheet.addEventListener('click', (e) => e.target === sheet && sheet.close());
  sheet.addEventListener('close', () => {
    document.documentElement.classList.toggle('locked', !!S.game);
    // iOS décale parfois la page quand le clavier se referme.
    window.scrollTo(0, window.scrollY);
  });

  const grip = $('.grip', sheet);
  let from = null;
  grip.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    from = e.clientY;
    grip.setPointerCapture(e.pointerId);
    sheet.classList.add('dragging');
  });
  grip.addEventListener('pointermove', (e) => {
    if (from != null) sheet.style.setProperty('--drag', `${Math.max(0, e.clientY - from)}px`);
  });
  const release = (e) => {
    if (from == null) return;
    const far = e.type === 'pointerup' && e.clientY - from > 90;
    from = null;
    sheet.classList.remove('dragging');
    if (far) sheet.close();
    else sheet.style.setProperty('--drag', '0px');
  };
  grip.addEventListener('pointerup', release);
  grip.addEventListener('pointercancel', release);
}

/* ================================================================== */
/* Gestes                                                              */
/* ================================================================== */

$('#account').insertAdjacentHTML('beforeend', icons.down);
$('#add').innerHTML = icons.plus;
ui.refresh.innerHTML = icons.refresh;
$('#back').innerHTML = `${icons.back}Parties`;
$('#flip').innerHTML = icons.flip;
$('#openSheet').innerHTML = icons.sheet;
$('.pick').insertAdjacentHTML('beforeend', icons.down);
$('#prev').innerHTML = icons.prev;
$('#next').innerHTML = icons.next;

ui.games.addEventListener('click', (e) => {
  const row = e.target.closest('.row');
  if (row) openGame(row.dataset.key);
});
ui.filters.addEventListener('click', (e) => {
  const button = e.target.closest('button');
  if (!button) return;
  S.filter = button.dataset.pace;
  renderList();
});
ui.refresh.addEventListener('click', refresh);
ui.older.addEventListener('click', async () => {
  ui.older.disabled = true;
  try {
    await loadMonth(S.user, nextMonth());
    notice('');
  } catch {
    notice('Ce mois n’a pas pu être chargé. Vérifie ta connexion.', true);
  }
  ui.older.disabled = false;
});

$('#account').addEventListener('click', () => {
  $('#user').value = S.user;
  openSheet('#accountSheet');
  $('#user').select();
});
$('#accountForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const user = $('#user').value.trim();
  if (!user) return;
  $('#user').blur();
  $('#accountSheet').close();
  if (user !== S.user) {
    S.user = user;
    prefs.set('user', user);
    notice('');
    await showCached();
    await refreshing;
  }
  refresh();
});

// Un seul bouton : cadre vide, il colle ce qui a été copié dans chess.com et lance l'analyse.
const labelImport = () => {
  $('#importGo').textContent = $('#pgn').value.trim() || !navigator.clipboard?.readText ? 'Analyser la partie' : 'Coller et analyser';
};
$('#add').addEventListener('click', () => {
  $('#importError').textContent = '';
  labelImport();
  openSheet('#importSheet');
});
$('#pgn').addEventListener('input', () => {
  $('#importError').textContent = '';
  labelImport();
});
$('#importForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!$('#pgn').value.trim()) {
    $('#pgn').value = (await navigator.clipboard?.readText().catch(() => '')) ?? '';
    labelImport();
  }
  const pgn = $('#pgn').value.trim();
  let record;
  try {
    const { headers, moves } = parsePgn(pgn);
    record = fromPgn(pgn, headers, moves, S.user);
  } catch {
    $('#importError').textContent = pgn
      ? 'Ce texte n’est pas un PGN lisible. Il doit contenir la liste des coups, du type «\u00a01. e4 e5 2. Nf3\u00a0».'
      : 'Rien à coller pour l’instant. Copie d’abord le PGN de la partie, ou colle-le dans le cadre.';
    return;
  }
  $('#pgn').blur();
  $('#pgn').value = '';
  $('#importSheet').close();
  S.imports.set(record.key, record);
  await store.set('imports', record.key, record);
  gather();
  renderList();
  openGame(record.key);
});

/* ---------- Partie ---------- */

// Un retour demandé par un bouton de l'app glisse ; celui du système (balayage depuis le bord)
// est déjà animé par iOS, il ne faut pas rejouer la transition par-dessus.
let ours = false;
function leave() {
  if (!history.state?.game) return closeGame();
  ours = true;
  history.back();
}
$('#back').addEventListener('click', leave);
addEventListener('popstate', (e) => {
  const instant = !ours;
  ours = false;
  if (e.state?.game) openGame(e.state.game, { push: false, instant });
  else closeGame({ instant });
});

$('#flip').addEventListener('click', () => {
  S.flipped = !S.flipped;
  paintCurve();
  paint();
});
$('#openSheet').addEventListener('click', () => {
  paintSheet();
  openSheet('#sheet');
});
ui.faults.addEventListener('click', nextFault);
ui.verdict.addEventListener('click', (e) => {
  const button = e.target.closest('button');
  if (button?.dataset.ply) go(Number(button.dataset.ply));
  if (button?.dataset.act === 'retry') startAnalysis(S.game);
});

// Flèches : un appui avance d'un coup, un appui long fait défiler.
for (const [id, step] of [['#prev', -1], ['#next', 1]]) {
  const button = $(id);
  let timer = null;
  let held = false;
  const stop = () => {
    clearTimeout(timer);
    timer = null;
  };
  button.addEventListener('pointerdown', () => {
    held = false;
    const repeat = () => {
      held = true;
      go(S.ply + step);
      timer = button.disabled ? null : setTimeout(repeat, 130);
    };
    timer = setTimeout(repeat, 420);
  });
  for (const type of ['pointerup', 'pointerleave', 'pointercancel']) button.addEventListener(type, stop);
  button.addEventListener('contextmenu', (e) => e.preventDefault());
  button.addEventListener('click', () => {
    if (!held) go(S.ply + step);
    held = false;
  });
}

// Balayer l'échiquier : vers la gauche pour avancer, vers la droite pour reculer.
{
  let start = null;
  const el = $('#board');
  el.addEventListener('pointerdown', (e) => {
    // Le bord gauche appartient au geste de retour d'iOS.
    start = e.clientX < 24 ? null : { x: e.clientX, y: e.clientY };
  });
  el.addEventListener('pointermove', (e) => {
    if (!start || !(e.buttons & 1)) return;
    const dx = e.clientX - start.x;
    if (Math.abs(dx) < 28 || Math.abs(dx) < Math.abs(e.clientY - start.y) * 1.4) return;
    start = null;
    go(S.ply + (dx < 0 ? 1 : -1));
  });
  for (const type of ['pointerup', 'pointercancel']) el.addEventListener(type, () => (start = null));
}

addEventListener('keydown', (e) => {
  if (!S.game || $('dialog[open]') || e.metaKey || e.ctrlKey || e.altKey) return;
  const to = { ArrowLeft: S.ply - 1, ArrowRight: S.ply + 1, Home: 0, End: Infinity }[e.key];
  if (to === undefined) return;
  e.preventDefault();
  go(to);
});

/* ---------- Feuille de partie ---------- */

$('#moves').addEventListener('click', (e) => {
  const button = e.target.closest('button');
  if (!button) return;
  $('#sheet').close();
  go(Number(button.dataset.ply));
});
$('#depth').addEventListener('change', (e) => {
  S.depth = Number(e.target.value);
  prefs.set('depth', S.depth);
});
$('#rerun').addEventListener('click', () => {
  $('#sheet').close();
  go(0);
  startAnalysis(S.game, { fresh: true });
});
$('#drop').addEventListener('click', async () => {
  const { key } = S.game;
  S.game.dropped = true;
  if (job?.game.key === key) job.controller.abort();
  leave();
  S.imports.delete(key);
  S.reviews.delete(key);
  await Promise.all(['imports', 'reviews', 'analyses'].map((s) => store.remove(s, key)));
  gather();
  renderList();
});

/* ---------- Retour dans l'app ---------- */

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    remember();
    if (job && saveTimer) save(job.game);
    return;
  }
  if (job) keepAwake(true);
  // On revient de chess.com : la partie qu'on vient de finir doit être en haut de la liste.
  if (Date.now() - readAt > 20000) refresh();
});
addEventListener('online', () => refresh());

// Tirer la liste vers le bas (iOS laisse la page dépasser du haut) pour actualiser.
{
  let touching = false;
  addEventListener('touchstart', () => (touching = true), { passive: true });
  addEventListener('scroll', () => {
    if (S.game || scrollY > 0) return;
    ui.refresh.style.setProperty('--pull', Math.min(0, scrollY) * -3);
  }, { passive: true });
  const end = () => {
    if (touching && !S.game && scrollY < -70) refresh();
    touching = false;
  };
  addEventListener('touchend', end, { passive: true });
  addEventListener('touchcancel', () => (touching = false), { passive: true });
}

/* ================================================================== */
/* Installation                                                        */
/* ================================================================== */

const installed = navigator.standalone || matchMedia('(display-mode: standalone)').matches;

function offerInstall(html, onAccept) {
  if (installed || prefs.get('noInstall', false)) return;
  const el = $('#install');
  el.innerHTML = `${html}<button class="tool" type="button" aria-label="Masquer">${icons.close}</button>`;
  el.hidden = false;
  $('.tool', el).addEventListener('click', () => {
    el.hidden = true;
    prefs.set('noInstall', true);
  });
  $('.put', el)?.addEventListener('click', onAccept);
}

if (/iPhone|iPad|iPod/.test(navigator.userAgent)) {
  offerInstall(`${icons.share}<p>Pour l’avoir comme une app\u00a0: dans le menu de Safari, touche <b>Partager</b>, puis <b>Sur l’écran d’accueil</b>.</p>`);
}
addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  offerInstall('<button class="put" type="button">Installer l’app sur cet appareil</button>', async () => {
    await e.prompt();
    $('#install').hidden = true;
  });
});

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js').catch((error) => console.error(error));
}

/* ================================================================== */
/* Démarrage                                                           */
/* ================================================================== */

history.replaceState(null, '');
[S.reviews, S.imports] = await Promise.all([store.all('reviews'), store.all('imports')]);
await showCached();

const last = prefs.get('last', null);
if (last && Date.now() - last.at < 30 * 60e3) await openGame(last.key, { ply: last.ply, instant: true });

// Une fois la liste à jour, le moteur est mis de côté pour que l'app soit prête hors ligne.
refresh().finally(() => setTimeout(() => loadEngine().catch(() => {}), 800));
navigator.storage?.persist?.().catch(() => {});
