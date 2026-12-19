// L'échiquier. Les pièces sont des éléments qui persistent d'un coup à l'autre :
// on les déplace au lieu de tout redessiner, ce qui permet de les voir glisser.
import { mark } from './icons.js';

const FILES = 'abcdefgh';
const still = matchMedia('(prefers-reduced-motion: reduce)');
const NAMES = { q: 'Dame', r: 'Tour', b: 'Fou', n: 'Cavalier' };

export class Board {
  constructor(el) {
    this.el = el;
    this.pieces = new Map(); // case -> { el, type }
    el.innerHTML = `
      <span class="coords"></span>
      <i class="hl"></i><i class="hl"></i><i class="sel" hidden></i>
      <div class="pieces"></div>
      <div class="targets"></div>
      <svg class="arrow" viewBox="0 0 8 8" aria-hidden="true"></svg>
      <span class="badge"></span>`;
    this.coords = el.querySelector('.coords');
    this.hl = el.querySelectorAll('.hl');
    this.layer = el.querySelector('.pieces');
    this.arrow = el.querySelector('.arrow');
    this.badge = el.querySelector('.badge');
    this.sel = el.querySelector('.sel');
    this.targets = el.querySelector('.targets');
  }

  // Case sous le doigt, ou null hors de l'échiquier.
  squareAt(clientX, clientY) {
    const box = this.el.getBoundingClientRect();
    const x = Math.floor(((clientX - box.left) / box.width) * 8);
    const y = Math.floor(((clientY - box.top) / box.height) * 8);
    if (x < 0 || x > 7 || y < 0 || y > 7) return null;
    return this.flipped ? FILES[7 - x] + (y + 1) : FILES[x] + (8 - y);
  }

  // Pièce touchée et cases où elle peut aller : [{ to, capture }].
  select(square, targets = []) {
    this.sel.hidden = !square;
    if (square) moveTo(this.sel, this.at(square));
    this.targets.innerHTML = targets
      .map(({ to, capture }) => {
        const [x, y] = this.at(to);
        return `<i class="${capture ? 'ring' : 'dot'}" style="transform:translate(${x * 100}%,${y * 100}%)"></i>`;
      })
      .join('');
  }

  // Promotion : quatre pièces en colonne depuis la case d'arrivée. Renvoie « q », « r », « b », « n », ou null.
  choose(square, color) {
    return new Promise((resolve) => {
      const [x, y] = this.at(square);
      const way = y < 4 ? 1 : -1;
      const pick = document.createElement('div');
      pick.className = 'promo';
      pick.innerHTML = ['q', 'n', 'r', 'b']
        .map(
          (p, k) =>
            `<button type="button" data-piece="${p}" aria-label="${NAMES[p]}" style="transform:translate(${x * 100}%,${(y + way * k) * 100}%)"><i class="${color}${p.toUpperCase()}"></i></button>`
        )
        .join('');
      pick.addEventListener('click', (e) => {
        e.stopPropagation();
        pick.remove();
        resolve(e.target.closest('button')?.dataset.piece ?? null);
      });
      this.el.append(pick);
      pick.querySelector('button').focus({ preventScroll: true });
    });
  }

  // Colonne et rangée à l'écran (0 à 7, depuis le coin en haut à gauche).
  at(square) {
    const x = FILES.indexOf(square[0]);
    const y = 8 - Number(square[1]);
    return this.flipped ? [7 - x, 7 - y] : [x, y];
  }

  /**
   * @param {string} fen      position à montrer
   * @param {boolean} flipped Noirs en bas
   * @param {{from,to}|null} move   dernier coup joué
   * @param {string|null} kind      verdict de ce coup
   * @param {string|null} better    meilleur coup à flécher (« g1f3 »)
   * @param {boolean} slide         faire glisser les pièces
   */
  show({ fen, flipped, move, kind, better, slide }) {
    const turned = this.flipped !== flipped;
    this.flipped = flipped;
    if (turned) this.drawCoords();
    this.layer.classList.toggle('slide', slide && !turned && !still.matches);
    this.place(readFen(fen), slide && !turned);

    this.el.dataset.kind = kind || '';
    this.hl.forEach((el, i) => {
      el.hidden = !move;
      if (move) moveTo(el, this.at(i ? move.to : move.from));
    });

    this.arrow.innerHTML = better ? arrowPath(this.at(better.slice(0, 2)), this.at(better.slice(2, 4))) : '';

    this.badge.hidden = !(move && kind);
    if (move && kind) {
      // À cheval sur le coin de la case d'arrivée, sans jamais sortir de l'échiquier.
      const [x, y] = this.at(move.to);
      this.badge.style.left = `${Math.min(x + 0.93, 7.7) * 12.5}%`;
      this.badge.style.top = `${Math.max(y + 0.07, 0.3) * 12.5}%`;
      this.badge.innerHTML = mark(kind);
    }
  }

  place(next, slide) {
    const free = new Map(); // type -> pièces qui ont quitté leur case
    for (const [square, piece] of this.pieces) {
      if (next.get(square) === piece.type) continue;
      this.pieces.delete(square);
      if (!free.has(piece.type)) free.set(piece.type, []);
      free.get(piece.type).push(piece);
    }
    for (const [square, type] of next) {
      let piece = this.pieces.get(square);
      if (!piece) {
        piece = free.get(type)?.pop();
        if (!piece) {
          const el = document.createElement('i');
          el.className = `pc ${type}`;
          this.layer.append(el);
          piece = { el, type };
        }
        this.pieces.set(square, piece);
      }
      moveTo(piece.el, this.at(square));
    }
    // Ce qui reste a été pris (ou promu).
    for (const { el } of [...free.values()].flat()) {
      if (slide && !still.matches) {
        el.classList.add('taken');
        setTimeout(() => el.remove(), 170);
      } else el.remove();
    }
  }

  drawCoords() {
    const order = this.flipped ? [7, 6, 5, 4, 3, 2, 1, 0] : [0, 1, 2, 3, 4, 5, 6, 7];
    this.coords.innerHTML =
      order.map((r, i) => `<b class="${i % 2 ? 'on-dark' : 'on-light'}" style="left:0;top:${i * 12.5}%">${8 - r}</b>`).join('') +
      order.map((f, i) => `<b class="file ${i % 2 ? 'on-light' : 'on-dark'}" style="right:${(7 - i) * 12.5}%;bottom:0">${FILES[f]}</b>`).join('');
  }
}

const moveTo = (el, [x, y]) => {
  el.style.transform = `translate(${x * 100}%, ${y * 100}%)`;
};

// FEN -> Map('e4' => 'wP')
function readFen(fen) {
  const out = new Map();
  fen.split(' ')[0].split('/').forEach((row, r) => {
    let f = 0;
    for (const c of row) {
      if (c >= '1' && c <= '8') f += Number(c);
      else out.set(FILES[f++] + (8 - r), (c < 'a' ? 'w' : 'b') + c.toUpperCase());
    }
  });
  return out;
}

function arrowPath([x1, y1], [x2, y2]) {
  const [ax, ay, bx, by] = [x1 + 0.5, y1 + 0.5, x2 + 0.5, y2 + 0.5];
  const length = Math.hypot(bx - ax, by - ay);
  const [ux, uy] = [(bx - ax) / length, (by - ay) / length];
  const [nx, ny] = [-uy, ux];
  const p = (d, s) => `${(ax + ux * d + nx * s).toFixed(3)} ${(ay + uy * d + ny * s).toFixed(3)}`;
  const neck = length - 0.4;
  return `<path d="M${p(0.22, 0.085)}L${p(neck, 0.085)}L${p(neck, 0.25)}L${p(length - 0.04, 0)}L${p(neck, -0.25)}L${p(neck, -0.085)}L${p(0.22, -0.085)}Z"/>`;
}
