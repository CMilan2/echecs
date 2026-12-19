// Tendances sur plusieurs parties : pendules, ouvertures, précision au fil des semaines.
// Calculs et graphiques seulement ; l'écran est dans app.js.
import { KIND_ORDER } from './game.js';

const DAY = 864e5;
const short = new Intl.DateTimeFormat('fr-CH', { day: 'numeric', month: 'short' });
const monthShort = new Intl.DateTimeFormat('fr-CH', { month: 'short' });
const round1 = (v) => Math.round(v * 10) / 10;

export const mean = (list) => (list.length ? list.reduce((s, v) => s + v, 0) / list.length : null);
export function median(list) {
  if (!list.length) return null;
  const sorted = [...list].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/* ---------- Verdicts gardés avec le résumé d'une analyse ---------- */

// Une lettre par coup (« a » pour brillant, « b » pour excellent…), « - » pour un coup pas encore noté.
export const kindsCode = (verdicts) =>
  verdicts.map((v) => (v ? String.fromCharCode(97 + KIND_ORDER.indexOf(v.kind)) : '-')).join('');
const kindAt = (code, i) => KIND_ORDER[code.charCodeAt(i) - 97];

/* ---------- Pendules ---------- */

// Ce que chess.com note après chaque coup : { base, inc, list } en secondes, ou null.
const clocks = new Map();
export function clocksOf(g) {
  if (!clocks.has(g.key)) {
    const control = g.pgn.match(/\[TimeControl "(\d+)(?:\+(\d+))?"\]/);
    const list = [...g.pgn.matchAll(/%clk (\d+):(\d+):(\d+(?:\.\d+)?)/g)].map((m) => m[1] * 3600 + m[2] * 60 + Number(m[3]));
    clocks.set(g.key, control && Number(control[1]) && list.length > 1 ? { base: Number(control[1]), inc: Number(control[2] || 0), list } : null);
  }
  return clocks.get(g.key);
}

const timed = (games) => games.filter((g) => g.pace !== 'daily' && clocksOf(g));
const mineAt = (g, ply) => (ply % 2 === 0) === (g.me === 'w');

// Part du temps de départ qui reste, en moyenne, après chaque coup (1 = tout le temps).
// On s'arrête quand trop peu de parties sont encore en cours.
export function clockCurves(games) {
  const list = timed(games);
  const sum = { me: [], them: [] };
  const count = { me: [], them: [] };
  for (const g of list) {
    const { base, list: left } = clocksOf(g);
    left.forEach((s, ply) => {
      const who = mineAt(g, ply) ? 'me' : 'them';
      const n = (ply >> 1) + 1;
      sum[who][n] = (sum[who][n] ?? 0) + Math.min(1, s / base);
      count[who][n] = (count[who][n] ?? 0) + 1;
    });
  }
  const enough = Math.max(5, list.length * 0.2);
  let upTo = 0;
  while (count.me[upTo + 1] >= enough && count.them[upTo + 1] >= enough) upTo++;
  const curve = (who) => Array.from({ length: upTo + 1 }, (_, n) => (n ? sum[who][n] / count[who][n] : 1));
  return { games: list.length, upTo, me: curve('me'), them: curve('them'), reached: (n) => Math.min(count.me[n] ?? 0, count.them[n] ?? 0) >= enough };
}

// Erreurs quand la pendule est presque vide, et temps pris avant elles. `kindsOf(g)` donne les verdicts
// de la partie (null si elle n'est pas analysée).
export function pressure(games, kindsOf) {
  const low = { moves: 0, bad: 0 };
  const rest = { moves: 0, bad: 0 };
  const spent = { bad: [], other: [] };
  for (const g of timed(games)) {
    const kinds = kindsOf(g);
    const { base, inc, list } = clocksOf(g);
    if (!kinds || kinds.length !== list.length) continue;
    const short = Math.max(base * 0.1, 5);
    for (let ply = g.me === 'w' ? 0 : 1; ply < list.length; ply += 2) {
      const kind = kindAt(kinds, ply);
      if (!kind || kind === 'forced' || kind === 'book') continue;
      const before = ply < 2 ? base : list[ply - 2];
      const bad = kind === 'mistake' || kind === 'miss' || kind === 'blunder';
      const box = before < short ? low : rest;
      box.moves++;
      if (bad) box.bad++;
      spent[bad ? 'bad' : 'other'].push(Math.max(0, before + inc - list[ply]));
    }
  }
  return { low, rest, spent };
}

/* ---------- Ouvertures ---------- */

// « Queen’s Gambit Declined Three Knights Variation » -> « Queen’s Gambit »
export function family(name) {
  if (!name) return 'Ouverture inconnue';
  const found = name.match(/^.*?\b(?:Defen[cs]e|Opening|Game|Gambit|Attack|System)\b/);
  return found ? found[0] : name.split(' ').slice(0, 3).join(' ');
}

/* ---------- Graphiques ---------- */

// Semaines (à partir du lundi) ou mois, selon la durée à couvrir.
function periods(from, to) {
  const start = new Date(from);
  const weekly = to - from <= 16 * 7 * DAY;
  let d = weekly
    ? new Date(start.getFullYear(), start.getMonth(), start.getDate() - ((start.getDay() + 6) % 7))
    : new Date(start.getFullYear(), start.getMonth(), 1);
  const list = [];
  do {
    const next = weekly ? new Date(d.getFullYear(), d.getMonth(), d.getDate() + 7) : new Date(d.getFullYear(), d.getMonth() + 1, 1);
    list.push({ from: d.getTime(), to: next.getTime(), label: weekly ? short.format(d) : monthShort.format(d) });
    d = next;
  } while (d.getTime() <= to);
  return { weekly, list };
}

// Précision de chaque partie (un point coloré selon le résultat), et la moyenne de chaque semaine.
// points : [{ at, acc, result }], triés ou non. Renvoie aussi les moyennes, pour le texte.
export function accuracyChart(points, from, to, width) {
  const H = 184;
  const top = 8;
  const bottom = 26;
  const left = 26;
  const right = 4;
  const span = periods(from, to);
  const t0 = span.list[0].from;
  const t1 = span.list.at(-1).to;
  const x = (t) => round1(left + ((t - t0) / (t1 - t0)) * (width - left - right));
  const lowest = Math.min(...points.map((p) => p.acc));
  const lo = Math.max(0, Math.min(60, Math.floor((lowest - 3) / 10) * 10));
  const y = (v) => round1(top + ((100 - v) / (100 - lo)) * (H - top - bottom));

  let svg = '';
  span.list.forEach((b, k) => {
    if (k % 2) svg += `<rect class="band" x="${x(b.from)}" y="${top}" width="${round1(x(b.to) - x(b.from))}" height="${H - top - bottom}"/>`;
  });
  const step = 100 - lo > 50 ? 20 : 10;
  for (let v = 100; v >= lo; v -= step) {
    svg += `<line class="grid" x1="${left}" x2="${width - right}" y1="${y(v)}" y2="${y(v)}"/><text x="${left - 5}" y="${y(v) + 3.5}" text-anchor="end">${v}</text>`;
  }
  const every = Math.ceil(span.list.length / Math.max(1, Math.floor((width - left) / 54)));
  span.list.forEach((b, k) => {
    if (k % every === 0) svg += `<text x="${x(b.from) + 3}" y="${H - 8}">${b.label}</text>`;
  });

  const r = points.length > 150 ? 2.8 : 3.6;
  for (const p of [...points].sort((a, b) => a.at - b.at)) {
    svg += `<circle class="dot g-${p.result ?? 'draw'}" cx="${x(p.at)}" cy="${y(p.acc)}" r="${r}"/>`;
  }

  const means = span.list
    .map((b) => ({ ...b, acc: mean(points.filter((p) => p.at >= b.from && p.at < b.to).map((p) => p.acc)) }))
    .filter((b) => b.acc != null);
  const mid = (b) => x((b.from + Math.min(b.to, Math.max(to, b.from + DAY))) / 2);
  if (means.length > 1) svg += `<path class="mean" d="${means.map((b, k) => `${k ? 'L' : 'M'}${mid(b)} ${y(b.acc)}`).join('')}"/>`;
  for (const b of means) svg += `<circle class="mean-pt" cx="${mid(b)}" cy="${y(b.acc)}" r="4"/>`;

  const unit = span.weekly ? 'semaine' : 'mois';
  const said = means.map((b) => `${unit} du ${b.label} : ${b.acc.toFixed(1)}`).join(', ');
  const label = `Précision de ${points.length} parties, du ${short.format(t0)} à aujourd’hui. Moyenne par ${unit} : ${said}.`;
  return {
    svg: `<svg class="t-chart" viewBox="0 0 ${width} ${H}" role="img" aria-label="${label}">${svg}</svg>`,
    weekly: span.weekly,
  };
}

// Temps qui reste, coup après coup : toi contre tes adversaires.
export function clockChart(curves, width) {
  const H = 150;
  const top = 8;
  const bottom = 24;
  const left = 38;
  const right = 6;
  const { upTo, me, them } = curves;
  const x = (n) => round1(left + (n / upTo) * (width - left - right));
  const y = (v) => round1(top + (1 - v) * (H - top - bottom));
  let svg = '';
  for (const v of [1, 0.5, 0]) {
    svg += `<line class="grid" x1="${left}" x2="${width - right}" y1="${y(v)}" y2="${y(v)}"/><text x="${left - 6}" y="${y(v) + 3.5}" text-anchor="end">${v * 100} %</text>`;
  }
  const tick = upTo > 45 ? 20 : 10;
  for (let n = tick; n <= upTo; n += tick) svg += `<text x="${x(n)}" y="${H - 7}" text-anchor="middle">${n === tick ? `coup ${n}` : n}</text>`;
  const path = (values) => values.map((v, n) => `${n ? 'L' : 'M'}${x(n)} ${y(v)}`).join('');
  svg += `<path class="them" d="${path(them)}"/><path class="me" d="${path(me)}"/>`;
  const at = Math.min(upTo, 20);
  const label = `Temps restant en moyenne sur ${curves.games} parties. Au coup ${at} : ${Math.round(me[at] * 100)} % pour toi, ${Math.round(them[at] * 100)} % pour tes adversaires.`;
  return `<svg class="t-chart" viewBox="0 0 ${width} ${H}" role="img" aria-label="${label}">${svg}</svg>`;
}
