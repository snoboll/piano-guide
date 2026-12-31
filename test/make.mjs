// Checks songs made from chords and from playing.
import { readChords, parseChord, fromChords, fromPlaying } from '../app/make.js';
import { arrange } from '../app/arrange.js';
let bad = 0; const ok = (c, m) => { if (!c) { bad++; console.log('FAIL', m); } };
const pcs = (w) => parseChord(w)?.tones.join();
for (const [w, t] of [['C', '0,4,7'], ['Am', '9,0,4'], ['F#m7', '6,9,1,4'], ['Bb', '10,2,5'], ['Hm', '11,2,6'], ['Gsus4', '7,0,2'], ['Cmaj7', '0,4,7,11'], ['C♯m', '1,4,8'], ['Dm/F', '2,5,9'], ['E7', '4,8,11,2'], ['Abadd9', '8,0,3,10']]) ok(pcs(w) === t, `${w}: ${pcs(w)}`);
for (const w of ['Verse', 'Cx', 'J', 'hello']) ok(!parseChord(w), `${w} was read as a chord`);
const r = readChords('[Vers] Am F | C - G x2\nRef: F G Am/C\n(outro) Bb'); ok(r.chords.length === 12 && !r.unknown.length, `chord sheet: ${r.chords.length} ${r.unknown}`);
ok(readChords('Am banan').unknown[0] === 'banan', 'unknown word');
const every = []; for (const a of 'CDEFGABH') for (const s of ['', '#', 'b']) for (const k of ['', 'm', '7', 'm7', 'maj7', 'sus2', 'sus4', 'dim', 'aug', 'add9', '5', 'm9', '6']) every.push(a + s + k);
for (const each of [2, 4]) {
  const s = fromChords(readChords(every.join(' ')).chords, each), n = [];
  for (let l = 1; l <= 5; l++) {
    const a = arrange(s, l), c = a.reduce((x, y) => x + y.notes.length, 0); n.push(c);
    ok(new Set(a.map((x) => Math.floor(x.beat / each))).size === every.length, `level ${l}: a chord is missing`);
    ok(a.every((x) => x.notes.length <= 5 && x.notes.every((k) => k >= 33 && k <= 96)), `level ${l}: out of reach`);
    ok(a.every((x) => { const c2 = parseChord(every[Math.floor(x.beat / each)]); return x.notes.every((k) => c2.tones.includes(k % 12) || c2.bass === k % 12); }), `level ${l}: a note outside its chord`);
    for (const h of ['L', 'R']) ok(arrange(s, l, h).length, `level ${l} ${h}: empty`);
  }
  ok(n.every((x, i) => !i || x > n[i - 1]), `levels do not get fuller: ${n}`);
}
// Playing: Ode to Joy with bass, at several speeds, with a human wobble.
const ode = [64, 64, 65, 67, 67, 65, 64, 62, 60, 60, 62, 64, 64, 62, 62], len = [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1.5, 0.5, 2];
let seed = 5; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5; let same = 0, all = 0;
for (const beat of [0.5, 0.6, 0.75, 0.9]) for (const wobble of [0, 0.03, 0.06]) {
  let t = 3; const st = ode.map((k, i) => { const x = { strike: t + rnd() * 2 * wobble, notes: i % 4 ? [k] : [48, k] }; t += len[i] * beat; return x; });
  const s = fromPlaying(st), a = arrange(s, 5); ok(a.length === ode.length, `steps ${a.length}`); ok(s.L.length === 4 && s.R.length === 15, 'hands');
  const unit = a[1].beat - a[0].beat; for (let i = 1; i < 15; i++) { all++; same += Math.abs((a[i].beat - a[i - 1].beat) / unit - len[i - 1]) < 0.01; }
}
console.log(`rhythm kept: ${same}/${all}; ${bad} failed`); ok(same / all > 0.9, 'rhythm');
ok(fromPlaying([]) === null, 'nothing played');
process.exit(bad ? 1 : 0);
