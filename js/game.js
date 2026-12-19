// Lecture d'une partie et notation des coups. Aucune dépendance à l'écran ici.
import { Chess } from '../vendor/chess.js';
import { isBook } from './book.js';
import { sacrifice } from './tactics.js';

/* ---------- Barème ---------- */

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// Centipions -> chances de gain des Blancs, de 0 à 100 (formule publique de Lichess).
export const winPct = (cp) => 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);

// Points de chances de gain perdus -> précision du coup, de 0 à 100.
export const moveAccuracy = (loss) => clamp(103.1668 * Math.exp(-0.04354 * loss) - 3.1669, 0, 100);

// Précision d'une partie : moyenne de la moyenne simple et de la moyenne harmonique.
export function gameAccuracy(list) {
  if (!list.length) return null;
  const mean = list.reduce((s, a) => s + a, 0) / list.length;
  const harmonic = list.length / list.reduce((s, a) => s + 1 / Math.max(a, 1), 0);
  return (mean + harmonic) / 2;
}

// Mêmes noms que chess.com en français : « Excellent » est le « ! » bleu, « Très bien » le vert.
export const KINDS = {
  brilliant: { label: 'Brillant', says: 'est un coup brillant' },
  great: { label: 'Excellent', says: 'est excellent' },
  best: { label: 'Meilleur coup', says: 'est le meilleur coup' },
  excellent: { label: 'Très bien', says: 'est un très bon coup' },
  good: { label: 'Bon', says: 'est bon' },
  book: { label: 'Théorique', says: 'est un coup théorique' },
  inaccuracy: { label: 'Imprécision', says: 'est une imprécision' },
  mistake: { label: 'Erreur', says: 'est une erreur' },
  miss: { label: 'Manqué', says: 'manque l’occasion' },
  blunder: { label: 'Gaffe', says: 'est une gaffe' },
  forced: { label: 'Forcé', says: 'était forcé' },
};
export const KIND_ORDER = Object.keys(KINDS);

const FAULTS = new Set(['inaccuracy', 'mistake', 'miss', 'blunder']);
export const isFault = (v) => FAULTS.has(v?.kind);
export const isFeat = (v) => v?.kind === 'brilliant' || v?.kind === 'great';

/* ---------- PGN -> partie ---------- */

const START = new Chess().fen();

// Lève une erreur si le PGN est illisible ou vide.
export function parsePgn(pgn) {
  const chess = new Chess();
  chess.loadPgn(pgn);
  const history = chess.history({ verbose: true });
  if (!history.length) throw new Error('vide');

  const moves = history.map((m) => ({
    san: m.san,
    color: m.color,
    from: m.from,
    to: m.to,
    uci: m.from + m.to + (m.promotion || ''),
    taken: m.captured ?? null,
  }));
  const fens = [history[0].before, ...history.map((m) => m.after)];
  // Nombre de coups joués avant de quitter les ouvertures connues.
  let theory = 0;
  if (fens[0] === START) while (theory < moves.length && isBook(fens[theory + 1])) theory++;
  return { headers: chess.getHeaders(), moves, fens, theory, positions: fens.map(describe) };
}

// Ce qu'il faut savoir d'une position sans interroger le moteur.
export function describe(fen) {
  const chess = new Chess(fen);
  const legal = chess.moves().length;
  const turn = chess.turn();
  let over = null;
  if (!legal) over = chess.isCheck() ? 'mate' : 'draw';
  else if (chess.isInsufficientMaterial()) over = 'draw';
  return { turn, legal, over, number: Number(fen.split(' ')[5]) };
}

/* ---------- Évaluations ---------- */

// raw : { cp | mate, best, pv } vu par le camp au trait, tel que Stockfish le donne.
// Résultat toujours vu des Blancs.
export function readEval(position, raw) {
  if (position.over === 'mate') {
    return position.turn === 'w' ? { wp: 0, text: '0-1', over: true } : { wp: 100, text: '1-0', over: true };
  }
  if (position.over === 'draw') return { wp: 50, text: '½-½', over: true };
  if (!raw) return null;

  const sign = position.turn === 'w' ? 1 : -1;
  const { best, pv = [] } = raw;
  if (raw.mate != null && raw.mate !== 0) {
    const mate = raw.mate * sign;
    return { wp: mate > 0 ? 100 : 0, text: `${mate > 0 ? '+' : '−'}M${Math.abs(mate)}`, best, pv, mate };
  }
  const cp = (raw.cp ?? 0) * sign;
  const abs = Math.abs(cp / 100).toFixed(2);
  return { wp: winPct(cp), text: abs === '0.00' ? abs : (cp > 0 ? '+' : '−') + abs, best, pv };
}

/* ---------- Verdicts ---------- */

// chess.com publie ses définitions, pas ses calculs. Les seuils ci-dessous ont été réglés sur de vrais
// bilans : 50 parties notées coup par coup, et 85 coups que chess.com a déclarés brillants.

const mine = (game, i, wp) => (game.moves[i].color === 'w' ? wp : 100 - wp);
const isBest = (game, i) => game.evals[i].best === game.moves[i].uci;
const isRecapture = (game, i) => !!game.moves[i - 1]?.taken && game.moves[i - 1].to === game.moves[i].to;
const canMate = (game, i) => !!game.evals[i].mate && mine(game, i, game.evals[i].wp) === 100;

// « Presque le meilleur coup » : on demande plus aux joueurs forts. 5 points jusqu'à 1000 Elo, 2 à partir de 2500.
const leeway = (rating) => clamp(5 - ((rating || 1500) - 1000) / 500, 2, 5);

const offerOf = (game, i) => ((game.offers ??= [])[i] ??= [sacrifice(game.fens[i], game.moves[i].uci)])[0];

// Le joueur a trouvé le meilleur coup : faut-il aussi savoir ce que valait le deuxième choix ?
// Renvoie les autres coups à faire examiner par le moteur, ou null.
export function rivals(game, i) {
  const move = game.moves[i];
  if (!move || !game.evals[i] || i < game.theory || game.positions[i].legal < 2 || !isBest(game, i)) return null;
  if (mine(game, i, game.evals[i].wp) < 40) return null;
  if ((isRecapture(game, i) || canMate(game, i)) && !offerOf(game, i)) return null;
  return new Chess(game.fens[i]).moves({ verbose: true }).map((m) => m.lan).filter((uci) => uci !== move.uci);
}

// Note les coups `list` (tous par défaut).
export function rate(game, list = game.moves.keys()) {
  for (const i of list) if (game.moves[i]) game.verdicts[i] = judge(game, i);

  // Une pièce laissée en prise plusieurs coups de suite n'est sacrifiée qu'une fois.
  const given = { w: new Set(), b: new Set() };
  game.moves.forEach((m, i) => {
    given[m.color].delete(m.from); // elle est repartie
    given[m.color === 'w' ? 'b' : 'w'].delete(m.to); // ou elle a été prise
    const v = game.verdicts[i];
    if (!v?.gift) return;
    v.kind = given[m.color].has(v.gift.square) ? v.plain : 'brilliant';
    given[m.color].add(v.gift.square);
  });
}

// Verdict du coup i, ou null tant que les deux positions qui l'encadrent ne sont pas évaluées.
// Il dépend aussi de la position d'avant (l'adversaire venait-il de se tromper ?) et du deuxième choix.
function judge(game, i) {
  const before = game.evals[i];
  const after = game.evals[i + 1];
  if (!before || !after) return null;
  const from = mine(game, i, before.wp);
  const to = mine(game, i, after.wp);
  const loss = Math.max(0, from - to);
  const other = readEval(game.positions[i], game.seconds[i]);
  const second = other && mine(game, i, other.wp);
  const verdict = { loss, accuracy: moveAccuracy(loss), from, to, second, ...rank(game, i, { loss, from, to, second }) };
  if (verdict.kind === 'forced' || verdict.kind === 'book') return verdict;

  // Brillant : un sacrifice qui est le meilleur coup ou presque, dans une partie ni perdue ni gagnée d'avance.
  const player = game.moves[i].color === 'w' ? game.white : game.black;
  const earned = isBest(game, i) ? second != null && second < 95 : loss < leeway(player?.rating) && from < 88;
  const gift = earned && to >= 43 ? offerOf(game, i) : null;
  return gift ? { ...verdict, kind: 'brilliant', plain: verdict.kind, gift } : verdict;
}

function rank(game, i, { loss, from, to, second }) {
  if (game.positions[i].legal === 1) return { kind: 'forced' };
  if (i < game.theory && loss < 10) return { kind: 'book' };

  if (isBest(game, i)) {
    // Excellent : le coup qui change le sort de la partie, les autres étaient nettement moins bons.
    const only = second != null && second <= 70 && from - second >= 10 && from >= 40;
    return { kind: only && !isRecapture(game, i) && !canMate(game, i) ? 'great' : 'best' };
  }

  // Manqué : un mat forcé est laissé passer, ou l'adversaire venait de se tromper et n'est pas puni.
  if (loss >= 5 && canMate(game, i)) return { kind: 'miss', mate: Math.abs(game.evals[i].mate) };
  const slip = game.evals[i - 1] ? from - mine(game, i, game.evals[i - 1].wp) : 0;
  if (loss >= 7 && slip >= 5 && from >= 40 && to >= 20) return { kind: 'miss' };

  if (loss < 2) return { kind: 'excellent' };
  if (loss < 5) return { kind: 'good' };
  if (loss < 10) return { kind: 'inaccuracy' };
  if (loss < 20) return { kind: 'mistake' };
  return { kind: 'blunder' };
}

// Un coup essayé hors de la partie : mêmes seuils, sans les catégories qui demandent toute la partie
// (brillant, excellent, manqué). before et after : évaluations des positions qui l'encadrent.
export function judgeMove(before, after, move, { legal, book }) {
  const side = (wp) => (move.color === 'w' ? wp : 100 - wp);
  const from = side(before.wp);
  const to = side(after.wp);
  const loss = Math.max(0, from - to);
  const kind =
    legal === 1 ? 'forced'
    : book && loss < 10 ? 'book'
    : before.best === move.uci ? 'best'
    : loss < 2 ? 'excellent'
    : loss < 5 ? 'good'
    : loss < 10 ? 'inaccuracy'
    : loss < 20 ? 'mistake'
    : 'blunder';
  return { kind, loss, from, to, accuracy: moveAccuracy(loss) };
}

// Précisions et décompte par camp.
export function tally(game) {
  const out = { w: { acc: null, n: {} }, b: { acc: null, n: {} } };
  const acc = { w: [], b: [] };
  game.verdicts.forEach((v, i) => {
    if (!v) return;
    const c = game.moves[i].color;
    out[c].n[v.kind] = (out[c].n[v.kind] || 0) + 1;
    if (v.kind !== 'forced') acc[c].push(v.accuracy);
  });
  out.w.acc = gameAccuracy(acc.w);
  out.b.acc = gameAccuracy(acc.b);
  return out;
}

// Variante du moteur (coups « e2e4 ») -> liste de { san, color }.
export function lineToSan(fen, pv, max) {
  const chess = new Chess(fen);
  const out = [];
  for (const uci of pv.slice(0, max)) {
    try {
      const m = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
      out.push({ san: m.san, color: m.color });
    } catch {
      break;
    }
  }
  return out;
}

// « 23. » pour les Blancs, « 23… » pour les Noirs, d'après la position de départ réelle.
export const moveNumber = (game, i) => `${game.positions[i].number}${game.moves[i].color === 'w' ? '.' : '…'}`;
