// Runs the trained listening network (train/net.py) one 10 ms step at a time.
// Weights come from app/net.bin, written by train/export.py.
// Layout everywhere: position (note or bin) first, then channel.
const SR = 16000, HOP = 160;
export const LOW = 33, NOTES = 64;
const ROWS = NOTES * 3 + 2; // bins kept after the first layer, fed to the stride-3 layer

function fftPlan(n) {
  const rev = new Uint32Array(n), cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
  const bits = Math.log2(n);
  for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b); rev[i] = r; }
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / n); sin[i] = -Math.sin((2 * Math.PI * i) / n); }
  const re = new Float64Array(n), im = new Float64Array(n);
  return { re, im, run() {
    for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let s = 2; s <= n; s <<= 1) {
      const h = s >> 1, step = n / s;
      for (let i = 0; i < n; i += s) for (let k = 0, t = 0; k < h; k++, t += step) {
        const a = i + k, b = a + h, xr = re[b] * cos[t] - im[b] * sin[t], xi = re[b] * sin[t] + im[b] * cos[t];
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
      }
    }
  } };
}

export class PianoNet {
  constructor(buffer) {
    const size = new DataView(buffer).getUint32(0, true);
    const head = JSON.parse(String.fromCharCode(...new Uint8Array(buffer, 4, size)));
    this.w = {};
    for (const [name, [at, len]] of Object.entries(head.tensors)) this.w[name] = new Float32Array(buffer.slice(at, at + len * 4));
    Object.assign(this, { shifts: head.shifts, delays: head.delays, ch1: head.ch1, ch: head.ch, heads: head.delays.length + 1 });
    const { ch1, ch } = this;
    this.wins = head.wins.map(([n], k) => ({ n, w: this.w[`w${k}`], from: this.w[`from${k}`], count: this.w[`count${k}`], val: this.w[`val${k}`], fft: fftPlan(n), mag: new Float32Array(n / 2 + 1), out: new Float32Array(head.grid) }));
    this.grid = head.grid;
    this.inCh = this.wins.length * this.shifts.length;
    this.span = NOTES * 3 + 4;
    this.ins = [0, 1, 2].map(() => new Float32Array(this.span * this.inCh));
    this.a = new Float32Array((NOTES * 3) * ch1);
    this.x = new Float32Array(NOTES * ch);
    this.dil = [1, 2, 4, 8];
    this.hist = this.dil.map((d) => Array.from({ length: 2 * d + 1 }, () => new Float32Array(NOTES * ch)));
    this.y = new Float32Array(NOTES * ch);
    this.acc = new Float32Array(Math.max(ch, ch1));
    this.h = new Float32Array(NOTES * ch);
    this.gate = new Float32Array(ch * 3);
    this.out = new Float32Array(NOTES * this.heads);
    this.t = 0;
    this.quiet();
  }

  // Start as if the room had been silent for ever, like the padding in training.
  quiet() { for (const b of this.ins) b.fill(0); }

  // audio: ring buffer at 16 kHz; end: samples written so far
  step(ring, mask, end) {
    const { w, ch1, ch, span, inCh, shifts, wins, grid } = this;
    for (const s of wins) {
      const { fft, n } = s;
      for (let i = 0; i < n; i++) { fft.re[i] = ring[(end - n + i) & mask] * s.w[i]; fft.im[i] = 0; }
      fft.run();
      for (let k = 0; k <= n / 2; k++) s.mag[k] = Math.sqrt(fft.re[k] * fft.re[k] + fft.im[k] * fft.im[k]);
      for (let i = 0, p = 0; i < grid; i++) {
        let v = 0;
        for (let k = s.from[i], e = k + s.count[i]; k < e; k++) v += s.mag[k] * s.val[p++];
        s.out[i] = Math.log10(v + 1e-5) / 2 + 2;
      }
    }
    const now = this.ins[this.t % 3];
    for (let i = 0; i < span; i++) for (let j = 0, c = i * inCh; j < shifts.length; j++) {
      const g = i + shifts[j] - 2;
      for (let k = 0; k < wins.length; k++) now[c++] = g >= 0 && g < grid ? wins[k].out[g] : 0;
    }
    // first layer: 3 steps x 5 bins
    const rows = NOTES * 3, { a, acc } = this;
    for (let i = 0; i < rows; i++) {
      for (let c = 0; c < ch1; c++) acc[c] = w.c1b[c];
      for (let t = 0; t < 3; t++) {
        const src = this.ins[(this.t + 1 + t) % 3];
        this.mac(w.c1w, t * 5 * inCh * ch1, src, i * inCh, 5 * inCh, acc, ch1);
      }
      for (let c = 0, o = i * ch1; c < ch1; c++) a[o + c] = acc[c] > 0 ? acc[c] : 0;
    }
    // second layer: three bins become one note
    let x = this.x;
    for (let n = 0; n < NOTES; n++) {
      for (let c = 0; c < ch; c++) acc[c] = w.c2b[c];
      this.mac(w.c2w, 0, a, n * 3 * ch1, 3 * ch1, acc, ch);
      for (let c = 0, o = n * ch; c < ch; c++) x[o + c] = acc[c] > 0 ? acc[c] : 0;
    }
    const { y } = this;
    for (let k = 0; k < 4; k++) {
      const d = this.dil[k], H = this.hist[k], L = H.length, tw = w[`tm${k}w`], fw = w[`far${k}w`], bb = w[`dep${k}b`];
      H[this.t % L].set(x);
      const x0 = H[(this.t + 1) % L], x1 = H[(this.t + 1 + d) % L];
      for (let n = 0; n < NOTES; n++) {
        const o = n * ch;
        for (let c = 0; c < ch; c++) acc[c] = bb[c] + x0[o + c] * tw[c] + x1[o + c] * tw[ch + c] + x[o + c] * tw[2 * ch + c];
        for (let j = Math.max(0, 12 - n), e = Math.min(25, NOTES + 12 - n); j < e; j++) {
          const p = (n + j - 12) * ch, q = j * ch;
          for (let c = 0; c < ch; c++) acc[c] += x[p + c] * fw[q + c];
        }
        for (let c = 0; c < ch; c++) y[o + c] = acc[c];
      }
      const ww = w[`fr${k}w`], b = w[`fr${k}b`], res = this.a2 ||= new Float32Array(NOTES * ch);
      for (let n = 0; n < NOTES; n++) {
        for (let c = 0; c < ch; c++) acc[c] = b[c];
        const j0 = Math.max(0, 2 - n), j1 = Math.min(5, NOTES + 2 - n);
        this.mac(ww, j0 * ch * ch, y, (n + j0 - 2) * ch, (j1 - j0) * ch, acc, ch);
        for (let c = 0, o = n * ch; c < ch; c++) res[o + c] = acc[c] > 0 ? acc[c] : 0;
      }
      for (let i = 0; i < x.length; i++) x[i] += res[i];
    }
    // a small memory per note, then the answers
    const { h, gate, out, heads } = this;
    for (let n = 0; n < NOTES; n++) {
      const o = n * ch;
      gate.set(w.gb);
      this.mac(w.gi, 0, x, o, ch, gate, 3 * ch);
      const reset = this.r ||= new Float32Array(ch), hid = this.hh ||= new Float32Array(3 * ch);
      hid.set(w.ghb);
      this.mac(w.gh, 0, h, o, ch, hid, 3 * ch);
      for (let c = 0; c < ch; c++) reset[c] = 1 / (1 + Math.exp(-(gate[c] + hid[c])));
      for (let c = 0; c < ch; c++) {
        const z = 1 / (1 + Math.exp(-(gate[ch + c] + hid[ch + c])));
        h[o + c] = (1 - z) * Math.tanh(gate[2 * ch + c] + reset[c] * hid[2 * ch + c]) + z * h[o + c];
      }
      for (let k = 0; k < heads; k++) {
        let v = w.ob[k];
        for (let c = 0; c < ch; c++) v += w.ow[k * 2 * ch + c] * x[o + c] + w.ow[k * 2 * ch + ch + c] * h[o + c];
        out[n * heads + k] = 1 / (1 + Math.exp(-v));
      }
    }
    this.t++;
    return out;
  }

  // acc += weights · src, weights stored input-major; four inputs at a time
  mac(wt, at, src, from, len, acc, n) {
    let i = 0;
    for (; i + 4 <= len; i += 4, at += 4 * n) {
      const s0 = src[from + i], s1 = src[from + i + 1], s2 = src[from + i + 2], s3 = src[from + i + 3];
      if (s0 === 0 && s1 === 0 && s2 === 0 && s3 === 0) continue;
      const b = at + n, c = b + n, d = c + n;
      for (let o = 0; o < n; o++) acc[o] += s0 * wt[at + o] + s1 * wt[b + o] + s2 * wt[c + o] + s3 * wt[d + o];
    }
    for (; i < len; i++, at += n) { const s = src[from + i]; if (s !== 0) for (let o = 0; o < n; o++) acc[o] += s * wt[at + o]; }
  }
}

// Turns the microphone's 44.1 or 48 kHz into 16 kHz, a few samples at a time.
export class Resampler {
  constructor(from) {
    this.step = from / SR;
    this.half = Math.ceil(16 * this.step);
    this.buf = new Float32Array(1 << 14);
    this.mask = this.buf.length - 1;
    this.n = 0; // input samples so far
    this.next = this.half; // input position of the next output sample
    this.parts = 256;
    const cut = 0.94 / this.step, L = 2 * this.half + 1;
    this.table = new Float32Array((this.parts + 1) * L);
    for (let p = 0; p <= this.parts; p++) {
      let s = 0;
      for (let i = 0; i < L; i++) {
        const x = i - this.half - p / this.parts, u = x / (this.half + 1);
        const v = Math.abs(u) >= 1 ? 0 : (x === 0 ? cut : Math.sin(Math.PI * cut * x) / (Math.PI * x)) * (0.5 + 0.5 * Math.cos(Math.PI * u));
        this.table[p * L + i] = v; s += v;
      }
      for (let i = 0; i < L; i++) this.table[p * L + i] /= s;
    }
  }
  push(block, emit) {
    const { buf, mask, half, table, parts } = this, L = 2 * half + 1;
    for (let i = 0; i < block.length; i++) {
      buf[this.n++ & mask] = block[i];
      while (this.next + half + 1 <= this.n) {
        const c = Math.floor(this.next), p = Math.round((this.next - c) * parts) * L;
        let v = 0;
        for (let j = 0; j < L; j++) v += buf[(c - half + j) & mask] * table[p + j];
        emit(v);
        this.next += this.step;
      }
    }
  }
}
export { SR, HOP };
