// Proves app/net.js gives the same answers as the trained network, and times it.
// usage: node test/net.mjs <dir with in.f32 and out.f32 from train/export.py> [net.bin]
import { readFileSync } from 'node:fs';
import { PianoNet, NOTES } from '../app/net.js';
const f32 = (f) => { const b = readFileSync(f); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); };
const bin = readFileSync(process.argv[3] || new URL('../app/net.bin', import.meta.url));
const net = new PianoNet(bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.length));
const x = f32(process.argv[2] + '/in.f32'), want = f32(process.argv[2] + '/out.f32'), ring = new Float32Array(8192), H = net.heads;
let worst = 0, n = 0; const t0 = performance.now();
for (let k = 0; k + 160 <= x.length; k += 160, n++) {
  for (let i = 0; i < 160; i++) ring[(k + i) & 8191] = x[k + i];
  const o = net.step(ring, 8191, k + 160);
  for (let i = 0; i < NOTES * H; i++) worst = Math.max(worst, Math.abs(o[i] - want[n * NOTES * H + i]));
}
const ms = (performance.now() - t0) / n;
console.log(`largest difference ${worst.toExponential(1)}; ${ms.toFixed(2)} ms per 10 ms step`);
process.exit(worst < 1e-3 ? 0 : 1);
