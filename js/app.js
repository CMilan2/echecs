// Écrans, gestes et enchaînements. La lecture des parties est dans game.js,
// le moteur dans engine.js, la mémoire dans store.js.
import { Chess } from '../vendor/chess.js';
import { parsePgn, readEval, rate, rivals, tally, lineToSan, moveNumber, describe, judgeMove, KINDS, KIND_ORDER, isFault, isFeat } from './game.js';
import { isBook } from './book.js';
import { fetchMonths, fetchMonth, monthOf, fromPgn, gameId, tidy, ChesscomError } from './chesscom.js';
import { loadEngine, analyse, think, rest } from './engine.js';
import * as store from './store.js';
import { prefs } from './store.js';
import { Board } from './board.js';
import { Scrubber, curveSvg } from './curve.js';
import { clocksOf, clockCurves, clockChart, pressure, accuracyChart, family, kindsCode, mean, median } from './trends.js';
import { explain, whyText, whyCode, groupAt, citesReply, GROUPS } from './why.js';
import { buildRepertoire, bookMoves, walkTo, results, ROOT } from './repertoire.js';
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
  explore: null, // variante essayée sur l'échiquier : { base, line, at }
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
  const played = [...S.loaded.values()].flatMap((m) => m.games);
  // Une partie collée avant que chess.com la publie : la version de chess.com prend le relais.
  const byId = new Map(played.filter((g) => g.uuid).map((g) => [g.uuid, g]));
  for (const [key, record] of S.imports) {
    const twin = record.uuid && (byId.get(record.uuid) ?? played.find((g) => g.url.endsWith(`/${record.uuid}`)));
    if (twin && S.game?.key !== key && job?.game.key !== key) {
      S.imports.delete(key);
      adopt(key, twin.key);
    }
  }
  S.games = [...played, ...S.imports.values()].sort((a, b) => b.at - a.at);
}

// L'analyse faite sur la partie collée sert telle quelle : ce sont les mêmes coups.
async function adopt(from, to) {
  const [review, analysis] = await Promise.all([store.get('reviews', from), store.get('analyses', from)]);
  if (review && !S.reviews.has(to)) {
    S.reviews.set(to, review);
    await Promise.all([store.set('reviews', to, review), analysis && store.set('analyses', to, analysis)]);
    updateRow(to);
  }
  S.reviews.delete(from);
  await Promise.all(['imports', 'reviews', 'analyses'].map((s) => store.remove(s, from)));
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
    <span class="meta">${paces[g.pace]?.icon ?? ''}<span>${g.imported && !g.timed ? 'PGN' : clock.format(g.at)}</span>${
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
  paintTrends();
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
  if (entry) tidy(entry);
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
    tidy(entry);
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
    autoAnalyse();
    notice([...S.loaded.values()].some((m) => m.games.length) ? '' : `Aucune partie trouvée pour ${user}.`);
    renderList();
  } catch (error) {
    if (user !== S.user) return;
    const code = error instanceof ChesscomError ? error.message : '';
    const have = S.loaded.size > 0;
    if (code === 'unknown') notice(`Le pseudo «\u00a0${user}\u00a0» n’existe pas sur chess.com. Touche-le pour le corriger.`, true);
    else if (code === 'offline') {
      notice(have ? 'Pas de connexion\u00a0: voici les parties déjà chargées.' : 'chess.com est injoignable. Vérifie ta connexion, puis actualise.', !have);
      autoAnalyse(); // les parties déjà chargées s'analysent sans réseau
    } else notice('chess.com ne répond pas correctement pour l’instant. Réessaie dans une minute.', true);
  }
}

/* ================================================================== */
/* Analyse                                                             */
/* ================================================================== */

let job = null; // { game, controller, batch }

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

// La partie avec ce qui a déjà été analysé, sur ce téléphone.
async function loadGame(record) {
  const game = buildGame(record);
  const saved = await store.get('analyses', record.key);
  if (saved?.raws.length === game.fens.length) {
    game.raws = saved.raws;
    game.seconds = saved.seconds ?? game.seconds; // absents des analyses d'avant la version 3
    game.depth = saved.depth;
    settle(game);
  }
  return game;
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

// Raison d'une erreur, ou null si le matériel ne l'explique pas. Gardée avec le verdict, qui change
// quand l'évaluation change.
function reasonOf(game, i) {
  const verdict = game.verdicts[i];
  if (!isFault(verdict)) return null;
  if (verdict.why === undefined) {
    try {
      verdict.why = explain({ fen: game.fens[i], uci: game.moves[i].uci, prev: game.moves[i - 1], before: game.evals[i], after: game.evals[i + 1] });
    } catch (error) {
      console.error(error);
      verdict.why = null;
    }
  }
  return verdict.why;
}
const whysCode = (game) => game.verdicts.map((v, i) => (isFault(v) ? whyCode(reasonOf(game, i)) : '-')).join('');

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
  const before = S.reviews.get(game.key);
  const review = {
    depth: game.depth,
    done: rated(game),
    acc: { w: counts.w.acc, b: counts.b.acc },
    brilliant: { w: counts.w.n.brilliant || 0, b: counts.b.n.brilliant || 0 },
    curve: curveOf(game),
    kinds: kindsCode(game.verdicts), // pour les tendances : la note de chaque coup
    whys: rated(game) ? whysCode(game) : null, // et la raison de chaque erreur
  };
  S.reviews.set(game.key, review);
  if (review.done && !before?.done) trendsChanged();
  updateRow(game.key);
  store.set('reviews', game.key, review);
  store.set('analyses', game.key, { depth: game.depth, raws: game.raws, seconds: game.seconds });
}

async function startAnalysis(game, { fresh = false, quiet = false } = {}) {
  job?.controller.abort();
  const controller = new AbortController();
  job = { game, controller, quiet };
  if (fresh) {
    game.raws.fill(null);
    game.seconds.fill(null);
    game.depth = S.depth;
    settle(game);
  }
  game.status = 'running';
  keepAwake(!quiet); // une analyse que personne n'a demandée ne garde pas l'écran allumé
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
  // La partie qu'on ouvre passe avant l'analyse des tendances, qui reprendra au retour.
  if (job?.batch && job.game.key !== key) job.controller.abort();
  let game = job?.game.key === key ? job.game : null;
  if (!game) {
    try {
      game = await loadGame(record);
    } catch {
      notice('Cette partie n’est pas lisible.', true);
      return;
    }
  }
  S.game = game;
  S.ply = Math.min(ply, game.moves.length);
  S.flipped = game.me === 'b';
  S.explore = null;
  notes.clear();
  unpick();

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
  else if (job.quiet) {
    job.quiet = false; // on la regarde, maintenant
    keepAwake(true);
  }
}

function closeGame({ instant = false } = {}) {
  if (!S.game) return;
  document.querySelectorAll('dialog[open]').forEach((d) => d.close());
  S.game = null;
  S.explore = null;
  notes.clear();
  unpick();
  rest();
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

// Aller à un coup de la partie. Une variante en cours est quittée.
function go(ply) {
  const game = S.game;
  if (!game) return;
  const to = Math.max(0, Math.min(game.moves.length, ply));
  const away = S.explore;
  if (away) {
    S.explore = null;
    S.ply = away.base;
  } else if (to === S.ply) return;
  const slide = Math.abs(to - S.ply) + (away ? away.at : 0) === 1;
  S.ply = to;
  unpick();
  ui.verdict.scrollTop = 0;
  paint(slide);
}

// Un coup en avant ou en arrière : dans la variante quand on en essaie une, sinon dans la partie.
function walk(delta) {
  const ex = S.explore;
  if (!ex) return go(S.ply + delta);
  const to = ex.at + delta;
  if (to < 0) return leaveExplore();
  if (to > ex.line.length) return;
  ex.at = to;
  unpick();
  ui.verdict.scrollTop = 0;
  paint(true);
  ensure();
}

function leaveExplore() {
  const ex = S.explore;
  if (!ex) return;
  S.explore = null;
  S.ply = ex.base;
  unpick();
  ui.verdict.scrollTop = 0;
  paint(ex.at === 1);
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
  if (S.explore) return paintExplore(slide);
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

  paintBar(now?.wp ?? 50);
  const counts = tally(game);
  paintPlayers(game, counts);

  const html = move ? moveHtml(game, i, verdict) : startHtml(game, counts);
  if (html !== verdictHtml) {
    ui.verdict.innerHTML = verdictHtml = html;
    // L'astuce passe après le bilan : sur un petit écran, elle ne doit pas le faire défiler.
    const tip = $('.tip', ui.verdict);
    if (tip && ui.verdict.scrollHeight > ui.verdict.clientHeight) tip.hidden = true;
  }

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

function paintBar(wp) {
  const near = S.flipped ? 'b' : 'w';
  ui.bar.className = `bar near-${near}`;
  ui.bar.firstElementChild.style.transform = `scaleY(${(near === 'w' ? wp : 100 - wp) / 100})`;
}

function paintPlayers(game, counts) {
  const near = S.flipped ? 'b' : 'w';
  const player = (c) => {
    const p = c === 'w' ? game.white : game.black;
    const acc = rated(game) ? counts[c].acc : null;
    return `<i class="side ${c}"></i><b>${esc(p.name)}</b><small>${esc(p.rating)}</small>${
      acc == null ? '' : `<output aria-label="Précision">${score(acc)}</output>`
    }`;
  };
  $('#top').innerHTML = player(near === 'w' ? 'b' : 'w');
  $('#bottom').innerHTML = player(near);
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
    }</div>${prefs.get('explored', false) ? '' : '<p class="soft tip">Touche une pièce pour essayer un autre coup.</p>'}`;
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
    const reason = reasonOf(game, i);
    if (reason && !(reason.motif === 'missedMate' && verdict.mate)) {
      html += `<p class="why">${whyText(reason, { color: move.color, me: game.mine ? game.me : null, san })}</p>`;
    }
    html += '<p class="soft">';
    if (kind === 'miss') {
      const slip = !game.mine
        ? `Les ${move.color === 'w' ? 'Noirs' : 'Blancs'} venaient de se tromper`
        : own ? 'Ton adversaire venait de se tromper' : 'Tu venais de te tromper';
      html += verdict.mate ? `Il y avait mat en ${verdict.mate}. ` : `${slip} avec ${san(game.moves[i - 1].san)}. `;
    }
    html += `${whose} passent de ${pct(verdict.from)} à ${pct(verdict.to)}.`;
    if ((kind === 'mistake' || kind === 'blunder') && after.pv?.length && !citesReply(reason)) {
      const reply = lineToSan(game.fens[i + 1], after.pv, 1)[0];
      if (reply) html += ` ${!game.mine ? 'La meilleure réponse est' : own ? 'La meilleure réponse adverse est' : 'Ta meilleure réponse est'} ${san(reply.san)}.`;
    }
    html += '</p>';
  }
  return html;
}

/* ================================================================== */
/* Essayer d'autres coups                                              */
/* ================================================================== */

// S.explore : { base, line: [{ uci, san, color, from, to, fen, position }], at, failed }
// La variante part de la position `base` de la partie ; `at` est la position affichée (0 = celle de la partie).
const notes = new Map(); // fen -> { eval, depth, final } : ce que Stockfish a dit des positions essayées
let picked = null; // pièce touchée : { square, moves }

const fenAt = (k) => (k ? S.explore.line[k - 1].fen : S.game.fens[S.explore.base]);
const positionAt = (k) => (k ? S.explore.line[k - 1].position : S.game.positions[S.explore.base]);
const shownFen = () => (S.explore ? fenAt(S.explore.at) : S.game.fens[S.ply]);
const paintSoon = () => S.game && paintAnalysis(S.game);

// Évaluation d'une position de la variante. Celle de départ a souvent déjà la sienne, venue de l'analyse.
function noteOf(k) {
  if (k === 0 && S.game.evals[S.explore.base]) return { eval: S.game.evals[S.explore.base], final: true };
  const position = positionAt(k);
  if (position.over) return { eval: readEval(position, null), final: true };
  return notes.get(fenAt(k)) ?? null;
}

function unpick() {
  picked = null;
  board.select(null);
}

function touch(square) {
  const target = picked?.moves.find((m) => m.to === square);
  if (target) return tryMove(target);
  const chess = new Chess(shownFen());
  const piece = chess.get(square);
  if (!piece || piece.color !== chess.turn() || picked?.square === square) return unpick();
  picked = { square, moves: chess.moves({ square, verbose: true }) };
  const targets = new Map(picked.moves.map((m) => [m.to, { to: m.to, capture: !!m.captured }]));
  board.select(square, [...targets.values()]);
}

async function tryMove(target) {
  const fen = shownFen();
  unpick();
  const promotion = target.promotion ? await board.choose(target.to, target.color) : undefined;
  if ((target.promotion && !promotion) || !S.game || shownFen() !== fen) return;
  const move = new Chess(fen).move({ from: target.from, to: target.to, promotion });
  const game = S.game;
  // Le coup de la partie : on avance simplement dans la partie, ou dans la variante.
  if (!S.explore && game.moves[S.ply]?.uci === move.lan) return go(S.ply + 1);
  if (S.explore?.line[S.explore.at]?.uci === move.lan) return walk(1);

  S.explore ??= { base: S.ply, line: [], at: 0 };
  const ex = S.explore;
  ex.line.length = ex.at; // un nouveau coup remplace la suite essayée avant
  ex.line.push({ uci: move.lan, san: move.san, color: move.color, from: move.from, to: move.to, fen: move.after, position: describe(move.after), taken: move.captured ?? null });
  ex.at += 1;
  ex.failed = false;
  if (!prefs.get('explored', false)) prefs.set('explored', true);
  ui.verdict.scrollTop = 0;
  paint(true);
  ensure();
}

// Fait évaluer ce qui manque autour de la position affichée : elle d'abord, puis celle d'avant.
let thinking = null;
async function ensure() {
  const ex = S.explore;
  if (!ex) return;
  const k = [ex.at, ex.at - 1].find((j) => j >= 0 && !noteOf(j)?.final);
  if (k == null) return;
  const fen = fenAt(k);
  if (thinking === fen) return;
  thinking = fen;
  const position = positionAt(k);
  let raw = null;
  try {
    raw = await think(fen, Math.min(S.game.depth, 18), (info) => {
      // Note provisoire, affichée pendant que Stockfish approfondit.
      notes.set(fen, { eval: readEval(position, { ...info, best: info.pv?.[0] }), depth: info.depth, final: false });
      if (S.explore && shownFen() === fen) paintSoon();
    });
  } catch (error) {
    console.error(error);
    if (S.explore === ex) ex.failed = true;
  }
  if (thinking === fen) thinking = null;
  if (raw) notes.set(fen, { eval: readEval(position, raw), depth: raw.depth, final: true });
  paintSoon();
  if (raw) ensure();
}

function judgeTry(k) {
  const ex = S.explore;
  const book = ex.base <= S.game.theory && ex.line.slice(0, k).every((m) => isBook(m.fen));
  return judgeMove(noteOf(k - 1).eval, noteOf(k).eval, ex.line[k - 1], { legal: positionAt(k - 1).legal, book });
}

function paintExplore(slide) {
  const game = S.game;
  const ex = S.explore;
  const k = ex.at;
  const move = ex.line[k - 1] ?? null;
  const now = noteOf(k);
  const before = move ? noteOf(k - 1) : null;
  const verdict = move && before?.final && now?.final ? judgeTry(k) : null;

  board.show({
    fen: fenAt(k),
    flipped: S.flipped,
    move,
    kind: verdict?.kind,
    better: verdict && !NO_ADVICE.has(verdict.kind) ? before.eval.best : null,
    slide,
  });
  paintBar(now?.eval.wp ?? before?.eval.wp ?? 50);
  paintPlayers(game, tally(game));

  const html = exploreHtml(k, move, verdict, now, before);
  if (html !== verdictHtml) ui.verdict.innerHTML = verdictHtml = html;

  scrubber.move(ex.base, 'Variante essayée');
  $('#prev').disabled = false;
  $('#next').disabled = k === ex.line.length;
  ui.faults.disabled = false;
  ui.faults.textContent = 'Revenir à la partie';
}

const SAYS_IF = {
  best: 'serait le meilleur coup',
  excellent: 'serait un très bon coup',
  good: 'serait bon',
  book: 'serait un coup théorique',
  inaccuracy: 'serait une imprécision',
  mistake: 'serait une erreur',
  blunder: 'serait une gaffe',
  forced: 'est le seul coup possible',
};

function exploreHtml(k, move, verdict, now, before) {
  const game = S.game;
  const ex = S.explore;
  const value = `<output aria-label="Évaluation">${now?.eval.text ?? ''}</output>`;
  if (!move) {
    const from = ex.base ? `après ${moveNumber(game, ex.base - 1)} ${san(game.moves[ex.base - 1].san)}` : 'de départ';
    return `<div class="v-head"><h2>Ta variante</h2>${value}</div>
      <p class="soft">Elle part de la position ${from}. Avance pour la rejouer, ou touche une pièce pour essayer autre chose.</p>`;
  }

  const number = `${positionAt(k - 1).number}${move.color === 'w' ? '.' : '…'}`;
  const name = `${number} ${san(move.san)}`;
  if (!verdict) {
    return `<div class="v-head"><h2>${name}</h2>${value}</div>
      <p class="soft">${
        ex.failed ? 'Stockfish n’a pas pu évaluer ce coup. Reviens à la partie, puis réessaie.' : `Stockfish réfléchit${now?.depth ? `, profondeur ${now.depth}` : ''}…`
      }</p>`;
  }

  let html = `<div class="v-head">${mark(verdict.kind)}<h2>${name} ${SAYS_IF[verdict.kind]}</h2>${value}</div>`;
  const over = positionAt(k).over;
  if (over) html += `<p>${over === 'mate' ? 'Échec et mat.' : 'La partie serait nulle.'}</p>`;
  if (!NO_ADVICE.has(verdict.kind)) {
    const best = before.eval;
    const line = lineToSan(fenAt(k - 1), best.pv?.length ? best.pv : [best.best], 6);
    if (line.length) {
      html += `<p>Le meilleur coup était <span class="better">${san(line[0].san)}</span>${
        line.length > 1 ? ` <span class="line">puis ${line.slice(1).map((m) => san(m.san)).join(' ')}</span>` : ''
      }</p>`;
    }
  }
  if (['inaccuracy', 'mistake', 'blunder'].includes(verdict.kind)) {
    const whose = !game.mine ? `Les chances des ${move.color === 'w' ? 'Blancs' : 'Noirs'}` : move.color === game.me ? 'Tes chances de gain' : 'Ses chances de gain';
    // Les deux évaluations sont définitives ici : la raison ne changera plus.
    move.why ??= [explain({ fen: fenAt(k - 1), uci: move.uci, prev: ex.line[k - 2] ?? game.moves[ex.base - 1], before: before.eval, after: now.eval })];
    if (move.why[0]) html += `<p class="why">${whyText(move.why[0], { color: move.color, me: game.mine ? game.me : null, san })}</p>`;
    html += `<p class="soft">${whose} passeraient de ${pct(verdict.from)} à ${pct(verdict.to)}.</p>`;
  }
  const real = game.moves[ex.base];
  if (k === 1 && real) {
    const kind = game.verdicts[ex.base]?.kind;
    html += `<p class="soft">Dans la partie\u00a0: ${moveNumber(game, ex.base)} ${san(real.san)}${kind ? `, ${KINDS[kind].label.toLowerCase()}` : ''}.</p>`;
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
/* Tendances                                                           */
/* ================================================================== */

const DAY = 864e5;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const num = new Intl.NumberFormat('fr-CH', { maximumFractionDigits: 1 });
const shortDay = new Intl.DateTimeFormat('fr-CH', { day: 'numeric', month: 'short' });
const monthWord = new Intl.DateTimeFormat('fr-CH', { month: 'long' });

// Parties qui comptent : les siennes, datées (une partie collée sans heure fausserait les semaines).
const counted = (g) => g.mine && g.result && (!g.imported || g.timed);
const trendGames = () => S.games.filter((g) => counted(g) && (S.filter === 'all' || g.pace === S.filter));
const accuracyOf = (g) => {
  const review = S.reviews.get(g.key);
  return review?.done ? review.acc[g.me] ?? null : null;
};
const analysed = (g) => !!S.reviews.get(g.key)?.done;

// « du 2 novembre au 19 décembre », « du 1er au 19 décembre »
function fromTo(a, b) {
  const [A, B] = [new Date(a), new Date(b)];
  const day = (d) => (d.getDate() === 1 ? '1er' : String(d.getDate()));
  const yearA = A.getFullYear() !== B.getFullYear() ? ` ${A.getFullYear()}` : '';
  const yearB = yearA || B.getFullYear() !== new Date().getFullYear() ? ` ${B.getFullYear()}` : '';
  if (A.toDateString() === B.toDateString()) return `le ${day(B)} ${monthWord.format(B)}${yearB}`;
  if (!yearA && A.getMonth() === B.getMonth()) return `du ${day(A)} au ${day(B)} ${monthWord.format(B)}${yearB}`;
  return `du ${day(A)} ${monthWord.format(A)}${yearA} au ${day(B)} ${monthWord.format(B)}${yearB}`;
}

const seconds = (v) => `${num.format(v < 10 ? Math.round(v * 10) / 10 : Math.round(v))}\u00a0s`;
const span = (s) => (s < 60 ? `${Math.round(s)}\u00a0s` : `${num.format(Math.round(s / 6) / 10)}\u00a0min`);
function duration(ms) {
  const min = Math.round(ms / 60e3);
  if (min < 1) return 'moins d’une minute';
  if (min < 60) return `${min}\u00a0min`;
  return `${Math.floor(min / 60)}\u00a0h\u00a0${String(min % 60).padStart(2, '0')}`;
}

// Ne réécrit une zone que si son contenu change : le doigt ou VoiceOver y restent.
const painted = new WeakMap();
function setHtml(el, html) {
  if (painted.get(el) === html) return;
  painted.set(el, html);
  el.innerHTML = html;
}

function chartWidth() {
  const body = $('#trendsBody');
  const style = getComputedStyle(body);
  return Math.max(260, Math.round(body.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)));
}

let trendsTimer = null;
function trendsChanged() {
  clearTimeout(trendsTimer);
  trendsTimer = setTimeout(paintTrends, 250);
}

function paintTrends() {
  if (!$('#trendsSheet').open) return;
  const all = S.games.filter(counted);
  const played = Object.keys(paces).filter((p) => all.some((g) => g.pace === p));
  if (S.filter !== 'all' && !played.includes(S.filter)) S.filter = 'all';
  setHtml(
    $('#tFilters'),
    played.length < 2
      ? ''
      : [['all', 'Toutes'], ...played.map((p) => [p, paces[p].label])]
          .map(([id, label]) => `<button type="button" data-pace="${id}" aria-pressed="${S.filter === id}">${label}</button>`)
          .join('')
  );

  const games = trendGames();
  const none = !games.length;
  for (const id of ['#tAccSec', '#tWhySec', '#tOpSec', '#tClockSec']) $(id).hidden = none;
  if (none) {
    setHtml($('#tSpan'), S.filter === 'all' ? 'Aucune partie chargée pour l’instant.' : 'Aucune partie à cette cadence.');
  } else {
    const first = Math.min(...games.map((g) => g.at));
    const last = Math.max(...games.map((g) => g.at));
    setHtml($('#tSpan'), `${plural(games.length, 'partie', 'parties')}, ${fromTo(first, last)}.`);
    paintAccuracy(games, first);
    paintWhys(games);
    paintOpenings(games);
    paintClock(games);
    fillKinds(games);
  }
  paintBatch();

  const next = nextMonth();
  $('#tMore').hidden = !next;
  if (next) {
    const { year, month } = monthOf(next);
    $('#tMore').textContent = `Ajouter ${monthName.format(new Date(year, month - 1, 1))}`;
  }
}

/* ---------- Précision ---------- */

function paintAccuracy(games, first) {
  const points = games.flatMap((g) => {
    const acc = accuracyOf(g);
    return acc == null ? [] : [{ at: g.at, acc, result: g.result }];
  });
  if (!points.length) {
    setHtml($('#tAcc'), '<p class="t-note">Aucune de ces parties n’est encore analysée. Lance l’analyse pour suivre ta précision semaine après semaine.</p>');
    return;
  }
  const now = Date.now();
  const recent = points.filter((p) => p.at > now - 7 * DAY).map((p) => p.acc);
  const earlier = points.filter((p) => p.at <= now - 7 * DAY).map((p) => p.acc);
  let head;
  if (recent.length) {
    const change = earlier.length >= 3 ? mean(recent) - mean(earlier) : null;
    head = `<p class="t-big">${score(mean(recent))}</p><p>sur les 7 derniers jours, ${plural(recent.length, 'partie', 'parties')}${
      change == null
        ? ''
        : `<br><span class="${change >= 0 ? 'up' : 'down'}">${change >= 0 ? '+' : '−'}${Math.abs(change).toFixed(1)}</span> par rapport à avant (${score(mean(earlier))})`
    }</p>`;
  } else {
    head = `<p class="t-big">${score(mean(earlier))}</p><p>en moyenne, sur ${plural(earlier.length, 'partie analysée', 'parties analysées')}</p>`;
  }
  const chart = accuracyChart(points, first, now, chartWidth());
  setHtml(
    $('#tAcc'),
    `<div class="t-head">${head}</div>${chart.svg}
    <p class="t-key"><span><i class="win"></i>Victoire</span><span><i class="draw"></i>Nulle</span><span><i class="loss"></i>Défaite</span><span><i class="avg"></i>Moyenne ${
      chart.weekly ? 'de la semaine' : 'du mois'
    }</span></p>`
  );
}

/* ---------- Pourquoi tu te trompes ---------- */

const openedWhy = new Set();
const SERIOUS = new Set(['mistake', 'miss', 'blunder'].map((k) => String.fromCharCode(97 + KIND_ORDER.indexOf(k))));

function paintWhys(games) {
  const known = games.filter((g) => analysed(g) && S.reviews.get(g.key).whys);
  const found = new Map(GROUPS.map((g) => [g.id, []]));
  let total = 0;
  for (const g of known) {
    const { whys, kinds } = S.reviews.get(g.key);
    for (let i = g.me === 'w' ? 0 : 1; i < whys.length; i += 2) {
      if (!SERIOUS.has(kinds[i])) continue;
      const id = groupAt(whys, i);
      if (!id) continue;
      total++;
      found.get(id).push({ g, ply: i + 1 });
    }
  }
  $('#tWhySec').hidden = !total;
  if (!total) return;
  // Les erreurs sans explication ferment la liste, même nombreuses : on ne peut rien en apprendre ici.
  const rows = GROUPS.filter((x) => found.get(x.id).length).sort(
    (a, b) => (a.id === 'other') - (b.id === 'other') || found.get(b.id).length - found.get(a.id).length
  );
  const most = Math.max(...rows.map((x) => found.get(x.id).length));
  const html = rows
    .map((x) => {
      const list = found.get(x.id); // de la partie la plus récente à la plus ancienne
      const recent = list
        .slice(0, 6)
        .map(({ g, ply }) => {
          const foe = g.me === 'w' ? g.black : g.white;
          return `<li><button type="button" data-key="${esc(g.key)}" data-ply="${ply}"><span>Contre ${esc(foe.name)}, coup ${(ply + 1) >> 1}</span><small>${shortDay.format(g.at)}</small></button></li>`;
        })
        .join('');
      return `<details data-why="${x.id}"${openedWhy.has(x.id) ? ' open' : ''}><summary><span class="w-name">${x.label}</span><b>${list.length}</b><i style="width:${
        (list.length / most) * 100
      }%"></i></summary><ul>${recent}</ul></details>`;
    })
    .join('');
  setHtml(
    $('#tWhys'),
    `<p class="t-note">${plural(total, 'erreur, manqué ou gaffe', 'erreurs, manqués et gaffes')} sur ${plural(known.length, 'partie analysée', 'parties analysées')}. Touche une ligne pour revoir les derniers exemples.</p><div class="t-whys">${html}</div>`
  );
}

/* ---------- Ouvertures ---------- */

const openedMore = new Set(); // listes dépliées, gardées d'un dessin à l'autre

function paintOpenings(games) {
  const rows = (list) =>
    list
      .map(
        (o) => `<li><p class="t-op"><b>${esc(o.name)}</b><small>${plural(o.n, 'partie', 'parties')}${
          o.acc.length ? `, précision ${score(mean(o.acc))}` : ''
        }</small></p><p class="t-wdl" role="img" aria-label="${plural(o.win, 'victoire', 'victoires')}, ${plural(o.draw, 'nulle', 'nulles')}, ${plural(o.loss, 'défaite', 'défaites')}">${[
          ['win', 'w'],
          ['draw', 'd'],
          ['loss', 'l'],
        ]
          .filter(([k]) => o[k])
          .map(([k, c]) => `<span class="${c}" style="flex-grow:${o[k]}">${o[k]}</span>`)
          .join('')}</p></li>`
      )
      .join('');
  let html = '<p class="t-key"><span><i class="win"></i>Victoires</span><span><i class="draw"></i>Nulles</span><span><i class="loss"></i>Défaites</span></p>';
  for (const [side, title] of [['w', 'Avec les Blancs'], ['b', 'Avec les Noirs']]) {
    const mine = games.filter((g) => g.me === side);
    if (!mine.length) continue;
    const byName = new Map();
    for (const g of mine) {
      const name = family(g.opening);
      const o = byName.get(name) ?? { name, n: 0, win: 0, draw: 0, loss: 0, acc: [] };
      o.n++;
      o[g.result]++;
      const acc = accuracyOf(g);
      if (acc != null) o.acc.push(acc);
      byName.set(name, o);
    }
    const list = [...byName.values()].sort((a, b) => b.n - a.n || (b.win - b.loss) / b.n - (a.win - a.loss) / a.n);
    const more = list.length - 5;
    html += `<h4>${title}<small>${plural(mine.length, 'partie', 'parties')}</small></h4><ul class="t-ops">${rows(list.slice(0, 5))}</ul>`;
    if (more > 0) {
      html += `<details class="t-more" data-side="${side}"${openedMore.has(side) ? ' open' : ''}><summary>${
        more > 1 ? `Les ${more} autres ouvertures` : 'Une autre ouverture'
      }</summary><ul class="t-ops">${rows(list.slice(5))}</ul></details>`;
    }
  }
  setHtml($('#tOps'), html);
}

/* ---------- Pendule ---------- */

function paintClock(games) {
  const curves = clockCurves(games);
  $('#tClockSec').hidden = !curves.games;
  if (!curves.games) return;

  let html = '';
  if (curves.upTo >= 5) {
    const at = [20, 15, 10, 5].find((n) => n <= curves.upTo);
    html += `${clockChart(curves, chartWidth())}
      <p class="t-key"><span><i class="me"></i>Toi</span><span><i class="them"></i>Tes adversaires</span></p>
      <p>Au ${at}<sup>e</sup> coup, il te reste en moyenne ${pct(curves.me[at] * 100)} de ton temps, contre ${pct(curves.them[at] * 100)} pour tes adversaires.</p>`;
  }

  const timedGames = games.filter((g) => g.pace !== 'daily');
  const lost = timedGames.filter((g) => g.result === 'loss');
  const won = timedGames.filter((g) => g.result === 'win');
  const onTime = (list) => list.filter((g) => g.how.endsWith('au temps')).length;
  if (lost.length || won.length) {
    html += `<p>Au temps\u00a0: ${[
      lost.length && `${plural(onTime(lost), 'défaite', 'défaites')} sur ${lost.length}`,
      won.length && `${plural(onTime(won), 'victoire', 'victoires')} sur ${won.length}`,
    ]
      .filter(Boolean)
      .join(' et ')}.</p>`;
  }

  const p = pressure(games, (g) => (analysed(g) ? S.reviews.get(g.key).kinds ?? null : null));
  if (p.low.moves >= 8 && p.rest.moves >= 30) {
    const low = (p.low.bad / p.low.moves) * 100;
    const rest = (p.rest.bad / p.rest.moves) * 100;
    const ratio = rest ? low / rest : null;
    const bases = [...new Set(timedGames.map((g) => clocksOf(g)?.base).filter(Boolean))].sort((a, b) => a - b).slice(0, 2);
    html += `<div class="t-pair">
        <p><b>${pct(low)}</b><span>d’erreurs et de gaffes quand ta pendule est presque vide</span></p>
        <p><b>${pct(rest)}</b><span>le reste du temps</span></p>
      </div>
      ${ratio >= 1.4 ? `<p>Avec la pendule presque vide, tu te trompes ${num.format(Math.round(ratio * 10) / 10)} fois plus souvent.</p>` : ''}
      ${ratio != null && ratio < 0.8 ? '<p>Tu ne te trompes pas plus quand le temps presse : tes erreurs viennent d’ailleurs.</p>' : ''}
      <p class="fine">Presque vide\u00a0: moins de 10\u00a0% du temps de départ (${bases.map((b) => `${span(Math.max(b * 0.1, 5))} en ${span(b)}`).join(', ')}). Sur ${num.format(p.low.moves + p.rest.moves)} de tes coups analysés, dont ${num.format(p.low.moves)} dans ce cas.</p>`;
  } else if (games.some(analysed)) {
    html += '<p class="fine">Pas encore assez de coups analysés joués avec la pendule presque vide pour comparer tes erreurs. Analyse plus de parties pour le voir.</p>';
  }
  if (p.spent.bad.length >= 5 && p.spent.other.length >= 20) {
    html += `<p>Avant une erreur ou une gaffe, tu réfléchis ${seconds(median(p.spent.bad))} (en médiane), contre ${seconds(median(p.spent.other))} pour tes autres coups.</p>`;
  }
  setHtml($('#tClock'), html);
}

// Les analyses faites avant la version 5 n'ont pas gardé la note et la raison de chaque coup : on les retrouve une fois.
const noKinds = new Set();
let filling = false;
async function fillKinds(games) {
  if (filling) return;
  const todo = games.filter((g) => analysed(g) && !(S.reviews.get(g.key).kinds && S.reviews.get(g.key).whys) && !noKinds.has(g.key));
  if (!todo.length) return;
  filling = true;
  try {
    for (const g of todo) {
      const review = S.reviews.get(g.key);
      try {
        const game = await loadGame(g);
        if (!rated(game)) throw new Error('analyse incomplète');
        review.kinds = kindsCode(game.verdicts);
        review.whys = whysCode(game);
        await store.set('reviews', g.key, review);
      } catch {
        noKinds.add(g.key);
      }
      await sleep(0);
    }
  } finally {
    filling = false;
  }
  trendsChanged();
}

/* ---------- Analyser toutes les parties ---------- */

// Les parties passent l'une après l'autre. Une partie ouverte passe avant : la file attend qu'on revienne
// à la liste, et l'analyse interrompue reprend où elle s'était arrêtée.
const batch = { keys: [], total: 0, done: 0, analysed: 0, spent: 0, running: false, stop: false, failed: false, auto: false };

function startBatch(keys, auto = false) {
  if (!keys.length) return;
  if (batch.running) {
    // Déjà en route : les parties demandées rejoignent la file, les récentes devant.
    const more = keys.filter((k) => !batch.keys.includes(k));
    batch.keys = auto ? [...more, ...batch.keys] : [...batch.keys, ...more];
    batch.total += more.length;
    batch.auto &&= auto;
    return paintBatch();
  }
  Object.assign(batch, { keys, total: keys.length, done: 0, analysed: 0, spent: 0, running: true, stop: false, failed: false, auto });
  paintBatch();
  runBatch()
    .catch((error) => console.error(error))
    .finally(() => {
      batch.running = false;
      paintBatch();
      trendsChanged();
    });
}

function stopBatch() {
  batch.stop = true;
  if (job?.batch) job.controller.abort();
}

// Les parties des sept derniers jours s'analysent toutes seules, une fois que Stockfish a déjà servi
// (sinon, ouvrir l'app suffirait à lancer 7 Mo de téléchargement).
const unreadable = new Set();
let autoPaused = false; // arrêtée à la main : elle attend le prochain lancement
function autoAnalyse() {
  if (!prefs.get('auto', true) || autoPaused || batch.stop && batch.running || batch.failed || !S.reviews.size) return;
  startBatch(
    S.games
      .filter((g) => g.mine && !g.imported && !analysed(g) && !unreadable.has(g.key) && g.at > Date.now() - 7 * DAY)
      .map((g) => g.key)
      .filter((k) => !(batch.running && batch.keys.includes(k))),
    true
  );
}

async function runBatch() {
  let failures = 0;
  const settleKey = (key) => {
    batch.keys = batch.keys.filter((k) => k !== key);
    batch.done++;
  };
  while (batch.keys.length && !batch.stop) {
    if (S.game || job || document.visibilityState !== 'visible') {
      await sleep(1000);
      continue;
    }
    const key = batch.keys[0];
    const record = S.games.find((g) => g.key === key);
    let game = null;
    if (record && !analysed(record)) {
      try {
        game = await loadGame(record);
      } catch {
        unreadable.add(key);
      }
    }
    if (!game) {
      settleKey(key);
      paintBatch();
      continue;
    }
    if (batch.stop || S.game || job) continue;
    const started = Date.now();
    const running = startAnalysis(game, { quiet: batch.auto });
    job.batch = true;
    await running;
    if (game.status === 'idle') continue; // interrompue : elle reprendra où elle en est
    settleKey(key);
    if (game.status === 'done') {
      batch.analysed++;
      batch.spent += Date.now() - started;
      failures = 0;
    } else if (++failures >= 2) {
      batch.failed = true;
      break;
    }
    paintBatch();
  }
}

function paintBatch() {
  const note = $('#batchNote');
  note.hidden = !batch.running;
  if (batch.running) note.textContent = `Analyse de tes ${batch.auto ? 'nouvelles ' : ''}parties\u00a0: ${batch.done} sur ${batch.total}`;
  if (!$('#trendsSheet').open) return;

  const games = trendGames();
  const missing = games.filter((g) => !analysed(g)).length;
  const go = $('#tBatchGo');
  let text;
  const queued = batch.running ? games.filter((g) => !analysed(g) && !batch.keys.includes(g.key) && !unreadable.has(g.key)).length : 0;
  if (batch.running) {
    const left = batch.analysed ? `, encore environ ${duration((batch.spent / batch.analysed) * batch.keys.length)}` : '';
    text = batch.stop ? 'Arrêt de l’analyse…' : `Analyse en cours\u00a0: ${batch.done} sur ${batch.total}${left}. Garde l’app ouverte\u00a0; tu peux fermer cette fiche.`;
    go.textContent = batch.auto && queued ? (queued > 1 ? `Analyser aussi les ${queued} autres` : 'Analyser aussi la partie restante') : 'Arrêter';
    go.dataset.act = batch.auto && queued ? 'more' : 'stop';
    go.hidden = batch.stop;
  } else {
    const done = games.length - missing;
    text = batch.failed
      ? 'Stockfish s’est arrêté. Réessaie dans un moment.'
      : !games.length ? ''
      : !missing ? (games.length === 1 ? 'La partie est analysée.' : `Les ${games.length} parties sont analysées.`)
      : done ? `${done} sur ${plural(games.length, 'partie analysée', 'parties analysées')}.`
      : ''; // le bloc Précision le dit déjà
    go.textContent = missing === 1 ? 'Analyser la partie restante' : done ? `Analyser les ${missing} autres` : `Analyser les ${missing} parties`;
    go.dataset.act = 'more';
    go.hidden = !missing;
  }
  setHtml($('#tBatchText'), text);
}

// Ouvre une partie depuis une fiche, directement au coup concerné.
function openFrom(button) {
  document.querySelectorAll('dialog[open]').forEach((d) => d.close());
  openGame(button.dataset.key, { ply: Number(button.dataset.ply) });
}

async function openTrends() {
  openSheet('#trendsSheet');
  paintTrends();
  // Pas encore quatre semaines de parties : le mois d'avant est ajouté pour voir une tendance.
  const months = [...S.loaded.keys()].map((m) => monthOf(m)).map(({ year, month }) => new Date(year, month - 1, 1).getTime());
  if (navigator.onLine && nextMonth() && months.length && Math.min(...months) > Date.now() - 28 * DAY) {
    await loadOlder().catch(() => {});
  }
}

async function loadOlder() {
  ui.older.disabled = $('#tMore').disabled = true;
  try {
    await loadMonth(S.user, nextMonth());
    notice('');
  } catch {
    notice('Ce mois n’a pas pu être chargé. Vérifie ta connexion.', true);
    throw new Error('mois');
  } finally {
    ui.older.disabled = $('#tMore').disabled = false;
  }
}

/* ================================================================== */
/* Répertoire d'ouvertures                                             */
/* ================================================================== */

const R = { side: 'w', path: [], tree: null, turn: 0 };
let miniBoard = null;

async function openRepertoire() {
  const games = trendGames().filter((g) => !g.imported || g.timed);
  R.side = games.filter((g) => g.me === 'b').length > games.length / 2 ? 'b' : 'w';
  R.pool = games;
  miniBoard ??= new Board($('#rBoard'));
  openSheet('#repSheet');
  await growTree();
}

async function growTree() {
  const turn = ++R.turn;
  R.path = [];
  R.tree = null;
  paintRep();
  const tree = await buildRepertoire(R.pool.filter((g) => g.me === R.side), R.side);
  if (turn !== R.turn) return; // l'autre couleur a été demandée entre-temps
  R.tree = tree;
  paintRep();
}

function wdl(r) {
  return `<span class="t-wdl" role="img" aria-label="${plural(r.win, 'victoire', 'victoires')}, ${plural(r.draw, 'nulle', 'nulles')}, ${plural(r.loss, 'défaite', 'défaites')}">${[
    ['win', 'w'],
    ['draw', 'd'],
    ['loss', 'l'],
  ]
    .filter(([k]) => r[k])
    .map(([k, c]) => `<span class="${c}" style="flex-grow:${r[k]}">${r[k]}</span>`)
    .join('')}</span>`;
}

// « 3. Cf3 » pour le coup qui suit `ply` demi-coups.
const numbered = (ply, text) => `${(ply >> 1) + 1}${ply % 2 ? '…' : '.'} ${san(text)}`;
const lineText = (path) => path.map((m, i) => (i % 2 ? san(m) : numbered(i, m))).join(' ');

// La note que ce coup reçoit le plus souvent, si c'est une erreur.
function usualFault(list) {
  const seen = {};
  let n = 0;
  for (const { g, ply } of list) {
    const code = S.reviews.get(g.key)?.kinds;
    if (!code || !analysed(g)) continue;
    const kind = KIND_ORDER[code.charCodeAt(ply) - 97];
    if (!kind) continue;
    n++;
    seen[kind] = (seen[kind] || 0) + 1;
  }
  const [kind, times] = Object.entries(seen).sort((a, b) => b[1] - a[1])[0] ?? [];
  return times > n / 2 && isFault({ kind }) ? kind : null;
}

function paintRep() {
  setHtml(
    $('#rSides'),
    [['w', 'Blancs'], ['b', 'Noirs']]
      .map(([id, label]) => `<button type="button" data-side="${id}" aria-pressed="${R.side === id}">Avec les ${label}</button>`)
      .join('')
  );
  const tree = R.tree;
  const found = tree && walkTo(tree, R.path);
  const at = found?.at;
  miniBoard.show({ fen: `${at?.key ?? ROOT} 0 1`, flipped: R.side === 'b', move: found?.last ?? null, kind: null, better: null, slide: true });
  setHtml(
    $('#rPath'),
    `<button type="button" data-to="0"${R.path.length ? '' : ' aria-current="true"'}>Début</button>${R.path
      .map((m, i) => `<button type="button" data-to="${i + 1}"${i === R.path.length - 1 ? ' aria-current="true"' : ''}>${i % 2 ? san(m) : numbered(i, m)}</button>`)
      .join('')}`
  );
  $('#rPath').scrollLeft = 1e6;
  if (!tree) return setHtml($('#rBody'), '<p class="t-note">Lecture de tes parties…</p>');
  if (!at?.games.length) return setHtml($('#rBody'), '<p class="t-note">Aucune partie avec cette couleur.</p>');

  const ply = R.path.length;
  const mine = at.turn === R.side;
  const all = results(at.games);
  let html = '';
  if (ply) {
    // Un nom seulement quand (presque) toutes les parties passées par ici sont de la même ouverture :
    // après 1. e4, rien n'est encore décidé.
    const names = new Map();
    for (const { g } of at.games) names.set(family(g.opening), (names.get(family(g.opening)) || 0) + 1);
    const [first, count] = [...names].sort((a, b) => b[1] - a[1])[0];
    const name = ply > 1 && count >= at.games.length * 0.9 ? first : 'Résultats à partir d’ici';
    html += `<div class="r-here"><p class="t-op"><b>${esc(name)}</b><small>${plural(all.n, 'partie', 'parties')}</small></p>${wdl(all)}</div>`;
  }

  const moves = [...at.moves.values()].sort((a, b) => b.games.length - a.games.length);
  if (moves.length) {
    html += `<h4>${mine ? 'Tes coups ici' : ply ? 'Les réponses adverses' : 'Leur premier coup'}</h4><ul class="r-moves">${moves
      .map((m) => {
        const r = results(m.games);
        const fault = mine && usualFault(m.games);
        const note = [`${plural(r.n, 'partie', 'parties')}`, !m.book && 'hors théorie'].filter(Boolean).join(', ');
        return `<li><button type="button" data-san="${esc(m.san)}"><span class="r-san">${numbered(ply, m.san)}${
          fault ? ` ${mark(fault)}<span class="vh">${KINDS[fault].label}</span>` : ''
        }</span><small>${note}</small>${wdl(r)}</button></li>`;
      })
      .join('')}</ul>`;
  }
  if (mine) {
    const others = bookMoves(at.key).filter((m) => !at.moves.has(m));
    if (others.length && (ply || !moves.length)) {
      html += `<p class="t-note">La théorie connaît aussi : ${others.slice(0, 8).map(san).join(', ')}${others.length > 8 ? '…' : '.'}</p>`;
    }
  }
  if (ply && (at.games.length <= 3 || !moves.length)) {
    html += `<h4>${at.games.length > 1 ? 'Les parties' : 'La partie'}</h4><ul class="r-games">${at.games
      .slice(0, 8)
      .map(({ g, ply: k }) => `<li><button type="button" data-key="${esc(g.key)}" data-ply="${k}"><span>${esc(g.how)} contre ${esc((g.me === 'w' ? g.black : g.white).name)}</span><small>${shortDay.format(g.at)}</small></button></li>`)
      .join('')}</ul>`;
  }
  if (!ply && tree.left.games) {
    const { games, plies, byMe } = tree.left;
    html += `<h4>Là où tu quittes la théorie</h4><p class="t-note">Tes parties suivent des ouvertures connues pendant ${num.format(Math.round((plies / games / 2) * 10) / 10)} coups en moyenne. C’est toi qui en sors en premier dans ${pct((byMe / games) * 100)} des cas.</p>
      <ul class="r-moves">${(tree.exits.some((x) => x.games.length > 1) ? tree.exits.filter((x) => x.games.length > 1) : tree.exits)
        .slice(0, 6)
        .map((x) => {
          const r = results(x.games);
          const fault = usualFault(x.games);
          return `<li><button type="button" data-path="${esc(JSON.stringify(x.path))}"><span class="r-san">${numbered(x.path.length, x.san)}${
            fault ? ` ${mark(fault)}<span class="vh">${KINDS[fault].label}</span>` : ''
          }</span><small>${plural(r.n, 'fois', 'fois')}</small>${x.path.length ? `<span class="r-line">après ${lineText(x.path)}</span>` : ''}${wdl(r)}</button></li>`;
        })
        .join('')}</ul>`;
  }
  setHtml($('#rBody'), html);
}

function repGo(path) {
  R.path = path;
  paintRep();
  $('#repSheet .sheet-body').scrollTop = 0;
}

$('#tRep').addEventListener('click', openRepertoire);
$('#rSides').addEventListener('click', (e) => {
  const side = e.target.closest('button')?.dataset.side;
  if (!side || side === R.side) return;
  R.side = side;
  growTree();
});
$('#rPath').addEventListener('click', (e) => {
  const button = e.target.closest('button');
  if (button) repGo(R.path.slice(0, Number(button.dataset.to)));
});
$('#rBody').addEventListener('click', (e) => {
  const button = e.target.closest('button');
  if (!button) return;
  if (button.dataset.key) openFrom(button);
  else if (button.dataset.san) repGo([...R.path, button.dataset.san]);
  else if (button.dataset.path) repGo(JSON.parse(button.dataset.path));
});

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
    document.documentElement.classList.toggle('locked', !!S.game || !!$('dialog[open]'));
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
$('#trends').innerHTML = icons.trend;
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
ui.older.addEventListener('click', () => loadOlder().catch(() => {}));

$('#trends').addEventListener('click', openTrends);
$('#batchNote').addEventListener('click', openTrends);
$('#tFilters').addEventListener('click', (e) => {
  const button = e.target.closest('button');
  if (!button) return;
  S.filter = button.dataset.pace;
  renderList(); // la liste suit, et redessine les tendances
});
$('#tBatchGo').addEventListener('click', (e) => {
  if (e.currentTarget.dataset.act === 'stop') {
    autoPaused = true;
    stopBatch();
  } else {
    batch.failed = false;
    startBatch(trendGames().filter((g) => !analysed(g)).map((g) => g.key));
  }
});
$('#auto').checked = prefs.get('auto', true);
$('#auto').addEventListener('change', (e) => {
  prefs.set('auto', e.target.checked);
  autoPaused = false;
  if (e.target.checked) autoAnalyse();
  else if (batch.auto) stopBatch();
});
$('#tWhys').addEventListener('toggle', (e) => {
  const id = e.target.dataset?.why;
  if (id) e.target.open ? openedWhy.add(id) : openedWhy.delete(id);
}, true);
$('#tWhys').addEventListener('click', (e) => {
  const button = e.target.closest('button');
  if (button) openFrom(button);
});
$('#tMore').addEventListener('click', () => loadOlder().catch(() => {}));
$('#tOps').addEventListener('toggle', (e) => {
  const side = e.target.dataset?.side;
  if (side) e.target.open ? openedMore.add(side) : openedMore.delete(side);
}, true);
addEventListener('resize', () => $('#trendsSheet').open && trendsChanged());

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
    stopBatch();
    S.user = user;
    prefs.set('user', user);
    notice('');
    await showCached();
    await refreshing;
  }
  refresh();
});

/* ---------- Coller une partie ---------- */

const NOTHING = 'Rien à coller pour l’instant. Copie d’abord la partie dans chess.com (menu Partager), ou colle son PGN ici.';

// Ce qu'on a copié dans chess.com : le PGN de la partie, ou son lien. Renvoie { key } de la partie
// à ouvrir, ou { problem } pour dire pourquoi ce n'est pas possible.
async function readGame(text) {
  if (!text) return { problem: NOTHING };
  let parsed = null;
  try {
    parsed = parsePgn(text);
  } catch { /* pas un PGN : peut-être un lien */ }

  if (parsed) {
    const record = fromPgn(text, parsed.headers, parsed.moves, S.user);
    const twin = record.uuid && findGame(record.uuid);
    if (twin) return { key: twin.key };
    S.imports.set(record.key, record);
    await store.set('imports', record.key, record);
    gather();
    renderList();
    return { key: record.key };
  }

  const id = gameId(text);
  if (!id) {
    return { problem: 'Ce que tu as copié n’est pas une partie. Il faut son PGN, qui commence par la liste des coups («\u00a01. e4 e5 2. Nf3\u00a0»), ou son lien chess.com.' };
  }
  let game = findGame(id);
  if (!game) {
    await refresh();
    game = findGame(id);
  }
  if (game) return { key: game.key };
  return { problem: 'chess.com n’a pas encore publié cette partie dans la liste. En attendant, copie son PGN (menu Partager de la partie dans chess.com) et colle-le ici.' };
}

const findGame = (id) => S.games.find((g) => !g.imported && (g.uuid === id || g.url.endsWith(`/${id}`)));

// Le bouton + colle directement ce qui a été copié. Rien d'utilisable : la fiche, pour coller à la main.
$('#add').addEventListener('click', async () => {
  const text = navigator.clipboard?.readText ? await navigator.clipboard.readText().catch(() => null) : null;
  if (text?.trim()) {
    const { key, problem } = await readGame(text.trim());
    if (key) return openGame(key);
    return openImport(problem);
  }
  openImport();
});

function openImport(problem = '') {
  $('#importError').textContent = problem;
  labelImport();
  openSheet('#importSheet');
}

// Cadre vide : le bouton colle ce qui a été copié et lance l'analyse.
const labelImport = () => {
  $('#importGo').textContent = $('#pgn').value.trim() || !navigator.clipboard?.readText ? 'Analyser la partie' : 'Coller et analyser';
};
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
  const { key, problem } = await readGame($('#pgn').value.trim());
  if (!key) {
    $('#importError').textContent = problem;
    return;
  }
  $('#pgn').blur();
  $('#pgn').value = '';
  $('#importSheet').close();
  openGame(key);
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
  unpick();
  paintCurve();
  paint();
});
$('#openSheet').addEventListener('click', () => {
  paintSheet();
  openSheet('#sheet');
});
ui.faults.addEventListener('click', () => (S.explore ? leaveExplore() : nextFault()));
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
      walk(step);
      timer = button.disabled ? null : setTimeout(repeat, 130);
    };
    timer = setTimeout(repeat, 420);
  });
  for (const type of ['pointerup', 'pointerleave', 'pointercancel']) button.addEventListener(type, stop);
  button.addEventListener('contextmenu', (e) => e.preventDefault());
  button.addEventListener('click', () => {
    if (!held) walk(step);
    held = false;
  });
}

// Balayer l'échiquier : vers la gauche pour avancer, vers la droite pour reculer.
// Toucher une pièce, puis une case : essayer un autre coup.
{
  let start = null;
  let swiped = false;
  const el = $('#board');
  el.addEventListener('pointerdown', (e) => {
    // Le bord gauche appartient au geste de retour d'iOS.
    start = e.clientX < 24 ? null : { x: e.clientX, y: e.clientY };
    swiped = false;
  });
  el.addEventListener('pointermove', (e) => {
    if (!start || !(e.buttons & 1)) return;
    const dx = e.clientX - start.x;
    if (Math.abs(dx) < 28 || Math.abs(dx) < Math.abs(e.clientY - start.y) * 1.4) return;
    start = null;
    swiped = true;
    walk(dx < 0 ? 1 : -1);
  });
  for (const type of ['pointerup', 'pointercancel']) el.addEventListener(type, () => (start = null));
  el.addEventListener('click', (e) => {
    if (!S.game || swiped) return;
    const square = board.squareAt(e.clientX, e.clientY);
    if (square) touch(square);
  });
}

addEventListener('keydown', (e) => {
  if (!S.game || $('dialog[open]') || e.metaKey || e.ctrlKey || e.altKey) return;
  const to = { ArrowLeft: -1, ArrowRight: 1, Home: -Infinity, End: Infinity }[e.key];
  if (to === undefined) return;
  e.preventDefault();
  if (Math.abs(to) === 1) walk(to);
  else go(to < 0 ? 0 : Infinity);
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
  if (job && !job.quiet) keepAwake(true);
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
