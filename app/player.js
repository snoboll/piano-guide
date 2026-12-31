// A small built-in piano, so the app can play a song itself. Every tone is
// worked out here; there are no sound files to load.

// One key as samples: fading partials, slightly stretched as on real strings.
export function tone(key, rate) {
  const f0 = 440 * 2 ** ((key - 69) / 12), fade = 1.5 * 2 ** ((60 - key) / 20); // seconds to fall to a third
  const out = new Float32Array(Math.ceil(rate * Math.min(5, Math.max(1, fade * 3.2)))), n = out.length;
  const stretch = 0.0003 * 2 ** ((key - 60) / 12), dull = 1.1 + Math.max(0, key - 60) / 40;
  for (let k = 1; k <= 18; k++) {
    const f = f0 * k * Math.sqrt(1 + stretch * k * k);
    if (f > Math.min(9000, rate * 0.45)) break;
    const loud = (Math.abs(Math.sin(Math.PI * k / 7.3)) + 0.08) / k ** dull;
    // Two strings a hair apart, one of them ringing longer.
    for (const [cents, part, lasts] of [[-0.6, 0.65, 0.6], [0.6, 0.35, 1.5]]) {
      const w = 2 * Math.PI * f * 2 ** (cents / 1200) / rate, r = Math.exp(-(1 + 0.22 * (k - 1)) / (fade * lasts * rate));
      const a = 2 * r * Math.cos(w), b = r * r;
      let y1 = 0, y2 = -loud * part * Math.sin(w) / r; // y[n] = loud * r^n * sin(w n)
      for (let i = 0; i < n; i++) { out[i] += y1; const y = a * y1 - b * y2; y2 = y1; y1 = y; }
    }
  }
  let peak = 0, seed = key * 7919, soft = 0;
  for (const x of out) peak = Math.max(peak, Math.abs(x));
  for (let i = 0; i < n; i++) out[i] /= peak;
  // The knock of the hammer.
  for (let i = 0; i < rate * 0.03; i++) { seed = (seed * 16807) % 2147483647; soft += (seed / 1073741823.5 - 1 - soft) * 0.15; out[i] += soft * 0.12 * Math.exp(-i / (rate * 0.006)); }
  const start = rate * 0.002, end = rate * 0.08;
  for (let i = 0; i < start; i++) out[i] *= i / start;
  for (let i = 0; i < end; i++) out[n - 1 - i] *= i / end;
  return out;
}

export class Piano {
  constructor() {
    // Without this an iPhone on silent stays quiet.
    try { navigator.audioSession.type = 'playback'; } catch { /* only Safari has it */ }
    this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    this.out = this.ctx.createGain();
    this.out.gain.value = 0.5;
    const limit = this.ctx.createDynamicsCompressor();
    limit.threshold.value = -12; limit.ratio.value = 8; limit.attack.value = 0.002; limit.release.value = 0.15;
    this.out.connect(limit).connect(this.ctx.destination);
    this.tones = new Map();
    this.ringing = new Map();
    this.ctx.resume();
  }
  // Work the sounds out before they are needed: a few now, the rest one at a
  // time through prepareNext, so a phone does not freeze.
  prepare(keys, now = 8) {
    this.todo = [...new Set(keys)];
    for (let i = 0; i < now; i++) this.prepareNext();
  }
  prepareNext() { if (this.todo?.length) this.tone(this.todo.shift()); }
  tone(key) {
    if (!this.tones.has(key)) {
      const data = tone(key, this.ctx.sampleRate), b = this.ctx.createBuffer(1, data.length, this.ctx.sampleRate);
      b.getChannelData(0).set(data);
      this.tones.set(key, b);
    }
    return this.tones.get(key);
  }
  // Times are on this.ctx.currentTime.
  play(key, at, seconds, loud = 1) {
    at = Math.max(at, this.ctx.currentTime);
    const s = this.ctx.createBufferSource(), v = this.ctx.createGain();
    s.buffer = this.tone(key);
    v.gain.setValueAtTime(loud, at);
    v.gain.setTargetAtTime(0, at + Math.max(0.05, seconds), 0.07);
    s.connect(v).connect(this.out);
    s.start(at);
    s.stop(at + seconds + 0.6);
    const before = this.ringing.get(key); // the same key struck again
    if (before && before.until > at) { before.v.gain.cancelScheduledValues(at); before.v.gain.setTargetAtTime(0, at, 0.01); }
    this.ringing.set(key, { v, until: at + seconds + 0.6 });
  }
  close() {
    const { ctx } = this;
    this.out.gain.setTargetAtTime(0, ctx.currentTime, 0.03); // no click
    try { navigator.audioSession.type = 'auto'; } catch { /* only Safari has it */ }
    setTimeout(() => ctx.close().catch(() => {}), 150);
  }
}
