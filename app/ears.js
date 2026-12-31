// Decides what was played from the network's running estimates (app/net.js).
// Same events as the older rule-based engine in engine.js, which stays as the
// fallback for devices too slow for the network.
import { PianoNet, Resampler, LOW, NOTES, HOP, SR } from './net.js';

// How sure the network must be, from 0 to 1. The fast answer comes about 30 ms
// after a strike and the sure one about 60 ms. Tuned with test/ears.mjs.
export const LIMITS = {
  fast: 0.8, // expected note, fast answer
  sure: 0.3, // expected note, sure answer
  rest_of_chord: 0.15, // ... once another note of the same chord has been heard
  wrong: 0.7, // a note nobody asked for
  extra: 0.9, // ... in the same strike as a right one
  free: 0.5, // free play
  freeFast: 0.9, // free play, fast answer
  octave: 0.8, // free play: a key an octave or so from one just struck
  rise: 1, // dB the room must get louder for a note nobody asked for...
  near: 10, // ... unless it is about as loud as recent strikes
  below: 24, // dB under recent strikes where such notes stop counting
  rest: 8, // steps before the same key can count again
};

export class PianoEngine {
  constructor(sampleRate, onEvent, weights) {
    this.fs = sampleRate;
    this.onEvent = onEvent;
    this.net = new PianoNet(weights);
    this.total = 0;
    this.level = 0;
    this.energy = 0;
    this.ring = new Float32Array(8192);
    this.n16 = 0;
    this.sampler = new Resampler(sampleRate);
    this.loud = new Float32Array(16).fill(-100); // dB of the last steps
    this.recent = -100;
    this.emit = (v) => {
      this.energy += v * v;
      this.ring[this.n16++ & 8191] = v;
      if (this.n16 % HOP === 0) {
        this.loud[this.steps & 15] = 10 * Math.log10(this.energy / HOP + 1e-10);
        this.energy = 0;
        this.step();
      }
    };
    this.steps = 0;
    this.last = new Int32Array(NOTES).fill(-1000); // step each key was last struck
    this.armed = new Uint8Array(NOTES).fill(1);
    this.expected = null;
    this.found = new Set();
    this.lastHit = -1000;
  }

  setExpected(notes) {
    this.expected = notes && notes.length ? [...notes] : null;
    this.found.clear();
  }

  process(block) {
    let s = 0;
    for (let i = 0; i < block.length; i++) s += block[i] * block[i];
    this.level = Math.max(Math.sqrt(s / block.length), this.level * 0.97);
    this.total += block.length;
    this.sampler.push(block, this.emit);
  }

  // Samples at the microphone's rate, `ago` steps before now.
  when(ago) { return Math.max(0, Math.round(((this.n16 - ago * HOP) * this.fs) / SR)); }

  strike(n, ago) {
    this.last[n] = this.steps - ago;
    this.armed[n] = 0;
  }

  step() {
    const p = this.net.step(this.ring, 8191, this.n16), H = this.net.heads;
    const [d0, d1] = this.net.delays;
    this.steps++;
    if (this.steps < 40) return; // the first half second has no history yet
    const want = this.expected, hits = [], wrong = [];
    const partly = this.found.size && this.steps - this.lastHit < 20;
    const sureLimit = partly ? LIMITS.rest_of_chord : LIMITS.sure;
    const real = this.gotLouder(d1), realFast = !want && this.gotLouder(d0);
    this.recent -= 0.02;
    for (let n = 0; n < NOTES; n++) {
      const quick = p[n * H], sure = p[n * H + 1], m = n + LOW;
      const asked = want && want.includes(m);
      const limit = asked ? sureLimit : want ? LIMITS.wrong : LIMITS.free;
      if (!this.armed[n]) {
        // One press is one bump in the estimate: wait for it to pass.
        if (quick < 0.5 * LIMITS.fast && sure < 0.6 * limit && this.steps - this.last[n] >= this.rest()) this.armed[n] = 1;
        else continue;
      }
      if (asked && !this.found.has(m)) {
        if (sure > sureLimit) { this.strike(n, d1); hits.push([m, d1]); } else if (quick > LIMITS.fast) { this.strike(n, d0); hits.push([m, d0]); }
      } else if (!want && this.isOvertone(n, p, H)) {
        if (sure > LIMITS.octave && real) { this.strike(n, d1); wrong.push([m, d1, sure]); }
      } else if (sure > limit && real) { this.strike(n, d1); wrong.push([m, d1, sure]); } else if (realFast && quick > LIMITS.freeFast) { this.strike(n, d0); wrong.push([m, d0, quick]); }
    }
    if (!want) {
      // Free play: show each key at once. The app groups them into chords.
      if (!wrong.length) return;
      this.recent = Math.max(this.recent, ...this.loud);
      this.onEvent({ type: 'heard', notes: wrong.map((w) => w[0]), strike: this.when(Math.max(...wrong.map((w) => w[1]))), at: this.total });
      return;
    }
    if (hits.length) {
      this.recent = Math.max(this.recent, ...this.loud);
      for (const [m] of hits) this.found.add(m);
      this.lastHit = this.steps;
      const done = this.found.size === want.length;
      this.onEvent({ type: 'hit', notes: hits.map((h) => h[0]), done, strike: this.when(Math.max(...hits.map((h) => h[1]))), at: this.total });
      if (done) return;
    }
    // A note struck together with the right one must be very clear to count.
    const near = this.steps - this.lastHit < 12;
    const sureWrong = wrong.filter((w) => w[2] > (near ? LIMITS.extra : LIMITS.wrong) && !want.includes(w[0]));
    if (sureWrong.length) this.onEvent({ type: 'wrong', notes: sureWrong.map((w) => w[0]).slice(0, 3), strike: this.when(d1), at: this.total });
  }

  rest() { return LIMITS.rest; }

  // A string's overtones can pass for a second key one or two octaves (or an
  // octave and a fifth) away from one struck at the same moment.
  isOvertone(n, p, H) {
    const strength = (k) => Math.max(p[k * H], p[k * H + 1]);
    for (const d of [-24, -19, -12, 12, 19, 24]) {
      const k = n + d;
      if (k < 0 || k >= NOTES) continue;
      if (this.steps - this.last[k] < 14 || strength(k) > strength(n)) return true;
    }
    return false;
  }

  // Letting go of a chord can look like a note, but nothing gets louder.
  gotLouder(ago) {
    const at = (k) => this.loud[(this.steps - 1 - k) & 15];
    let after = -100, before = -100;
    for (let k = 0; k <= ago + 1; k++) after = Math.max(after, at(k));
    for (let k = ago + 3; k <= ago + 7; k++) before = Math.max(before, at(k));
    if (after < this.recent - LIMITS.below) return false;
    return after >= before + LIMITS.rise || after > this.recent - LIMITS.near;
  }
}
