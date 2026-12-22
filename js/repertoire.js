// Répertoire : les coups joués dans les parties, rangés par position. Deux ordres de coups
// qui mènent à la même position se rejoignent.
import { Chess } from '../vendor/chess.js';
import { isBook } from './book.js';

const DEPTH = 24; // demi-coups suivis dans chaque partie
const START = new Chess().fen();
const keyOf = (fen) => fen.split(' ').slice(0, 4).join(' ');
export const ROOT = keyOf(START);

// Coups d'un PGN, sans en-têtes, pendules, variantes ni annotations.
export function tokens(pgn) {
  let text = pgn.replace(/^\s*\[[^\n]*\]\s*$/gm, ' ').replace(/\{[^}]*\}/g, ' ').replace(/;[^\n]*/g, ' ');
  for (let old; old !== text; ) text = (old = text).replace(/\([^()]*\)/g, ' ');
  return text
    .replace(/\d+\.+/g, ' ')
    .split(/\s+/)
    .map((t) => t.replace(/[!?]+$/, ''))
    .filter((t) => /^([KQRBN]|[a-h]|O-O)/.test(t));
}

// Un coup déjà vu depuis une position n'est calculé qu'une fois.
const memo = new Map();
function step(key, san) {
  const id = `${key}|${san}`;
  if (!memo.has(id)) {
    let found = null;
    try {
      const m = new Chess(`${key} 0 1`).move(san);
      const next = keyOf(m.after);
      found = { san: m.san, from: m.from, to: m.to, key: next, book: isBook(m.after) };
    } catch { /* coup illisible : la partie s'arrête là */ }
    memo.set(id, found);
  }
  return memo.get(id);
}

const node = (key, path) => ({ key, path, turn: key.split(' ')[1], games: [], moves: new Map() });

// games : parties d'une seule couleur. Rend la main entre deux paquets, pour ne pas figer l'écran.
export async function buildRepertoire(games, me) {
  const nodes = new Map([[ROOT, node(ROOT, [])]]);
  const exits = new Map();
  const left = { games: 0, plies: 0, byMe: 0 };
  let clock = performance.now();
  for (const g of games) {
    if (/\[FEN "/.test(g.pgn)) continue;
    let at = nodes.get(ROOT);
    const seen = new Set([ROOT]);
    at.games.push({ g, ply: 0 });
    let ply = 0;
    let inBook = true;
    for (const token of tokens(g.pgn).slice(0, DEPTH)) {
      const move = step(at.key, token);
      if (!move) break;
      let branch = at.moves.get(move.san);
      if (!branch) at.moves.set(move.san, (branch = { ...move, games: [] }));
      if (!branch.games.some((x) => x.g === g)) branch.games.push({ g, ply });
      if (inBook && !move.book) {
        inBook = false;
        left.games++;
        left.plies += ply;
        if (at.turn === me) {
          left.byMe++;
          const id = `${at.key}|${move.san}`;
          if (!exits.has(id)) exits.set(id, { path: at.path, san: move.san, games: [] });
          exits.get(id).games.push({ g, ply });
        }
      }
      ply++;
      if (!nodes.has(move.key)) nodes.set(move.key, node(move.key, [...at.path, move.san]));
      at = nodes.get(move.key);
      if (!seen.has(move.key)) at.games.push({ g, ply });
      seen.add(move.key);
    }
    if (performance.now() - clock > 30) {
      await new Promise((ok) => setTimeout(ok));
      clock = performance.now();
    }
  }
  return { me, nodes, left, exits: [...exits.values()].sort((a, b) => b.games.length - a.games.length) };
}

// Coups connus de la théorie depuis cette position.
export function bookMoves(key) {
  return new Chess(`${key} 0 1`).moves({ verbose: true }).filter((m) => isBook(m.after)).map((m) => m.san);
}

export function walkTo(tree, path) {
  let at = tree.nodes.get(ROOT);
  let last = null;
  for (const san of path) {
    last = at.moves.get(san);
    if (!last) return null;
    at = tree.nodes.get(last.key);
  }
  return { at, last };
}

export const results = (list) => {
  const out = { n: list.length, win: 0, draw: 0, loss: 0 };
  for (const { g } of list) if (g.result) out[g.result]++;
  return out;
};
