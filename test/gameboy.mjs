// A made-up tune in the shape of Game Boy transcriptions: two high voices, a
// low one, and a hi-hat on the drum channel, each on its own track.
import { readMidi } from '../app/midi.js';
import { arrange } from '../app/arrange.js';
const vlq = (n) => { const o = [n & 127]; while (n >>= 7) o.unshift((n & 127) | 128); return o; };
const chunk = (id, d) => [...Buffer.from(id), ...[24, 16, 8, 0].map((s) => (d.length >> s) & 255), ...d];
const track = (ch, notes) => { const e = []; let t = 0; for (const [len, k] of notes) { e.push(0, 0x90 | ch, k, 80, ...vlq(len * 480), 0x80 | ch, k, 0); t += len; } return chunk('MTrk', [...e, 0, 0xff, 0x2f, 0]); };
export function song(low) {
  const tune = Array.from({ length: 32 }, (_, i) => [1, [76, 79, 77, 74, 72, 74, 76, 81][i % 8]]);
  const second = Array.from({ length: 64 }, (_, i) => [0.5, [67, 64, 69, 65][i % 4]]);
  const bass = Array.from({ length: 64 }, (_, i) => [0.5, low + [0, 7][i % 2]]);
  const hat = Array.from({ length: 128 }, () => [0.25, 42]);
  const meta = chunk('MTrk', [0, 0xff, 0x51, 3, 7, 0x6a, 0x20, 0, 0xff, 0x58, 4, 4, 2, 24, 8, 0, 0xff, 0x2f, 0]);
  return { bytes: Uint8Array.from([...chunk('MThd', [0, 1, 0, 5, 1, 224]), ...meta, ...track(0, second), ...track(1, tune), ...track(2, bass), ...track(9, hat)]), tune: tune.map((n) => n[1]) };
}
for (const low of [36, 48, 57, 64]) {
  const { bytes, tune } = song(low), s = readMidi(bytes);
  const top = new Map(); for (const [t, , k] of s.R) top.set(t, Math.max(k, top.get(t) || 0));
  const kept = tune.filter((k, i) => top.get(i) === k).length;
  const lv = [1, 2, 3, 4, 5].map((l) => arrange(s, l)).map((a) => [a.length, Math.max(...a.map((x) => x.notes.length))].join('x'));
  console.log(`bass from ${low}: tempo ${s.tempo}, R ${s.R.length}, L ${s.L.length}, tune on top ${kept}/32, drums in ${[...s.R, ...s.L].some((n) => n[2] === 42)}, steps x most keys ${lv.join(' ')}`);
}
