// Builds app/library.json: one song per line, from songs/midi and tunes.txt.
import { readFileSync, writeFileSync } from 'node:fs';
import { readMidi } from '../app/midi.js';
import { arrange } from '../app/arrange.js';
const at = (f) => new URL(f, import.meta.url), songs = [], problems = [];

const STEP = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const KEYS = { C: '', Am: '', G: 'F', Em: 'F', D: 'FC', F: '-B', Dm: '-B' };
const chordTones = (c) => { const m = c.match(/^([A-G])([#b]?)(m?)$/), r = STEP[m[1]] + (m[2] === '#') - (m[2] === 'b'); return [r, r + (m[3] ? 3 : 4), r + 7].map((x) => (x + 12) % 12); };
function tune(head, body) {
  const [id, name, by, group, metre, key, tempo] = head.split('|').map((s) => s.trim());
  const [num, den] = metre.split('/').map(Number), bar = (num * 4) / den, flat = KEYS[key].startsWith('-'), marks = KEYS[key].replace('-', '');
  const T = [], chords = []; let t = 0;
  body.split('|').filter((b) => b.trim()).forEach((b, i) => {
    const from = t;
    for (const m of b.matchAll(/"([^"]+)"|([_^=]?)([A-Ga-gz])([,']*)(\d+)?(?:\/(\d+))?/g)) {
      if (m[1]) { chords.push([t, m[1]]); continue; }
      const len = ((m[5] ? +m[5] : 1) / (m[6] ? +m[6] : 1)) / 2;
      if (m[3] !== 'z') {
        const L = m[3].toUpperCase(), alter = m[2] === '^' ? 1 : m[2] === '_' ? -1 : m[2] === '=' ? 0 : marks.includes(L) ? (flat ? -1 : 1) : 0;
        T.push([t, len, 60 + STEP[L] + alter + (m[3] === L ? 0 : 12) + [...m[4]].reduce((s, c) => s + (c === ',' ? -12 : 12), 0)]);
      }
      t += len;
    }
    if (Math.abs(t - from - bar) > 1e-6) problems.push(`${id} bar ${i + 1}: ${t - from} beats, not ${bar}`);
  });
  // Does the tune agree with its chords on the first beat of each chord?
  let agree = 0, seen = 0;
  for (const [c, n] of chords) { const x = T.find((q) => q[0] === c); if (x) { seen++; agree += chordTones(n).includes(x[2] % 12); } }
  if (agree / seen < 0.55) problems.push(`${id}: only ${agree} of ${seen} chords fit the tune`);
  // Full version: a second voice under the tune, a moving left hand.
  const R = [], L = [], end = t;
  const chordAt = (x) => chords.filter((c) => c[0] <= x + 1e-6).at(-1)?.[1];
  for (const n of T) {
    R.push(n);
    const c = chordAt(n[0]);
    if (c && n[1] >= 1 && Number.isInteger(n[0])) {
      const tones = chordTones(c); let k = n[2] - 3;
      while (!tones.includes(((k % 12) + 12) % 12)) k--;
      if (n[2] - k <= 9 && k >= 57) R.push([n[0], n[1], k]);
    }
  }
  const beat = den === 8 ? 1.5 : 1;
  chords.forEach(([s, n], i) => {
    const stop = chords[i + 1]?.[0] ?? end, c = chordTones(n); let root = 36 + c[0]; if (root < 41) root += 12;
    const third = root + ((c[1] - c[0] + 12) % 12), fifth = root + 7;
    const shape = den === 8 ? [root, fifth, third + 12] : num === 3 ? [root, [third + 0, fifth], [third + 0, fifth]] : [root, fifth, third + 12 > 60 ? third : third + 12, fifth];
    const step = den === 8 ? 0.5 : num === 3 ? 1 : 0.5;
    for (let x = s, k = 0; x < stop - 1e-6; x += step, k++) for (const p of [shape[k % shape.length]].flat()) L.push([x, Math.min(step, stop - x), p]);
  });
  const used = new Set(R.map((n) => `${n[0]}/${n[2]}`));
  songs.push({ id, name, by, group, licence: 'Public domain', beats: [num, 4 / den], tempo: +tempo, R: R.sort((a, b) => a[0] - b[0] || a[2] - b[2]), L: L.filter((n) => !used.has(`${n[0]}/${n[2]}`)) });
}
const lines = readFileSync(at('tunes.txt'), 'utf8').split('\n').filter((l) => l && !l.startsWith('#'));
for (let i = 0; i < lines.length; i += 2) tune(lines[i].slice(1), lines[i + 1]);
for (const { id, name, by, group, source, licence, typeset } of JSON.parse(readFileSync(at('scores.json')))) {
  const s = readMidi(new Uint8Array(readFileSync(at(`midi/${id}.mid`))));
  songs.push({ id, name, by, group, licence, typeset, source, ...s });
}
// How hard each song is as written: notes per second and how far it reaches.
for (const s of songs) {
  const a = arrange(s, 5), beats = a.at(-1).beat - a[0].beat || 1, count = a.reduce((n, x) => n + x.notes.length, 0);
  s.hard = +(count / ((beats * 60) / s.tempo)).toFixed(1);
  let last = 0;
  for (let l = 1; l <= 5; l++) { const n = arrange(s, l).reduce((c, x) => c + x.notes.length, 0); if (n < last) problems.push(`${s.id}: level ${l} has fewer notes (${n}) than level ${l - 1} (${last})`); last = n; }
}
if (new Set(songs.map((s) => s.id)).size !== songs.length) problems.push('two songs share an id');
writeFileSync(at('../app/library.json'), '[\n' + songs.map((s) => JSON.stringify(s)).join(',\n') + '\n]\n');
console.log(`${songs.length} songs, ${(readFileSync(at('../app/library.json')).length / 1e6).toFixed(2)} MB`);
const groups = {}; for (const s of songs) groups[s.group] = (groups[s.group] || 0) + 1; console.log(groups);
console.log(problems.length ? problems.join('\n') : 'all bars and chords check out');
