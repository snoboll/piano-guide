// The network-based engine with its weights loaded, for the test scripts:
// ENGINE=test/neural.mjs node test/chords.mjs   (NET=other.bin to try another)
// The network's output is remembered per recording in NET_CACHE, so trying
// other decision settings is quick.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PianoEngine as Ears, LIMITS } from '../app/ears.js';
import { PianoNet, Resampler, HOP } from '../app/net.js';
const plain = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.length);
const weights = plain(readFileSync(process.env.NET || new URL('../app/net.bin', import.meta.url)));
const mark = createHash('sha1').update(Buffer.from(weights)).digest('hex').slice(0, 12);
const dir = join(process.env.NET_CACHE || join(tmpdir(), 'instrument-net'), mark);
mkdirSync(dir, { recursive: true });
let ready = null, readyFor = null;

export { LIMITS };
export class PianoEngine extends Ears {
  // Call with the whole recording before playing it to an engine.
  static prime(x, fs) {
    if (readyFor === x) return;
    readyFor = x;
    const file = join(dir, createHash('sha1').update(Buffer.from(x.buffer, x.byteOffset, x.byteLength)).update(String(fs)).digest('hex'));
    if (existsSync(file)) { ready = new Float32Array(plain(readFileSync(file))); return; }
    const net = new PianoNet(weights), ring = new Float32Array(8192), out = []; let n = 0;
    new Resampler(fs).push(x, (v) => { ring[n++ & 8191] = v; if (n % HOP === 0) out.push(Float32Array.from(net.step(ring, 8191, n))); });
    ready = new Float32Array(out.length * net.out.length);
    out.forEach((o, i) => ready.set(o, i * net.out.length));
    writeFileSync(`${file}.${process.pid}`, Buffer.from(ready.buffer)); renameSync(`${file}.${process.pid}`, file);
  }
  constructor(fs, onEvent) {
    super(fs, onEvent, weights);
    if (!ready) return;
    const size = this.net.out.length, tape = ready; let i = 0;
    this.net = { heads: this.net.heads, delays: this.net.delays, step: () => tape.subarray(i * size, ++i * size) };
  }
}
