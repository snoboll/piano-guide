// Turns a score into playable steps at five levels, for one or both hands.
//  1  the main notes of the tune, one bass note per bar, in an easy key
//  2  the tune without its quickest notes, a bass note on the strong beats
//  3  the whole tune and a simple left hand
//  4  almost everything, at most two keys per hand
//  5  every note, as written
export const LEVELS = ['First notes', 'Easy', 'Medium', 'Rich', 'As written'];
const LOWEST = 33, HIGHEST = 96; // what the listening can hear: A1 to C7
const BLACK = new Set([1, 3, 6, 8, 10]);
const near = (x, step) => Math.abs(x / step - Math.round(x / step)) < 0.03;

// Notes grouped by when they start.
function moments(notes) {
  const m = new Map();
  for (const n of notes) (m.get(n[0]) || m.set(n[0], []).get(n[0])).push(n);
  return [...m].sort((a, b) => a[0] - b[0]).map(([at, l]) => ({ at, notes: l.sort((a, b) => a[2] - b[2]) }));
}
// The line on top (or at the bottom): skip notes sounding under a held one.
function line(notes, top) {
  const out = [];
  for (const g of moments(notes)) {
    const n = top ? g.notes.at(-1) : g.notes[0], held = out.at(-1);
    if (held && held[0] + held[1] > g.at + 0.05 && (top ? held[2] > n[2] + 2 : held[2] < n[2] - 2)) continue;
    out.push([...n]);
  }
  return out;
}
// Hold each note until the next one, so nothing looks cut short.
const join = (l, most) => l.map((n, i) => [n[0], Math.min(most, i + 1 < l.length ? l[i + 1][0] - n[0] : Math.max(n[1], 1)), n[2]]);
// Keep one note per slot of `step` beats, preferring the one right on the beat.
function thin(l, step) {
  const slots = new Map();
  for (const n of l) { const k = Math.floor(n[0] / step + 0.02); if (!slots.has(k) || (near(n[0], step) && !near(slots.get(k)[0], step))) slots.set(k, n); }
  return [...slots.values()];
}
// The move, in half steps, that leaves the fewest black keys.
function easiest(notes) {
  let best = 0, least = Infinity;
  for (const s of [0, -1, 1, -2, 2, -3, 3, -4, 4, -5, 5, 6]) {
    const black = notes.reduce((c, n) => c + BLACK.has((((n[2] + s) % 12) + 12) % 12) * Math.min(2, n[1]), 0) + Math.abs(s) * 0.01;
    if (black < least - 1e-9) { least = black; best = s; }
  }
  return best;
}
// Whole octaves that bring a line nearest to `goal`, one move for the piece.
function centre(l, goal) {
  if (!l.length) return l;
  const s = [...l].map((n) => n[2]).sort((a, b) => a - b), by = 12 * Math.round((goal - s[s.length >> 1]) / 12);
  return l.map((n) => [n[0], n[1], n[2] + by]);
}
const audible = (k) => { while (k < LOWEST) k += 12; while (k > HIGHEST) k -= 12; return k; };
const cap = (notes, max, top) => moments(notes).flatMap((g) => (g.notes.length <= max ? g.notes : max === 1 ? [top ? g.notes.at(-1) : g.notes[0]] : [g.notes[0], g.notes.at(-1)]));

// One key of a big chord, or the top of an octave, is easily drowned out by
// the others. True when that is all that is still missing from a step.
export function nearlyThere(notes, got) {
  const left = notes.filter((n) => !got.has(n));
  return left.length === 1 && (notes.length >= 4 || got.has(left[0] - 12) || got.has(left[0] - 24));
}

export function arrange(score, level, hand = 'both') {
  const [num, unit] = score.beats, bar = num * unit;
  const beat = unit === 0.5 && num % 3 === 0 ? 1.5 : unit >= 1 ? 1 : 1; // 6/8 is felt in two
  const strong = bar / beat >= 4 ? 2 * beat : bar;
  let { R, L } = score.byLevel?.[level - 1] || score;
  if (score.byLevel) { /* already made for this level */ } else if (level <= 3) {
    // Fast music has more notes per beat, so thin by time rather than by beat.
    const slow = 60 / score.tempo > 0.9 ? 0.5 : 1;
    const tune = line(R, true), bass = line(L, false);
    if (level === 1) { R = thin(tune, beat * slow); L = thin(bass, bar); }
    if (level === 2) { R = thin(tune, (beat / (beat === 1.5 ? 3 : 2)) * slow); L = thin(bass, strong); }
    if (level === 3) { R = tune; L = cap([...moments(L).filter((g) => near(g.at, beat * slow)).flatMap((g) => g.notes), ...thin(bass, strong).filter((n) => !near(n[0], beat * slow))], 2); }
    R = join(R, bar);
    if (level < 3) L = join(L, bar);
    if (level < 3) {
      const s = easiest([...R, ...L]), move = (l) => l.map((n) => [n[0], n[1], n[2] + s]);
      R = centre(move(R), 69); L = centre(move(L), 50);
    }
  } else if (level === 4) { R = cap(R, 2, true); L = cap(L, 2, false); }
  const at = new Map();
  for (const [h, list] of [['R', R], ['L', L]]) {
    if (hand !== 'both' && hand !== h) continue;
    for (const [s, d, k0] of list) {
      const k = audible(k0), g = at.get(s) || at.set(s, new Map()).get(s);
      if (!g.has(k)) g.set(k, [h, d]);
    }
  }
  const steps = [...at].sort((a, b) => a[0] - b[0]).map(([s, g]) => {
    const keys = [...g.keys()].sort((a, b) => a - b);
    return { beat: s, notes: keys, hands: keys.map((k) => g.get(k)[0]), lengths: keys.map((k) => g.get(k)[1]) };
  });
  // Notes written a hair apart (grace notes, rolled chords) are one step.
  const out = [];
  for (const s of steps) {
    const p = out.at(-1);
    if (p && s.beat - p.beat < 0.05 && !s.notes.some((n) => p.notes.includes(n))) { p.notes.push(...s.notes); p.hands.push(...s.hands); p.lengths.push(...s.lengths); } else out.push(s);
  }
  return out.map((s) => ({ ...s, bar: Math.floor(s.beat / bar + 0.01) + 1 }));
}
