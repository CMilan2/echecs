// La courbe d'évaluation : noire et blanche comme les deux camps, celui du joueur en bas.
// Même dessin en petit dans la liste et en grand sous l'échiquier, où elle sert de curseur.

// values : chances de gain des Blancs par position (0 à 100), null si pas encore évaluée.
// Ce qui n'est pas évalué reste vide : la courbe fait aussi office de barre de progression.
export function curveSvg(values, bottom) {
  const n = Math.max(1, values.length - 1);
  let far = '';
  let near = '';
  for (let i = 0; i < values.length; i++) {
    if (values[i] == null) continue;
    const start = i;
    let line = '';
    for (; values[i] != null; i++) line += `L${i} ${(bottom === 'w' ? 100 - values[i] : values[i]).toFixed(1)}`;
    far += `M${start} 0H${i - 1}V100H${start}Z`;
    near += `M${start} 100${line}V100Z`;
  }
  return `<svg class="curve-svg near-${bottom}" viewBox="0 0 ${n} 100" preserveAspectRatio="none" aria-hidden="true"><path class="far" d="${far}"/><path class="near" d="${near}"/></svg>`;
}

export class Scrubber {
  constructor(el, onSeek) {
    this.el = el;
    this.n = 1;
    this.ply = 0;
    el.innerHTML = '<div class="track"></div><i class="head"></i><div class="dots"></div>';
    [this.track, this.head, this.dots] = el.children;

    const seek = (e) => {
      const box = this.track.getBoundingClientRect();
      const ply = Math.round(Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)) * this.n);
      if (ply !== this.ply) onSeek(ply);
    };
    el.addEventListener('pointerdown', (e) => {
      if (e.button) return;
      el.setPointerCapture(e.pointerId);
      el.classList.add('held');
      seek(e);
    });
    el.addEventListener('pointermove', (e) => el.classList.contains('held') && seek(e));
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      el.addEventListener(type, () => el.classList.remove('held'));
    }
  }

  // faults : [{ ply, wp, kind, mine }]
  draw(values, bottom, faults) {
    this.n = Math.max(1, values.length - 1);
    this.el.setAttribute('aria-valuemax', this.n);
    this.track.innerHTML = curveSvg(values, bottom);
    this.dots.innerHTML = faults
      .map((f) => {
        const y = bottom === 'w' ? 100 - f.wp : f.wp;
        return `<i class="k-${f.kind}${f.mine ? '' : ' theirs'}" style="left:${(f.ply / this.n) * 100}%;top:${Math.max(9, Math.min(91, y))}%"></i>`;
      })
      .join('');
    this.move(this.ply);
  }

  move(ply, text) {
    this.ply = ply;
    this.head.style.left = `${(ply / this.n) * 100}%`;
    this.el.setAttribute('aria-valuenow', ply);
    if (text) this.el.setAttribute('aria-valuetext', text);
  }
}
