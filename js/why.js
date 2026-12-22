// Pourquoi un coup est une erreur. On ne dit que ce que les suites de Stockfish confirment :
// la réponse qui punit doit vraiment gagner le matériel annoncé. Sinon, pas d'explication.
import { Chess } from '../vendor/chess.js';
import { VALUE, exchange, asIf, index } from './tactics.js';

// Ne pas changer l'ordre : il sert de code dans les analyses gardées sur le téléphone.
export const MOTIFS = [
  'mate', 'missedMate', 'stalemate',
  'hangMoved', 'hangLeft', 'undefended', 'hang',
  'fork', 'skewer', 'pin', 'discover', 'promotion', 'loses',
  'recapture', 'free', 'missedFork', 'missedSkewer', 'missedPin', 'missedDiscover', 'missedPromotion', 'missedGain',
];

export const GROUPS = [
  { id: 'hang', label: 'Pièces ou pions laissés en prise', motifs: ['hangMoved', 'hangLeft', 'undefended', 'hang'] },
  { id: 'tactic', label: 'Fourchettes, clouages et autres pièges permis', motifs: ['fork', 'skewer', 'pin', 'discover'] },
  { id: 'mate', label: 'Mats permis', motifs: ['mate'] },
  { id: 'later', label: 'Matériel perdu quelques coups plus loin', motifs: ['loses', 'promotion'] },
  { id: 'free', label: 'Prises oubliées', motifs: ['recapture', 'free'] },
  { id: 'chance', label: 'Gains de matériel ratés', motifs: ['missedFork', 'missedSkewer', 'missedPin', 'missedDiscover', 'missedPromotion', 'missedGain'] },
  { id: 'missedMate', label: 'Mats manqués et pats', motifs: ['missedMate', 'stalemate'] },
  { id: 'other', label: 'Position affaiblie, sans perte de matériel', motifs: [null] },
];

// Un caractère par coup : une lettre par motif, « . » pour une erreur sans explication, « - » sinon.
export const whyCode = (reason) => (reason ? String.fromCharCode(97 + MOTIFS.indexOf(reason.motif)) : '.');
export function groupAt(code, i) {
  if (code[i] === '-') return null;
  const motif = code[i] === '.' ? null : MOTIFS[code.charCodeAt(i) - 97];
  return GROUPS.find((g) => g.motifs.includes(motif))?.id ?? null;
}

const SLIDERS = new Set(['b', 'r', 'q']);
const other = (c) => (c === 'w' ? 'b' : 'w');
const cell = (s) => [s.charCodeAt(0) - 97, Number(s[1])];

// Cases strictement entre a et b sur une même ligne, ou null si elles ne sont pas alignées.
function between(a, b) {
  const [ax, ay] = cell(a);
  const [bx, by] = cell(b);
  const [dx, dy] = [bx - ax, by - ay];
  if ((dx && dy && Math.abs(dx) !== Math.abs(dy)) || (!dx && !dy)) return null;
  const n = Math.max(Math.abs(dx), Math.abs(dy));
  return Array.from({ length: n - 1 }, (_, k) => String.fromCharCode(97 + ax + Math.sign(dx) * (k + 1)) + (ay + Math.sign(dy) * (k + 1)));
}

const pieces = (chess, color) => chess.board().flat().filter((p) => p && p.color === color);
const balance = (chess, us) =>
  chess.board().flat().reduce((s, p) => (p ? s + (p.color === us ? 1 : -1) * VALUE[p.type] : s), 0);

// Joue une suite de coups « e2e4 » : [{ move, fen }].
function follow(fen, pv = []) {
  const chess = new Chess(fen);
  const out = [];
  for (const uci of pv.slice(0, 8)) {
    try {
      const move = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
      out.push({ move, fen: chess.fen() });
    } catch {
      break;
    }
  }
  return out;
}

// Matériel au bout de la suite. Si elle s'arrête sur une prise, on compte la reprise possible.
function settled(fen, line, us) {
  const chess = new Chess(line.at(-1)?.fen ?? fen);
  const last = line.at(-1)?.move;
  const back = last?.captured ? exchange(chess, index(last.to)) : 0;
  return balance(chess, us) + (chess.turn() === us ? back : -back);
}

// Le premier coup de `line` est-il un piège connu, que la suite confirme par un gain ?
function tactic(before, line) {
  const [first, , third] = line;
  if (!first || !third) return null;
  const { move } = first;
  const us = move.color;
  const them = other(us);
  const now = new Chess(first.fen);
  const win = third.move;
  if (!win.captured || VALUE[win.captured] < 3) return null;
  const attacks = (chess, from, to) => chess.attackers(to, us).includes(from);
  const type = move.promotion ?? move.piece;

  if (win.from === move.to) {
    const targets = pieces(now, them).filter(
      (p) =>
        attacks(now, move.to, p.square) &&
        (p.type === 'k' || (VALUE[p.type] >= 3 && (VALUE[p.type] > VALUE[type] || asIf(now, us, () => exchange(now, index(p.square))) >= 2)))
    );
    if (targets.length >= 2 && targets.some((p) => p.square === win.to)) {
      targets.sort((a, b) => (b.type === 'k' ? 99 : VALUE[b.type]) - (a.type === 'k' ? 99 : VALUE[a.type]));
      return { motif: 'fork', san: move.san, targets: targets.slice(0, 3).map((p) => p.type) };
    }
    if (SLIDERS.has(type)) {
      const fled = line[1].move;
      const way = between(move.to, win.to);
      if (way?.includes(fled.from) && attacks(now, move.to, fled.from) && now.get(win.to)?.type === win.captured) {
        return { motif: 'skewer', san: move.san, targets: [fled.piece, win.captured] };
      }
    }
  }
  if (SLIDERS.has(type) && now.get(win.to)?.type === win.captured && attacks(now, move.to, win.to)) {
    const king = pieces(now, them).find((p) => p.type === 'k').square;
    const beyond = between(move.to, king);
    if (beyond?.includes(win.to) && beyond.every((s) => s === win.to || !now.get(s))) {
      return { motif: 'pin', san: move.san, targets: [win.captured] };
    }
  }
  if (win.from !== move.to && SLIDERS.has(win.piece)) {
    const opened = between(win.from, win.to)?.includes(move.from) && now.get(win.from)?.type === win.piece;
    if (opened && now.get(win.to)?.type === win.captured && attacks(now, win.from, win.to) && !attacks(before, win.from, win.to)) {
      return { motif: 'discover', san: move.san, by: win.piece, targets: [win.captured] };
    }
  }
  return null;
}

// Une promotion qui dure : la nouvelle pièce n'est pas reprise aussitôt.
const promotes = (line, color) =>
  line.some((s, k) => s.move.color === color && s.move.promotion && line[k + 1] && line[k + 1].move.to !== s.move.to);

// La première pièce restée sur place que `side` finit par gagner dans la suite.
function falls(line, side) {
  const settledOn = new Chess(line[0].fen);
  for (let k = 2; k < line.length; k += 2) {
    const { move } = line[k];
    if (!move.captured || VALUE[move.captured] < 3) continue;
    const there = settledOn.get(move.to);
    if (there?.type !== move.captured || there.color === side) continue;
    if (exchange(new Chess(line[k - 1].fen), index(move.to)) >= 2) return { piece: move.captured, square: move.to };
  }
  return {};
}

/**
 * @param fen    position avant le coup
 * @param uci    coup joué
 * @param prev   coup précédent { to, taken }, pour reconnaître une reprise
 * @param before, after  évaluations (vues des Blancs) des positions qui encadrent le coup
 * @returns {{ motif, san?, n?, piece?, square?, targets?, by? } | null}
 */
export function explain({ fen, uci, prev, before, after }) {
  const start = new Chess(fen);
  const us = start.turn();
  const them = other(us);
  const next = new Chess(fen);
  const played = next.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  const mateFor = (e, side) => (e?.mate && e.mate > 0 === (side === 'w') ? Math.abs(e.mate) : 0);

  if (next.isStalemate()) return { motif: 'stalemate' };
  const bestLine = follow(fen, before.pv?.length ? before.pv : before.best ? [before.best] : []);
  const reply = follow(next.fen(), after.pv?.length ? after.pv : after.best ? [after.best] : []);

  if (mateFor(after, them)) {
    if (mateFor(before, them) || !reply.length) return null;
    return { motif: 'mate', n: mateFor(after, them), san: reply[0].move.san };
  }
  if (mateFor(before, us)) {
    return mateFor(after, us) || !bestLine.length ? null : { motif: 'missedMate', n: mateFor(before, us), san: bestLine[0].move.san };
  }

  const had = balance(start, us);
  const got = settled(next.fen(), reply, us);
  const could = settled(fen, bestLine, us);
  if (could - got < 1) return null; // l'erreur ne se voit pas dans le matériel

  const lost = had - got;
  if (lost >= 1 && reply.length) {
    const { move } = reply[0];
    const gain = move.captured ? exchange(next, index(move.to)) : 0;
    const direct = gain >= 1 && (gain >= 3 || gain >= lost - 1) && !move.promotion;
    const trap = lost >= 2 ? tactic(next, reply) : null;
    if (trap && !(direct && gain >= 3)) return trap;
    if (direct) {
      const square = move.isEnPassant() ? move.to[0] + move.from[1] : move.to;
      const hit = { piece: move.captured, square, san: move.san };
      if (square === played.to) return { motif: 'hangMoved', ...hit };
      if (!start.inCheck() && asIf(start, them, () => exchange(start, index(square))) >= gain) return { motif: 'hangLeft', ...hit };
      if (start.attackers(square, us).includes(played.from) && !next.attackers(square, us).includes(played.to)) return { motif: 'undefended', ...hit };
      return { motif: 'hang', ...hit };
    }
    if (promotes(reply, them)) return { motif: 'promotion' };
    // Un seul pion au bout de quatre coups : trop fragile pour l'affirmer.
    return lost >= 2 ? { motif: 'loses', n: lost, san: move.san, ...falls(reply, them) } : null;
  }

  const gain = could - had;
  if (gain >= 1 && bestLine.length) {
    const { move } = bestLine[0];
    const direct = move.captured ? exchange(start, index(move.to)) : 0;
    if (direct >= 1 && (direct >= 3 || direct >= gain - 1) && !move.promotion) {
      if (played.to === move.to) return null; // il a bien pris, mais pas avec la bonne pièce
      if (prev?.taken && prev.to === move.to) return { motif: 'recapture', square: move.to };
      return { motif: 'free', piece: move.captured, square: move.to };
    }
    const trap = gain >= 2 ? tactic(start, bestLine) : null;
    if (trap) return { ...trap, motif: `missed${trap.motif[0].toUpperCase()}${trap.motif.slice(1)}` };
    if (promotes(bestLine, us)) return { motif: 'missedPromotion' };
    if (gain >= 2) return { motif: 'missedGain', n: gain };
  }
  return null;
}

/* ---------- Mots ---------- */

const NAMES = { p: 'pion', n: 'cavalier', b: 'fou', r: 'tour', q: 'dame', k: 'roi' };
const FEM = new Set(['r', 'q']);

// me : la couleur du joueur, ou null pour une partie entre deux autres joueurs.
const owned = (type, color, me) => {
  const f = FEM.has(type);
  if (me) return `${color === me ? (f ? 'ta' : 'ton') : f ? 'sa' : 'son'} ${NAMES[type]}`;
  return `${f ? 'la' : 'le'} ${NAMES[type]} ${color === 'w' ? (f ? 'blanche' : 'blanc') : f ? 'noire' : 'noir'}`;
};
const capital = (t) => t[0].toUpperCase() + t.slice(1);
const list = (parts) => (parts.length < 2 ? parts[0] : `${parts.slice(0, -1).join(', ')} et ${parts.at(-1)}`);
const pawns = (n) => (n === 1 ? 'un pion' : `l’équivalent de ${n} pions`);

// Phrase à afficher. `color` est le camp qui s'est trompé, `san` met un coup en forme.
export function whyText(reason, { color, me, san }) {
  const foe = other(color);
  const r = reason.san && san(reason.san);
  const mine = (t) => owned(t, color, me); // pièces de celui qui s'est trompé
  const theirs = (t) => owned(t, foe, me);
  const piece = reason.piece && mine(reason.piece);
  const hit = (own) => {
    const all = reason.targets ?? [];
    // Deux pièces pareilles : « tes deux fous ».
    const twin = (t) => `${own(t).startsWith('t') ? 'tes' : own(t).startsWith('s') ? 'ses' : 'les'} deux ${NAMES[t]}s`;
    return list([...new Set(all)].map((t) => (all.filter((x) => x === t).length > 1 ? twin(t) : own(t))));
  };
  switch (reason.motif) {
    case 'mate': return reason.n === 1 ? `Ce coup permet un mat immédiat, avec ${r}.` : `Ce coup permet un mat en ${reason.n}, qui commence par ${r}.`;
    case 'missedMate': return `Il y avait mat en ${reason.n}.`;
    case 'stalemate': return 'Ce coup fait pat : la partie est nulle.';
    case 'hangMoved': return `${capital(piece)} peut être ${FEM.has(reason.piece) ? 'prise' : 'pris'} en ${reason.square}, avec ${r}.`;
    case 'hangLeft': return `Ce coup laisse ${piece} en prise en ${reason.square}, avec ${r}.`;
    case 'undefended': return `Ce coup ne défend plus assez ${piece} en ${reason.square}, qui tombe après ${r}.`;
    case 'hang': return `${capital(piece)} en ${reason.square} peut maintenant être ${FEM.has(reason.piece) ? 'prise' : 'pris'}, avec ${r}.`;
    case 'fork': return `Ce coup permet une fourchette\u00a0: ${r} attaque ${hit(mine)}.`;
    case 'skewer': return `Ce coup permet une enfilade\u00a0: ${r} attaque ${mine(reason.targets[0])}, avec ${mine(reason.targets[1])} derrière.`;
    case 'pin': return `Ce coup permet un clouage\u00a0: après ${r}, ${mine(reason.targets[0])} est ${FEM.has(reason.targets[0]) ? 'clouée' : 'cloué'} devant ${mine('k')}.`;
    case 'discover': return `Ce coup permet une attaque à la découverte\u00a0: ${r} ouvre la ligne de ${theirs(reason.by)} vers ${mine(reason.targets[0])}.`;
    case 'promotion': return 'Ce coup laisse un pion adverse aller à promotion.';
    case 'loses': return piece ? `Après ${r}, ${piece} en ${reason.square} finit par tomber.` : `Après ${r}, la suite coûte ${pawns(reason.n)}.`;
    case 'recapture': return `Il fallait reprendre en ${reason.square}.`;
    case 'free': return `${capital(theirs(reason.piece))} en ${reason.square} était à prendre.`;
    case 'missedFork': return `Il y avait une fourchette\u00a0: ${r} attaquait ${hit(theirs)}.`;
    case 'missedSkewer': return `Il y avait une enfilade\u00a0: ${r} attaquait ${theirs(reason.targets[0])}, avec ${theirs(reason.targets[1])} derrière.`;
    case 'missedPin': return `Il y avait un clouage\u00a0: ${r} clouait ${theirs(reason.targets[0])} devant ${theirs('k')}.`;
    case 'missedDiscover': return `Il y avait une attaque à la découverte\u00a0: ${r} ouvrait la ligne de ${mine(reason.by)} vers ${theirs(reason.targets[0])}.`;
    case 'missedPromotion': return 'La meilleure suite menait un pion à promotion.';
    case 'missedGain': return `La meilleure suite gagnait ${pawns(reason.n)}.`;
    default: return '';
  }
}
// La phrase cite-t-elle déjà la réponse adverse ?
export const citesReply = (reason) => !!reason?.san && !reason.motif.startsWith('missed');
