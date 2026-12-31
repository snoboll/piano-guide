// Piano listening engine. Pure signal processing: no browser APIs, so the same
// file runs in the audio thread, on the main thread, and in Node tests.
//
// It answers "did the expected notes just start?" rather than "what is playing?":
//   1. spectral flux finds the key strike
//   2. the spectrum after the strike, minus the spectrum before it, leaves only
//      what is new (so notes still ringing do not count)
//   3. that new sound is explained as a mix of piano-note templates
//   4. the expected notes are compared with whatever else could explain it

const FLUX_N = 1024;
const HOP = 256;
const FFT_N = 8192;
const LOW = 33; // A1
const HIGH = 98; // D7
const NOTES = HIGH - LOW + 1;
const POWER = 0.6; // compresses loud partials so weaker ones still count
const MAX_HZ = 5000;
const HARMONIC_GAPS = new Set([12, 19, 24, 28, 31, 34, 36]);

// Limits tuned on real performances (test/maestro.mjs).
export const LIMITS = {
  base: 0.075, // smallest general jump in sound that counts as a strike
  median: 1.8, // ... plus this much of the usual level of change
  faintBase: 0.02, // a fainter jump may confirm an expected note, nothing else
  faintMedian: 1.2,
  octaveBelow: 0.6, // chords: share of an unasked octave a note must reach
  octaveAbove: 0.3,
  // Chords, per window length: how strong a note must be next to the strongest
  // one, and next to its unasked neighbours. The longer we listen, the less it takes.
  chordOwn: [9, 9, 9, 0.15, 0.15, 0.04, 0.04],
  chordBeside: [9, 9, 9, 1.2, 1.2, 0.8, 0.8],
};

export const midiToHz = (m) => 440 * 2 ** ((m - 69) / 12);

class FFT {
  constructor(n) {
    this.n = n;
    this.re = new Float64Array(n);
    this.im = new Float64Array(n);
    this.cos = new Float64Array(n / 2);
    this.sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / n);
      this.sin[i] = -Math.sin((2 * Math.PI * i) / n);
    }
    this.rev = new Uint32Array(n);
    const bits = Math.log2(n);
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b);
      this.rev[i] = r;
    }
  }
  // Input is written to re/im in natural order; output replaces it.
  run() {
    const { n, re, im, cos, sin, rev } = this;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let size = 2; size <= n; size *= 2) {
      const half = size / 2;
      const step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let k = 0; k < half; k++) {
          const c = cos[k * step], s = sin[k * step];
          const a = i + k, b = a + half;
          const xr = re[b] * c - im[b] * s;
          const xi = re[b] * s + im[b] * c;
          re[b] = re[a] - xr; im[b] = im[a] - xi;
          re[a] += xr; im[a] += xi;
        }
      }
    }
  }
}

function hann(n) {
  const w = new Float64Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / n);
    sum += w[i];
  }
  for (let i = 0; i < n; i++) w[i] /= sum;
  return w;
}

// Magnitude response of a normalised Hann window, x in units of 1/length.
function hannLobe(x) {
  const a = Math.abs(x);
  if (a >= 2) return 0;
  if (a < 1e-6) return 1;
  if (Math.abs(a - 1) < 1e-6) return 0.5;
  return Math.abs(Math.sin(Math.PI * a) / (Math.PI * a) / (1 - a * a));
}

export class PianoEngine {
  constructor(sampleRate, onEvent) {
    this.fs = sampleRate;
    this.onEvent = onEvent;
    this.ring = new Float32Array(1 << 16);
    this.mask = this.ring.length - 1;
    this.total = 0;
    this.nextHop = FLUX_N;

    this.fluxFFT = new FFT(FLUX_N);
    this.fluxWin = hann(FLUX_N);
    this.fluxLo = Math.max(2, Math.round((80 * FLUX_N) / sampleRate));
    this.fluxHi = Math.round((MAX_HZ * FLUX_N) / sampleRate);
    this.noise = new Float64Array(FLUX_N / 2).fill(1e-6);
    this.logHist = Array.from({ length: 4 }, () => new Float64Array(FLUX_N / 2));
    this.fluxHist = [];
    this.hops = 0;
    this.lastOnset = -1e9;
    this.lastFaint = -1e9;
    this.level = 0;

    this.fft = new FFT(FFT_N);
    this.bins = Math.ceil((MAX_HZ * FFT_N) / sampleRate) + 1;
    this.pre = new Float64Array(this.bins);
    this.post = new Float64Array(this.bins);
    this.V = new Float64Array(this.bins);
    this.act = new Float64Array(NOTES);

    // Window lengths tried after a strike, shortest first (about 45 to 170 ms).
    this.lengths = [45, 58, 72, 90, 115, 145, 170].map((ms) =>
      Math.min(FFT_N, Math.round((ms / 1000) * sampleRate)));
    this.windows = this.lengths.map(hann);
    this.templates = new Map();
    this.tuning = 0; // cents
    this.tuningVotes = [];

    this.expected = null; // null = free play
    this.found = new Set();
    this.pending = null; // the strike being analysed
    this.faint = null; // a possible soft strike, analysed on the side
    this.recentLevel = 0;
    this.lastHit = []; // notes that may still be ringing
    this.lastStrike = null; // { onset, notes } of the last real strike
    this.onsetFlux = 0;
  }

  setExpected(notes) {
    this.expected = notes && notes.length ? [...notes] : null;
    this.found.clear();
    this.pending = null;
    this.faint = null;
  }

  process(block) {
    for (let i = 0; i < block.length; i++) {
      this.ring[this.total & this.mask] = block[i];
      this.total++;
      if (this.total === this.nextHop) {
        this.nextHop += HOP;
        this.step();
      }
    }
  }

  step() {
    const jump = this.detectOnset();
    if (jump === 2) {
      this.faint = null;
      if (this.pending) this.finish();
      // The strike is slightly before the moment its energy becomes visible.
      const onset = this.total - 420;
      // Fingers of one chord rarely land together. Strikes this close share a
      // starting point, so notes from the first finger still count as new.
      const joined = this.lastOnsetAt !== undefined && onset - this.lastOnsetAt.onset < 0.13 * this.fs;
      const base = joined && onset - this.lastOnsetAt.base < 0.25 * this.fs ? this.lastOnsetAt.base : onset;
      this.lastOnsetAt = { onset, base };
      this.pending = { onset, base, stage: 0, last: null, tops: [] };
      this.pending.pre = {};
      this.onEvent({ type: 'strike', at: this.pending.onset });
    } else if (jump === 1 && this.expected && !this.pending && !this.faint) {
      const onset = this.total - 420;
      this.lastFaint = this.total;
      this.faint = { onset, base: onset, stage: 0, last: null, tops: [], faint: true };
    }
    const p = this.pending;
    if (p && this.total >= p.onset + this.lengths[p.stage]) {
      this.analyse(p);
      if (this.pending === p && ++p.stage === this.lengths.length) this.finish();
    }
    // If nothing expected turns up in a faint jump, it is dropped in silence.
    const q = this.faint;
    if (q && this.total >= q.onset + this.lengths[q.stage]) {
      this.analyse(q);
      if (this.faint === q && ++q.stage === this.lengths.length) this.faint = null;
    }
  }

  detectOnset() {
    const { fluxFFT: f, fluxWin: w, ring, mask, noise } = this;
    const start = this.total - FLUX_N;
    let energy = 0;
    for (let i = 0; i < FLUX_N; i++) {
      const s = ring[(start + i) & mask];
      f.re[i] = s * w[i];
      f.im[i] = 0;
      if (i >= FLUX_N - HOP) energy += s * s;
    }
    this.level = Math.sqrt(energy / HOP);
    f.run();
    const learning = this.hops < 90; // about half a second
    const cur = this.logHist[this.hops % 4];
    const old = this.logHist[(this.hops + 1) % 4]; // three hops ago
    let flux = 0;
    const next = new Float64Array(FLUX_N / 2);
    for (let k = this.fluxLo; k < this.fluxHi; k++) {
      const m = Math.hypot(f.re[k], f.im[k]);
      const n = noise[k];
      noise[k] = Math.max(2e-7, learning ? n + (m - n) * 0.06
        : n + (m - n) * (m < n ? 0.03 : 0.0002));
      next[k] = Math.log1p(m / (4 * noise[k] + 2e-6));
    }
    if (this.hops > 4) {
      for (let k = this.fluxLo; k < this.fluxHi; k++) {
        const before = Math.max(old[k - 1], old[k], old[k + 1]);
        if (next[k] > before) flux += next[k] - before;
      }
    }
    cur.set(next);
    flux /= this.fluxHi - this.fluxLo;
    this.hops++;
    const sorted = [...this.fluxHist].sort((a, b) => a - b);
    const median = sorted.length ? sorted[sorted.length >> 1] : 0;
    this.fluxHist.push(flux);
    if (this.fluxHist.length > 60) this.fluxHist.shift();
    if (learning) return 0;
    // Wait 70 ms between strikes, unless something far stronger follows: a key
    // being released often knocks just before the next key goes down.
    const since = (this.total - this.lastOnset) / this.fs;
    const hit = flux > LIMITS.base + LIMITS.median * median
      && (since > 0.07 || (since > 0.03 && flux > 2.5 * this.onsetFlux));
    if (hit) {
      this.lastOnset = this.total;
      this.onsetFlux = flux;
    } else if (since < 0.03) this.onsetFlux = Math.max(this.onsetFlux, flux);
    if (hit) return 2;
    const quiet = Math.min(since, (this.total - this.lastFaint) / this.fs);
    return quiet > 0.07 && flux > LIMITS.faintBase + LIMITS.faintMedian * median ? 1 : 0;
  }

  spectrum(end, li, out) {
    const { fft, ring, mask } = this;
    const L = this.lengths[li], w = this.windows[li];
    fft.re.fill(0);
    fft.im.fill(0);
    for (let i = 0; i < L; i++) fft.re[i] = ring[(end - L + i) & mask] * w[i];
    fft.run();
    for (let k = 0; k < out.length; k++) out[k] = Math.hypot(fft.re[k], fft.im[k]);
  }

  // Sparse note templates for one window length, at the piano's own tuning.
  getTemplates(li) {
    if (this.templates.has(li)) return this.templates.get(li);
    const L = this.lengths[li];
    const list = [];
    for (let m = LOW; m <= HIGH; m++) {
      const f0 = midiToHz(m + this.tuning / 100);
      const stretch = 0.00035 * 2 ** ((m - 60) / 14); // strings are not ideal
      const decay = 0.22 + 0.5 * Math.max(0, (m - 40) / 45);
      const map = new Map();
      for (let h = 1; h <= 12; h++) {
        const f = h * f0 * Math.sqrt(1 + stretch * h * h);
        if (f > MAX_HZ * 0.98) break;
        let amp = Math.exp(-decay * (h - 1));
        if (h === 1 && m < 52) amp *= 0.6; // small mics hear low fundamentals weakly
        const centre = (f * FFT_N) / this.fs;
        const reach = (2 * FFT_N) / L;
        for (let k = Math.ceil(centre - reach); k <= centre + reach; k++) {
          if (k < 1 || k >= this.bins) continue;
          const v = (amp * hannLobe(((k - centre) * L) / FFT_N)) ** POWER;
          if (v > 0.01) map.set(k, Math.max(map.get(k) || 0, v));
        }
      }
      const idx = Int32Array.from(map.keys());
      const val = Float64Array.from(map.values());
      let sum = 0;
      for (const v of val) sum += v;
      for (let i = 0; i < val.length; i++) val[i] /= sum;
      list.push({ idx, val });
    }
    this.templates.set(li, list);
    return list;
  }

  analyse(p, keep = 1.2) {
    const li = p.stage, L = this.lengths[li];
    const { pre, post, V, bins, noise } = this;
    this.spectrum(p.onset + L, li, post);
    const chord = this.expected && this.expected.length > 1;
    this.spectrum((chord ? p.base : p.onset) - 400, li, pre);
    const scale = Math.sqrt(FLUX_N / L);
    let mass = 0, peak = 0;
    for (let k = 0; k < bins; k++) {
      const nk = Math.min(this.fluxHi - 1, Math.max(this.fluxLo, Math.round((k * FLUX_N) / FFT_N)));
      const d = post[k] - keep * pre[k] - 2 * noise[nk] * scale;
      V[k] = d > 0 && k > 3 ? d ** POWER : 0;
      mass += V[k];
      if (d > peak) peak = d;
    }
    // 5e-5 is far below the softest key press: a creak or a click in the room.
    if (mass <= 0 || peak < Math.max(5e-5, 0.03 * this.recentLevel)) return;
    p.peak = peak;

    // Explain V as a non-negative mix of templates (multiplicative updates),
    // with a flat component to soak up hammer noise.
    const T = this.getTemplates(li);
    const a = this.act.fill(mass / NOTES);
    let flat = mass * 0.1;
    const model = new Float64Array(bins);
    for (let it = 0; it < 30; it++) {
      model.fill(flat / bins + 1e-12);
      for (let n = 0; n < NOTES; n++) {
        const { idx, val } = T[n], g = a[n];
        if (g > 1e-9 * mass) for (let i = 0; i < idx.length; i++) model[idx[i]] += g * val[i];
      }
      for (let k = 0; k < bins; k++) model[k] = V[k] / model[k];
      for (let n = 0; n < NOTES; n++) {
        const { idx, val } = T[n];
        let s = 0;
        for (let i = 0; i < idx.length; i++) s += val[i] * model[idx[i]];
        a[n] *= s / 1.03;
      }
      let s = 0;
      for (let k = 0; k < bins; k++) s += model[k];
      flat *= s / bins;
    }
    for (let n = 0; n < NOTES; n++) a[n] /= mass;
    p.last = Float64Array.from(a);
    if (keep === 1.2) {
      p.tops.push(a.indexOf(Math.max(...a)) + LOW);
      this.judge(p, li);
    }
  }

  judge(p, li) {
    const a = p.last;
    const get = (m) => (m >= LOW && m <= HIGH ? a[m - LOW] : 0);
    if (!this.expected) return; // free play waits for the full window
    const want = this.expected;
    if (want.length > 1) {
      this.accept(p, this.judgeChord(p, li));
      return;
    }
    const need = want.filter((m) => !this.found.has(m));
    const early = li < 3;
    // Low notes need a longer look before they can be told apart.
    const hits = [];
    for (const m of need) {
      const minLen = Math.min(0.11, 7 / midiToHz(m));
      if (this.lengths[li] / this.fs < minLen) continue;
      const own = get(m);
      // Room noise makes faint jumps too, so those need a firm match.
      const floor = early || p.faint ? 0.16 : 0.06;
      if (own < floor) continue;
      // A faint match is fine as long as nothing unrelated comes close.
      const faint = own < 0.14;
      let ok = true;
      for (let n = LOW; n <= HIGH && ok; n++) {
        if (want.includes(n)) continue;
        const gap = n - m;
        let limit = faint ? 0.5 : 1.2;
        if (HARMONIC_GAPS.has(gap)) limit = 1.6;
        else if (HARMONIC_GAPS.has(-gap)) limit = 0.9;
        if (early) limit *= 0.7;
        if (get(n) > own * limit) ok = false;
      }
      if (ok) hits.push(m);
    }
    this.accept(p, hits);
  }

  // Chords. Evidence is added up over the later, clearer looks, and each note
  // must stand out from the keys beside it: if E was asked for and F was
  // played, F is always the stronger of the two. Limits were set on chords
  // built from real recordings, with fingers of uneven strength.
  judgeChord(p, li) {
    if (LIMITS.chordOwn[li] > 1 || !this.isLoudEnough(p)) return [];
    p.sum ||= new Float64Array(NOTES);
    let top = 0;
    for (let n = 0; n < NOTES; n++) {
      p.sum[n] += p.last[n];
      if (p.sum[n] > top) top = p.sum[n];
    }
    const get = (m) => (m >= LOW && m <= HIGH ? p.sum[m - LOW] / top : 0);
    return this.expected.filter((m) => {
      if (this.found.has(m)) return false;
      const beside = Math.max(...[-2, -1, 1, 2].map((d) => (this.expected.includes(m + d) ? 0 : get(m + d))));
      const free = (n) => (this.expected.includes(n) ? 0 : get(n));
      if (get(m) < LIMITS.octaveBelow * free(m - 12) || get(m) < LIMITS.octaveAbove * free(m + 12)) return false;
      return get(m) >= LIMITS.chordOwn[li] && get(m) >= LIMITS.chordBeside[li] * beside;
    });
  }

  // The chord rule compares notes with each other, so a creak in a silent room
  // would also have a "strongest note". A key press stands out from the room, or
  // is at least comparable with the strikes just before it.
  isLoudEnough(p) {
    if (this.recentLevel && p.peak > 0.15 * this.recentLevel) return true;
    const ms = this.fs / 1000;
    const before = this.loudness(Math.round(p.base - 50 * ms), Math.round(p.base - 10 * ms));
    const after = this.loudness(Math.round(p.onset + 15 * ms), Math.min(this.total, Math.round(p.onset + 80 * ms)));
    return p.peak > 3e-4 && after > 2.5 * before;
  }

  accept(p, hits) {
    const want = this.expected;
    if (hits.length) {
      if (hits.every((m) => this.isEcho(p, m))) {
        this.ignore(p, 'echo', hits);
        return;
      }
      this.markStrike(p, hits);
      for (const m of hits) this.found.add(m);
      this.lastHit = want;
      this.recentLevel = Math.max(this.recentLevel * 0.8, p.peak);
      this.learnTuning(hits);
      p.hit = true;
      const done = this.found.size === want.length;
      this.onEvent({
        type: 'hit', notes: hits, done, strike: p.onset, at: this.total,
      });
      if (done) this.pending = this.faint = null;
    }
  }

  markStrike(p, notes) {
    const last = this.lastStrike;
    const rolled = last && p.onset - last.onset < 0.13 * this.fs;
    this.lastStrike = { onset: p.onset, notes: rolled ? [...last.notes, ...notes] : notes };
  }

  loudness(from, to) {
    let s = 0;
    for (let i = from; i < to; i++) s += this.ring[i & this.mask] ** 2;
    return Math.sqrt(s / (to - from));
  }

  // One key press can swell or beat enough to look like a second strike. The
  // same note cannot really be struck again within 130 ms, and a little later
  // than that a real second strike is clearly louder than what came before it.
  isEcho(p, note) {
    const last = this.lastStrike;
    if (!last) return false;
    // While a wrong note rings on, its overtones must not pass as a soft press of
    // the right one an octave or a fifth away.
    const related = p.faint && last.wrong && last.notes.some((n) => [5, 7, 12, 19, 24].includes(Math.abs(n - note)));
    if (!last.notes.includes(note) && !related) return false;
    const gap = (p.onset - last.onset) / this.fs;
    if (gap < 0.13) return true;
    // A faint jump is weak evidence, so it needs a clearer rise, however late.
    if (p.faint && !related && gap < 0.4) return true;
    if (gap > 0.3 && !p.faint) return false;
    const ms = this.fs / 1000;
    const before = this.loudness(Math.round(p.onset - 50 * ms), Math.round(p.onset - 10 * ms));
    const after = this.loudness(Math.round(p.onset + 15 * ms), Math.min(this.total, Math.round(p.onset + 80 * ms)));
    return after < (p.faint ? 1.5 : 1.2) * before;
  }

  ignore(p, why, notes) {
    if (this.faint === p) { this.faint = null; return; }
    if (this.pending === p) this.pending = null;
    this.onEvent({ type: 'ignored', why, notes, strike: p.onset, at: this.total });
  }

  // Everything heard in the last analysis, strongest first, without the
  // octave ghosts that a single string's overtones produce.
  heard(a) {
    const order = [...a.keys()].sort((x, y) => a[y] - a[x]);
    const top = a[order[0]];
    if (top < 0.07) return [];
    const out = [];
    for (const n of order) {
      if (a[n] < 0.3 * top || a[n] < 0.05 || out.length === 6) break;
      const ghost = out.some((o) => (HARMONIC_GAPS.has(n - o) && a[n] < 0.95 * a[o])
        || (HARMONIC_GAPS.has(o - n) && a[n] < 0.65 * a[o])
        || (Math.abs(o - n) === 1 && a[n] < 0.5 * a[o])
        || (o - n > 12 && a[n] < 0.55 * a[o])); // key and hammer knock
      if (!ghost) out.push(n);
    }
    return out.map((n) => n + LOW);
  }

  finish() {
    const p = this.pending;
    this.pending = null;
    if (!p || !p.last) return;
    const heard = this.heard(p.last);
    if (!p.hit && heard.length) {
      // A released key or its damper: low, dull and much fainter than a strike.
      if (Math.max(...heard) <= 47 && p.peak < 0.25 * this.recentLevel) return this.ignore(p, 'thump', heard);
      if (this.isEcho(p, heard[0])) return this.ignore(p, 'echo', heard);
    }
    if (!this.expected) {
      if (heard.length) {
        this.markStrike(p, heard);
        this.recentLevel = Math.max(this.recentLevel * 0.8, p.peak);
        this.onEvent({ type: 'heard', notes: heard.sort((x, y) => x - y), strike: p.onset, at: this.total });
      }
      return;
    }
    if (p.hit) return;
    const wrong = heard.filter((m) => !this.expected.includes(m));
    if (this.isRepeat(p, wrong)) return;
    // A struck string holds its pitch. A voice slides, so do not blame the player.
    const lead = wrong.length ? p.tops.filter((m) => m === p.tops[p.tops.length - 1]).length : 0;
    if (lead >= Math.min(5, p.tops.length) && p.last[wrong[0] - LOW] > 0.09) {
      this.markStrike(p, wrong);
      this.lastStrike.wrong = true;
      this.recentLevel = Math.max(this.recentLevel * 0.8, p.peak);
      this.onEvent({ type: 'wrong', notes: wrong.slice(0, 3), strike: p.onset, at: this.total });
    } else this.onEvent({ type: 'unsure', strike: p.onset, at: this.total });
  }

  // The same key struck again, softly, while it still rings adds little new
  // sound. If no other note explains the strike, look again with less of the
  // old sound removed.
  isRepeat(p, wrong) {
    const want = this.expected;
    if (!want.every((m) => this.lastHit.includes(m))) return false;
    if (want.some((m) => this.isEcho(p, m))) return false;
    const a = p.last;
    if (wrong.some((n) => a[n - LOW] > 0.12 && !want.some((m) => HARMONIC_GAPS.has(n - m)))) return false;
    p.stage = Math.min(p.stage, this.lengths.length - 1);
    if (this.total < p.onset + this.lengths[p.stage]) p.stage = Math.max(0, p.stage - 1);
    this.analyse(p, 0.6);
    const own = want.map((m) => p.last[m - LOW] || 0);
    const other = Math.max(...[...p.last].filter((_, n) => !want.includes(n + LOW)));
    if (Math.min(...own) < 0.12 || other > 0.6 * Math.min(...own)) return false;
    for (const m of want) this.found.add(m);
    this.markStrike(p, want);
    this.onEvent({ type: 'hit', notes: [...want], done: true, repeat: true, strike: p.onset, at: this.total });
    return true;
  }

  // Pianos drift from concert pitch, usually as a whole. Follow it slowly.
  learnTuning(notes) {
    for (const m of notes) {
      if (m < 55 || m > 84) continue;
      const guess = midiToHz(m + this.tuning / 100);
      const c = (guess * FFT_N) / this.fs;
      const span = c * 0.028;
      let best = 0;
      for (let k = Math.floor(c - span); k <= Math.ceil(c + span); k++) {
        if (this.V[k] > this.V[best]) best = k;
      }
      if (!best || !(this.V[best] > this.V[best - 1] && this.V[best] >= this.V[best + 1])) continue;
      const [l, o, r] = [this.V[best - 1], this.V[best], this.V[best + 1]];
      const f = ((best + (0.5 * (l - r)) / (l - 2 * o + r)) * this.fs) / FFT_N;
      this.tuningVotes.push(this.tuning + 1200 * Math.log2(f / guess));
      if (this.tuningVotes.length > 15) this.tuningVotes.shift();
    }
    if (this.tuningVotes.length < 5) return;
    const s = [...this.tuningVotes].sort((x, y) => x - y);
    const t = Math.max(-45, Math.min(45, s[s.length >> 1]));
    if (Math.abs(t - this.tuning) > 4) {
      this.tuning = t;
      this.templates.clear();
    }
  }
}
