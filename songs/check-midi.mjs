import { readFileSync } from 'node:fs'; import { readMidi } from '../app/midi.js'; import { arrange } from '../app/arrange.js';
const list = JSON.parse(readFileSync(new URL('scores.json', import.meta.url)));
for (const s of list) { try {
  const b = readFileSync(new URL(`midi/${s.id}.mid`, import.meta.url)), sc = readMidi(new Uint8Array(b));
  const m = (l) => l.length ? (l.reduce((a, n) => a + n[2], 0) / l.length).toFixed(0) : '-';
  console.log(s.id.padEnd(44), sc.beats.join('x').padEnd(6), String(sc.tempo).padEnd(4), `R ${sc.R.length}@${m(sc.R)} L ${sc.L.length}@${m(sc.L)}`.padEnd(24), [1, 2, 3, 4, 5].map((l) => { const a = arrange(sc, l); return a.length + '/' + a.reduce((x, y) => x + y.notes.length, 0); }).join(' '));
} catch (e) { console.log(s.id, 'FAILED', e.message); } }
