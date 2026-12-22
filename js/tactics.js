// Reconnaître un sacrifice : le coup laisse-t-il à l'adversaire de quoi gagner une pièce ?
// On compte les échanges case par case, avec les seules prises légales (une pièce clouée au roi ne prend pas).
import { Chess } from '../vendor/chess.js';

export const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const PIECES = new Set(['n', 'b', 'r', 'q']);
export const index = (square) => (8 - Number(square[1])) * 16 + 'abcdefgh'.indexOf(square[0]);

function* squares(chess, color, skipPawns) {
  for (let i = 0; i < 120; i++) {
    const piece = i & 0x88 ? null : chess._board[i];
    if (piece?.color === color && (PIECES.has(piece.type) || (!skipPawns && piece.type === 'p'))) yield i;
  }
}

const worth = (type) => (type ? VALUE[type] : 0);

// Matériel que le camp au trait gagne en prenant sur cette case, reprises comprises.
// Comme à l'échiquier, chacun prend d'abord avec sa pièce la moins chère, et le roi en dernier.
export function exchange(chess, to) {
  const us = chess._turn;
  const cost = (m) => (m.piece === 'k' ? 99 : VALUE[m.piece]) - worth(m.promotion) / 10;
  const takers = chess._moves({ legal: false }).filter((m) => m.to === to && m.captured);
  for (const m of takers.sort((a, b) => cost(a) - cost(b))) {
    chess._makeMove(m);
    const gain = chess._isKingAttacked(us) ? null : worth(m.captured) + Math.max(0, worth(m.promotion) - 1) - exchange(chess, to);
    chess._undoMove();
    if (gain != null) return Math.max(0, gain);
  }
  return 0;
}

// Joue `look` comme si c'était à `color` de jouer.
export function asIf(chess, color, look) {
  const turn = chess._turn;
  chess._turn = color;
  const result = look();
  chess._turn = turn;
  return result;
}

// La pièce que ce coup sacrifie, { piece: 'n' | 'b' | 'r' | 'q', square }, ou null.
export function sacrifice(fen, uci) {
  const chess = new Chess(fen);
  const us = chess._turn;
  const them = us === 'w' ? 'b' : 'w';
  const legal = chess._moves({ legal: true });
  const move = legal.find((m) => m.from === index(uci.slice(0, 2)) && m.to === index(uci.slice(2, 4)) && (m.promotion ?? '') === (uci[4] ?? ''));
  if (!move || move.promotion) return null;

  const inCheck = chess._isKingAttacked(us);
  const already = new Map(); // ce qui était en prise avant le coup
  if (!inCheck) asIf(chess, them, () => [...squares(chess, us, true)].forEach((s) => already.set(s, exchange(chess, s))));

  chess._makeMove(move);
  const check = chess._isKingAttacked(them);
  let offer = null;
  for (const square of squares(chess, us, true)) {
    const moved = square === move.to;
    // En échec, une autre pièce laissée en prise n'est pas un choix.
    if (inCheck && !moved) continue;
    const gain = exchange(chess, square);
    const net = gain - worth(move.captured);
    if (gain < 2 || net < 1 || net <= (offer?.net ?? 0)) continue;
    // Pièce déjà attaquée, laissée là parce qu'on menace à peu près autant ailleurs : c'est un échange.
    if (!moved && !check && already.get(square) >= gain) {
      const threat = asIf(chess, us, () => Math.max(0, ...[...squares(chess, them)].map((s) => exchange(chess, s))));
      if (threat > gain * 0.85) continue;
    }
    offer = { net, piece: chess._board[square].type, square: 'abcdefgh'[square & 15] + (8 - (square >> 4)) };
  }
  chess._undoMove();
  if (!offer) return null;

  // Si tous les autres coups coûtaient autant, la pièce était perdue, pas sacrifiée.
  const free = legal.some((m) => {
    if (m.from === move.from && m.to === move.to) return false;
    chess._makeMove(m);
    const won = worth(m.captured) + Math.max(0, worth(m.promotion) - 1);
    const cheaper = [...squares(chess, us, true)].every((s) => exchange(chess, s) - won < offer.net);
    chess._undoMove();
    return cheaper;
  });
  return free ? { piece: offer.piece, square: offer.square } : null;
}
