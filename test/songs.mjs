// Checks every song at every level and hand setting, and the file reader.
import { readFileSync } from 'node:fs';
import { arrange } from '../app/arrange.js';
import { readMidi, split } from '../app/midi.js';
const songs = JSON.parse(readFileSync(new URL('../app/library.json', import.meta.url)));
let bad = 0, checks = 0;
const ok = (c, m) => { checks++; if (!c) { bad++; if (bad < 25) console.log('FAIL', m); } };
const wide = {};
for (const s of songs) {
  ok(s.R.length && s.L.length, `${s.id}: a hand is empty`);
  let before = 0;
  for (let l = 1; l <= 5; l++) {
    const both = arrange(s, l), R = arrange(s, l, 'R'), L = arrange(s, l, 'L'), n = (a) => a.reduce((c, x) => c + x.notes.length, 0), at = `${s.id} level ${l}`;
    ok(n(both) >= before, `${at}: fewer notes than the level below`); before = n(both);
    ok(R.length && L.length, `${at}: nothing for one hand`);
    ok(R.every((x) => x.hands.every((h) => h === 'R')) && L.every((x) => x.hands.every((h) => h === 'L')), `${at}: hands are mixed`);
    ok(n(R) + n(L) >= n(both) && n(R) + n(L) - n(both) < 0.05 * n(both) + 3, `${at}: hands do not add up ${n(R)}+${n(L)} vs ${n(both)}`);
    ok(both.every((x) => x.notes.every((k) => Number.isInteger(k) && k >= 33 && k <= 96) && new Set(x.notes).size === x.notes.length), `${at}: a key cannot be heard`);
    ok(both.every((x, i) => !i || x.beat > both[i - 1].beat), `${at}: steps out of order`);
    if (l <= 4) ok(both.every((x) => x.hands.filter((h) => h === 'R').length <= 3 && x.hands.filter((h) => h === 'L').length <= 3), `${at}: too many keys at once`);
    const far = Math.max(...['R', 'L'].map((h) => Math.max(...(h === 'R' ? R : L).map((x) => Math.max(...x.notes) - Math.min(...x.notes)))));
    if (far > 16) (wide[l] ||= []).push(s.id);
  }
}
// Round trip through a MIDI file with both hands on one track.
const f = songs.find((s) => s.id === 'minuet-in-g-petzold'), all = [...f.R.map((n) => [...n, 'R']), ...f.L.map((n) => [...n, 'L'])], got = split(all);
const right = got.R.filter((n) => n[3] === 'R').length + got.L.filter((n) => n[3] === 'L').length;
console.log(`hands told apart on one track: ${right}/${all.length}`); ok(right / all.length > 0.9, 'hand splitting');
for (const junk of [new Uint8Array(40), new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, 1, 1, 0])]) { let threw = false; try { readMidi(junk); } catch { threw = true; } ok(threw, 'a broken file was accepted'); }
console.log(`${songs.length} songs, ${checks} checks, ${bad} failed. Reaches over a tenth, by level:`, Object.fromEntries(Object.entries(wide).map(([k, v]) => [k, v.length])));
process.exit(bad ? 1 : 0);
