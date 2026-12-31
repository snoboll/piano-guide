// Checks the built-in piano: pitch, level, no clicks at the ends, and speed.
import { tone } from '../app/player.js';
const rate = 48000; let bad = 0, ms = 0;
const power = (d, f, a, n) => { let re = 0, im = 0; for (let i = 0; i < n; i++) { const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n), t = 2 * Math.PI * f * i / rate; re += d[a + i] * w * Math.cos(t); im += d[a + i] * w * Math.sin(t); } return Math.hypot(re, im); };
for (let m = 21; m <= 108; m++) {
  const t = performance.now(), d = tone(m, rate); ms += performance.now() - t;
  const peak = d.reduce((a, x) => Math.max(a, Math.abs(x)), 0), f = 440 * 2 ** ((m - 69) / 12);
  let best = 0, at = 0; for (let c = -60; c <= 60; c += 2) { const p = power(d, f * 2 ** (c / 1200), 2400, 24000); if (p > best) { best = p; at = c; } }
  const ok = !d.some(Number.isNaN) && peak <= 1.15 && peak > 0.7 && Math.abs(at) <= 6 && Math.abs(d[0]) < 0.01 && Math.abs(d.at(-1)) < 0.01;
  if (!ok) { bad++; console.log('FAIL', m, { peak, cents: at, first: d[0], last: d.at(-1) }); }
}
console.log(`88 keys, ${bad} failed, ${(ms / 88).toFixed(1)} ms each`);
process.exit(bad ? 1 : 0);
