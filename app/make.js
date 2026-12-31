// Makes practice songs without a score: from chord names, or from what was
// just played. Same format as app/midi.js; times are in beats.
import { split } from './midi.js';

const ROOT = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11, H: 11 }; // H is B on Swedish sheets
const KINDS = [ // longest names first
  ['maj7', [0, 4, 7, 11]], ['m7b5', [0, 3, 6, 10]], ['add9', [0, 4, 7, 14]], ['sus2', [0, 2, 7]], ['sus4', [0, 5, 7]], ['madd9', [0, 3, 7, 14]],
  ['dim', [0, 3, 6]], ['aug', [0, 4, 8]], ['min7', [0, 3, 7, 10]], ['min', [0, 3, 7]], ['maj', [0, 4, 7]], ['sus', [0, 5, 7]],
  ['m7', [0, 3, 7, 10]], ['m9', [0, 3, 7, 10, 14]], ['m6', [0, 3, 7, 9]], ['7', [0, 4, 7, 10]], ['9', [0, 4, 7, 10, 14]], ['6', [0, 4, 7, 9]], ['5', [0, 7]], ['m', [0, 3, 7]], ['', [0, 4, 7]],
];
const pitch = (s) => { const m = s.match(/^([A-H])([#b]?)$/); return m && (ROOT[m[1]] + (m[2] === '#') - (m[2] === 'b') + 12) % 12; };
export function parseChord(word) {
  const m = word.replace(/♯/g, '#').replace(/♭/g, 'b').replace(/Δ|M7/, 'maj7').match(/^([A-H][#b]?)([^/]*)(?:\/([A-H][#b]?))?$/);
  if (!m) return null;
  const kind = KINDS.find((k) => k[0] === m[2]);
  if (!kind) return null;
  const root = pitch(m[1]);
  return { root, bass: m[3] ? pitch(m[3]) : root, tones: [...new Set(kind[1].map((i) => (root + i) % 12))], name: word };
}

// "[Verse] Am F C G x2" -> four chords, twice. Bars, dashes and commas may
// stand between chords. Returns the chords and the words it did not know.
export function readChords(text) {
  const chords = [], unknown = [];
  for (const row of text.replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').split('\n')) {
    const words = row.replace(/^[^|:]*:/, ' ').split(/[\s|,–-]+/).filter(Boolean), line = [];
    let times = 1;
    for (const w of words) {
      const rep = w.match(/^(?:x(\d)|(\d)x)$/i), c = parseChord(w);
      if (rep) times = +(rep[1] || rep[2]) || 1;
      else if (c) line.push(c);
      else unknown.push(w);
    }
    for (let i = 0; i < times; i++) chords.push(...line);
  }
  return { chords, unknown };
}

// Five accompaniments for the same chords, all in the song's own key so they
// fit the recording.
export function fromChords(chords, each = 4, tempo = 90) {
  const levels = Array.from({ length: 5 }, () => ({ R: [], L: [] }));
  let hand = [60, 64, 67];
  chords.forEach((c, i) => {
    const t = i * each, half = each / 2;
    // The shape of the chord nearest to where the hand already is.
    const three = c.tones.length > 3 ? [c.tones[0], c.tones[1], c.tones.at(-1)] : c.tones;
    let best = null, least = Infinity;
    for (let turn = 0; turn < three.length; turn++) for (const from of [48, 60]) {
      const shape = []; let k = from;
      for (let j = 0; j < three.length; j++) { const p = three[(turn + j) % three.length]; while (k % 12 !== p) k++; shape.push(k++); }
      if (shape[0] < 57 || shape.at(-1) > 79) continue;
      const far = Math.abs(shape[0] - hand[0]) + Math.abs(shape.at(-1) - hand.at(-1));
      if (far < least) { least = far; best = shape; }
    }
    hand = best;
    let low = 36 + c.bass; if (low < 41) low += 12; // F2 to E3
    // Leave room for a rolling left hand below the right hand.
    if (low + 7 >= hand[0] && low - 12 >= 36) low -= 12;
    const fifth = low + (c.bass === c.root && c.tones.includes((c.root + 7) % 12) ? 7 : 12), top = low + 12 < hand[0] ? low + 12 : low;
    const all = (list, at, len) => { for (const k of hand) list.push([t + at, len, k]); };
    levels[0].L.push([t, each, low]); levels[0].R.push([t, each, hand.at(-1)]);
    levels[1].L.push([t, each, low]); all(levels[1].R, 0, each);
    for (let b = 0; b < each; b += 2) levels[2].L.push([t + b, 2, low]);
    for (let b = 0; b < each; b++) all(levels[2].R, b, 1);
    const roll = [low, fifth, top, fifth].filter((k) => k < hand[0]);
    for (const l of [levels[3], levels[4]]) for (let b = 0, j = 0; b < each; b += 0.5, j++) l.L.push([t + b, 0.5, roll[j % roll.length]]);
    for (let b = 0; b < each; b += half) all(levels[3].R, b, half);
    for (const [b, len] of each >= 4 ? [[0, 1.5], [1.5, 1.5], [3, 0.5], [3.5, 0.5]] : [[0, 1], [1, 0.5], [1.5, 0.5]]) {
      if (b === 3.5 || (each < 4 && b === 1.5)) levels[4].R.push([t + b, len, hand.at(-1)]); else all(levels[4].R, b, len);
    }
  });
  return { beats: [4, 1], tempo, ...levels[4], byLevel: levels };
}

// What was just played, as [{strike (seconds), notes}], put on a beat grid.
export function fromPlaying(strikes) {
  if (strikes.length < 4) return null;
  const start = strikes[0].strike, at = strikes.map((s) => s.strike - start);
  // The beat length that puts most strikes on a half beat. Prefer a calm tempo.
  let beat = 0.6, least = Infinity;
  for (let b = 0.4; b <= 1.1; b += 0.0025) {
    let off = 0;
    for (let i = 1; i < at.length; i++) { const g = (at[i] - at[i - 1]) / b * 2; off += Math.min(0.5, Math.abs(g - Math.max(1, Math.round(g)))); }
    const score = off / (at.length - 1) + 0.06 * Math.abs(Math.log2(b / 0.65));
    if (score < least) { least = score; beat = b; }
  }
  // Step by step, so slowing down does not add up.
  const times = [0];
  for (let i = 1; i < at.length; i++) times.push(times[i - 1] + Math.max(0.5, Math.round((at[i] - at[i - 1]) / beat * 2) / 2));
  const notes = strikes.flatMap((s, i) => s.notes.map((k) => [times[i], Math.min(4, (times[i + 1] ?? times[i] + 2) - times[i]), k]));
  const { R, L } = split(notes);
  const [r, l] = R.length ? [R, L] : [L, R];
  return { beats: [4, 1], tempo: Math.round(60 / beat), R: r, L: l };
}
