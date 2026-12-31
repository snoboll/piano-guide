// EXPERIMENT, NOT RELIABLE YET: about 5 differences per 30 notes on takes the
// live engine gets fully right, so do not use it to correct the engine.
//
// A second, slower opinion on what was played, from the sound alone. It never
// sees what the app asked for or decided. Unlike the live engine it can look
// ahead, so it studies each strike for up to 0.4 s, and it works differently:
// it finds loudness jumps, then peels one harmonic series at a time off the
// spectrum. Where the two disagree is where to look for engine mistakes.
const hz = (m) => 440 * 2 ** ((m - 69) / 12);

function tone(x, from, len, f, fs) {
  let re = 0, im = 0, sum = 0;
  const w = (2 * Math.PI * f) / fs;
  for (let j = 0; j < len; j++) {
    const g = 0.5 - 0.5 * Math.cos((2 * Math.PI * (j + 0.5)) / len);
    const v = (x[from + j] || 0) * g;
    re += v * Math.cos(w * j); im += v * Math.sin(w * j); sum += g;
  }
  return Math.hypot(re, im) / sum;
}

// Strikes: moments when the level jumps well above the quietest point just before.
export function findStrikes(x, fs) {
  const hop = Math.round(0.005 * fs), env = [];
  let lp = 0;
  const k = Math.exp((-2 * Math.PI * 150) / fs); // key and pedal knocks sit below this
  for (let i = 0, s = 0; i < x.length; i++) {
    lp = k * lp + (1 - k) * x[i];
    s += (x[i] - lp) ** 2;
    if ((i + 1) % hop === 0) { env.push(10 * Math.log10(s / hop + 1e-12)); s = 0; }
  }
  const floor = [...env].sort((a, b) => a - b)[Math.floor(env.length * 0.05)];
  const loud = [...env].sort((a, b) => b - a)[Math.floor(env.length * 0.05)];
  const out = [];
  for (let i = 4; i < env.length - 8; i++) {
    const before = Math.min(...env.slice(Math.max(0, i - 8), i));
    const after = Math.max(...env.slice(i, i + 6));
    if (after - before > 6 && env[i] - env[i - 1] > 2 && after > floor + 12 && after > loud - 26) {
      if (!out.length || i * 0.005 - out[out.length - 1] > 0.09) out.push(i * 0.005);
    }
  }
  return out;
}

export function listen(x, fs, { whiteKeysOnly = false, keep = 0.5, floor = 0.45, faint = 0.12 } = {}) {
  const strikes = findStrikes(x, fs);
  const all = strikes.map((t, i) => {
    const room = (strikes[i + 1] ?? x.length / fs) - t;
    const len = Math.round(Math.min(0.4, Math.max(0.12, room - 0.02)) * fs);
    const at = Math.round((t + 0.005) * fs), preLen = Math.min(len, Math.round(0.2 * fs));
    // New sound at every semitone, sampled finely enough to follow detuning.
    const grid = new Float64Array(12 * 6 + 1 + 30); // from C2 (36) up to about 5 kHz
    for (let n = 0; n < grid.length; n++) {
      for (const cents of [-25, 0, 25]) {
        const f = hz(36 + n + cents / 100);
        if (f > 5000) break;
        const v = tone(x, at, len, f, fs) - keep * tone(x, Math.max(0, at - preLen - Math.round(0.02 * fs)), preLen, f, fs);
        if (v > grid[n]) grid[n] = v;
      }
    }
    const steps = [0, 12, 19, 24, 28, 31];
    const notes = [];
    let first = 0;
    for (let turn = 0; turn < 6; turn++) {
      let best = -1, score = 0;
      for (let n = 9; n <= 60; n++) { // A2 to C7
        if (whiteKeysOnly && [1, 3, 6, 8, 10].includes(n % 12)) continue;
        if (grid[n] < Math.max(grid[n - 1], grid[n + 1])) continue; // must be a peak
        const s = grid[n] + 0.35 * (grid[n + 12] || 0) + 0.15 * (grid[n + 19] || 0);
        if (s > score) { score = s; best = n; }
      }
      if (best < 0) break;
      if (!turn) first = grid[best];
      if (grid[best] < floor * first) break;
      notes.push(best + 36);
      const base = grid[best];
      // Take this note's own overtones out before looking for another.
      steps.forEach((h, k) => {
        const take = k ? base * [0, 0.55, 0.3, 0.2, 0.14, 0.12][k] : Infinity;
        for (const d of [-1, 0, 1]) if (grid[best + h + d] !== undefined) grid[best + h + d] = Math.max(0, grid[best + h + d] - (d ? take * 0.5 : take));
      });
    }
    return { t, notes: notes.sort((a, b) => a - b), level: first };
  });
  // Knocks from keys coming up have no clear pitch and are far fainter than notes.
  const usual = all.map((s) => s.level).sort((a, b) => a - b)[Math.floor(all.length * 0.6)];
  return all.filter((s) => s.level > faint * usual);
}
