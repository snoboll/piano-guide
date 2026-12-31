// Makes a clean recording sound like it came through a phone across a room.
import { readFileSync } from 'node:fs';

const FS = 48000;
// xorshift: long period, so the "noise" never turns into a repeating tone
let state = 88172645;
const rand = () => {
  state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
  return (state >>> 0) / 4294967296;
};

// --- the simulated phone ------------------------------------------------
const echo = Array.from({ length: 40 }, () => {
  const t = 0.004 + rand() * 0.25;
  return [Math.round(t * FS), (rand() < 0.5 ? -1 : 1) * 0.22 * Math.exp(-t / 0.09)];
});
export function phoneSim(file, noise) {
  const b = readFileSync(file);
  const x = new Float32Array(b.buffer, b.byteOffset, b.length / 4);
  const y = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) {
    let s = x[i];
    for (const [d, g] of echo) if (i >= d) s += g * x[i - d];
    y[i] = s;
  }
  const rc = Math.exp((-2 * Math.PI * 140) / FS); // loses bass below about 140 Hz
  let lp = 0, brown = 0;
  for (let i = 0; i < y.length; i++) {
    lp = rc * lp + (1 - rc) * y[i];
    brown = 0.97 * brown + (rand() - 0.5) * 0.25;
    y[i] = 0.4 * (y[i] - lp) + noise * (0.6 * brown + (rand() - 0.5));
  }
  return y;
}
