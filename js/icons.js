// Pictogrammes dessinés pour l'app, sur une grille de 24.

const line = (d, w = 2) =>
  `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;
const solid = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><path d="${d}"/></svg>`;

export const icons = {
  back: line('M15 4.5 7.5 12l7.5 7.5', 2.4),
  down: line('m6 9.5 6 6 6-6', 2.6),
  close: line('m6.5 6.5 11 11m0-11-11 11', 2.2),
  plus: line('M12 4.5v15M4.5 12h15'),
  trend: line('M4.5 4.5v15h15M8 14.8l3.3-3.9 2.9 2.5 4.6-5.6'),
  refresh: line('M19.5 12a7.5 7.5 0 1 1-2.3-5.4l2.3 2.2m0-4.8v4.8h-4.8'),
  flip: line('M8 19V5m0 0L4.5 8.5M8 5l3.5 3.5M16 5v14m0 0-3.5-3.5M16 19l3.5-3.5'),
  sheet: line('M6.5 3.5h11a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2ZM8 8.5h2.6m2.8 0H16M8 12h2.6m2.8 0H16m-8 3.5h2.6m2.8 0H16', 1.8),
  share: line('M12 14.5V3m0 0L8.5 6.5M12 3l3.5 3.5M8 10H6.8A1.8 1.8 0 0 0 5 11.8v7.4A1.8 1.8 0 0 0 6.8 21h10.4a1.8 1.8 0 0 0 1.8-1.8v-7.4A1.8 1.8 0 0 0 17.2 10H16', 1.8),
  out: line('M10 5H6.5A1.5 1.5 0 0 0 5 6.5v11A1.5 1.5 0 0 0 6.5 19h11a1.5 1.5 0 0 0 1.5-1.5V14M14 5h5v5m0-5-8 8'),
  prev: solid('M17 5.7v12.6a1 1 0 0 1-1.6.8L6.9 12.8a1 1 0 0 1 0-1.6l8.5-6.3a1 1 0 0 1 1.6.8Z'),
  next: solid('M7 5.7v12.6a1 1 0 0 0 1.6.8l8.5-6.3a1 1 0 0 0 0-1.6L8.6 4.9a1 1 0 0 0-1.6.8Z'),
};

// Cadences.
export const paces = {
  bullet: { label: 'Bullet', icon: solid('M2 7.5h3.2v9H2Zm4.8 0h6.7c4.3 0 7.3 1.9 8.7 4.5-1.4 2.6-4.4 4.5-8.7 4.5H6.8Z') },
  blitz: { label: 'Blitz', icon: solid('M13.8 2 4.8 13.6h5.7L9.3 22l9.4-12.3h-6.1Z') },
  rapid: { label: 'Rapide', icon: line('M12 6.5a7.3 7.3 0 1 0 0 14.6 7.3 7.3 0 0 0 0-14.6Zm0 3.7v3.9l2.6 1.6M9.7 2.8h4.6', 2.2) },
  daily: { label: 'Quotidien', icon: line('M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Zm0-5.5v2m0 15v2M2.5 12h2m15 0h2M5.3 5.3l1.4 1.4m10.6 10.6 1.4 1.4m0-13.4-1.4 1.4M6.7 17.3l-1.4 1.4', 2.2) },
};

// Annotations de coup, comme sur une feuille de partie commentée.
const marks = {
  brilliant: '!!',
  great: '!',
  best: solid('m12 2.8 2.8 5.9 6.5.8-4.8 4.4 1.3 6.4-5.8-3.2-5.8 3.2 1.3-6.4L2.7 9.5l6.5-.8Z'),
  excellent: line('m1.8 12.8 4.4 4.4L15 7.8m-3.6 8.2 1.4 1.2L22.2 7.8', 3),
  good: line('m5 12.8 4.6 4.5L19 7.6', 3.6),
  book: solid('M7.2 3.5h9.6a1.2 1.2 0 0 1 1.2 1.2v15.1a.8.8 0 0 1-1.3.6L12 16.6l-4.7 3.8a.8.8 0 0 1-1.3-.6V4.7a1.2 1.2 0 0 1 1.2-1.2Z'),
  inaccuracy: '?!',
  mistake: '?',
  miss: line('m6.8 6.8 10.4 10.4m0-10.4L6.8 17.2', 3.8),
  blunder: '??',
  forced: line('M6.5 6.5h11v11h-11Z', 2.8),
};
export const mark = (kind) => `<i class="mark k-${kind}" aria-hidden="true">${marks[kind]}</i>`;
