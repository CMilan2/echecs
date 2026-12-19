// Parties publiques de chess.com (API ouverte, sans mot de passe) et parties importées.
// Les deux donnent la même fiche :
// { key, url, uuid, pgn, at, pace, opening, white, black, me, mine, result, how, imported, timed }

const API = 'https://api.chess.com/pub/player/';

export class ChesscomError extends Error {}

async function getJson(url) {
  let response;
  try {
    response = await fetch(url, { cache: 'no-cache', signal: AbortSignal.timeout(20000) });
  } catch {
    throw new ChesscomError('offline');
  }
  if (response.status === 404) throw new ChesscomError('unknown');
  if (!response.ok) throw new ChesscomError(`status ${response.status}`);
  return response.json();
}

// Adresses des mois joués, du plus ancien au plus récent.
export async function fetchMonths(user) {
  const { archives = [] } = await getJson(`${API}${encodeURIComponent(user.toLowerCase())}/games/archives`);
  return archives;
}

// Parties d'un mois, de la plus récente à la plus ancienne, variantes exclues.
export async function fetchMonth(url, user) {
  const { games = [] } = await getJson(url);
  return games
    .filter((g) => g.rules === 'chess' && g.pgn)
    .map((g) => fromApi(g, user))
    .sort((a, b) => b.at - a.at);
}

// « …/games/2026/11 » -> { year, month } ; sert aussi à savoir si un mois est terminé.
export function monthOf(url) {
  const [year, month] = url.split('/').slice(-2).map(Number);
  return { year, month, end: Date.UTC(year, month, 1) + 864e5 };
}

/* ---------- Fiches ---------- */

const DRAWS = {
  agreed: 'Nulle par accord',
  repetition: 'Nulle par répétition',
  stalemate: 'Nulle par pat',
  insufficient: 'Nulle, matériel insuffisant',
  '50move': 'Nulle, règle des 50 coups',
  timevsinsufficient: 'Nulle au temps',
};
const LOSSES = {
  checkmated: 'par mat',
  resigned: 'par abandon',
  timeout: 'au temps',
  abandoned: 'par forfait',
};

function fromApi(g, user) {
  const me = g.white.username.toLowerCase() === user.toLowerCase() ? 'w' : 'b';
  const mine = me === 'w' ? g.white : g.black;
  const theirs = me === 'w' ? g.black : g.white;
  const result = mine.result === 'win' ? 'win' : DRAWS[mine.result] ? 'draw' : 'loss';
  const end = LOSSES[result === 'win' ? theirs.result : mine.result];
  const side = (p) => ({ name: p.username, rating: p.rating });
  return {
    key: g.url,
    url: g.url,
    uuid: g.uuid ?? null, // le PGN de chess.com ne cite la partie que par cet identifiant
    pgn: g.pgn,
    at: g.end_time * 1000,
    pace: g.time_class,
    opening: openingName(g.eco),
    white: side(g.white),
    black: side(g.black),
    me,
    mine: true,
    result,
    how: result === 'draw' ? DRAWS[mine.result] : [result === 'win' ? 'Victoire' : 'Défaite', end].filter(Boolean).join(' '),
  };
}

// Fiche d'un PGN collé à la main. `headers` vient de parsePgn.
export function fromPgn(pgn, headers, moves, user) {
  const name = (v) => (v && v !== '?' ? v : '');
  const white = { name: name(headers.White) || 'Blancs', rating: Number(headers.WhiteElo) || null };
  const black = { name: name(headers.Black) || 'Noirs', rating: Number(headers.BlackElo) || null };
  const is = (p) => p.name.toLowerCase() === user.toLowerCase();
  const mine = is(white) || is(black);
  const me = !is(white) && is(black) ? 'b' : 'w';

  // Un mat sur l'échiquier l'emporte sur un en-tête absent ou incomplet.
  const last = moves.at(-1);
  const mate = last.san.endsWith('#');
  const score = headers.Result;
  const winner = mate ? last.color : score === '1-0' ? 'w' : score === '0-1' ? 'b' : null;
  const result = !winner ? (score === '1/2-1/2' ? 'draw' : null) : winner === me ? 'win' : 'loss';

  const link = headers.Link || headers.Site || '';
  const ended = endOf(headers);
  return {
    key: `pgn:${hash(moves.map((m) => m.san).join(' ') + white.name + black.name + (headers.Date || ''))}`,
    url: /^https:\/\/(www\.)?(chess\.com|lichess\.org)\//.test(link) ? link : null,
    uuid: gameId(link),
    pgn,
    at: ended ?? Date.now(),
    timed: ended != null,
    pace: paceOf(headers.TimeControl),
    opening: openingName(headers.ECOUrl) || name(headers.Opening),
    white,
    black,
    me,
    mine,
    result,
    how: howFromHeaders(result, winner, mine, mate ? 'checkmate' : headers.Termination || ''),
    imported: true,
  };
}

// Numéro ou identifiant d'une partie chess.com, dans un lien ou un texte de partage.
export function gameId(text = '') {
  const match = text.match(/chess\.com\/\S*?(?:live|daily)\/(?:game\/)?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d{5,})/i);
  return match ? match[1].toLowerCase() : null;
}

// Fin de la partie d'après les en-têtes de chess.com (« EndDate », « EndTime », en UTC).
function endOf(headers) {
  const [y, m, d] = (headers.EndDate || headers.UTCDate || '').split('.').map(Number);
  const [h, min, s] = (headers.EndTime || headers.UTCTime || '').split(/[: ]/).map(Number);
  if (!y || !m || !d || Number.isNaN(h) || headers.Timezone !== 'UTC') return null;
  return Date.UTC(y, m - 1, d, h, min || 0, s || 0);
}

function howFromHeaders(result, winner, mine, termination) {
  const t = termination.toLowerCase();
  if (result === 'draw') {
    const why = /agreement/.test(t) ? 'agreed'
      : /repetition/.test(t) ? 'repetition'
      : /stalemate/.test(t) ? 'stalemate'
      : /timeout|time/.test(t) ? 'timevsinsufficient'
      : /insufficient/.test(t) ? 'insufficient'
      : /50/.test(t) ? '50move' : null;
    return DRAWS[why] || 'Partie nulle';
  }
  if (!winner) return 'Partie sans résultat';
  const end = /checkmate/.test(t) ? LOSSES.checkmated
    : /resign/.test(t) ? LOSSES.resigned
    : /abandon/.test(t) ? LOSSES.abandoned
    : /time/.test(t) ? LOSSES.timeout : '';
  const who = mine ? (result === 'win' ? 'Victoire' : 'Défaite') : winner === 'w' ? 'Gain des Blancs' : 'Gain des Noirs';
  return [who, end].filter(Boolean).join(' ');
}

// « 600 », « 180+2 », « 1/86400 » : mêmes seuils que chess.com (temps + 40 x incrément).
function paceOf(control = '') {
  if (control.includes('/')) return 'daily';
  const [base, inc = 0] = control.split('+').map(Number);
  if (!base) return null;
  const total = base + 40 * inc;
  return total < 180 ? 'bullet' : total < 600 ? 'blitz' : 'rapid';
}

// « …/openings/Queens-Gambit-Declined-3.Nc3-Nf6 » -> « Queen's Gambit Declined »
function openingName(url) {
  if (!url) return '';
  return decodeURIComponent(url.split('/').pop())
    .replace(/[-.]*\d+\.+.*$/, '')
    .replace(/-/g, ' ')
    .replace(/\b(King|Queen|Bishop|Alekhine|Petrov|Bird|Owen)s\b/g, '$1’s') // l'adresse perd les apostrophes
    .replace(HYPHENS, '$1-$2') // et les traits d'union
    .trim();
}
const HYPHENS = /\b(Caro|Nimzo|Bogo|Semi|Blackmar|Smith) (Kann|Indian|Slav|Diemer|Larsen|Morra)\b/g;

// Les mois gardés sur le téléphone avant la version 4 ont « Caro Kann » sans trait d'union.
export function tidy(entry) {
  for (const g of entry.games) g.opening = g.opening.replace(HYPHENS, '$1-$2');
  return entry;
}

function hash(text) {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}
