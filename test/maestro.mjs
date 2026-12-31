// Scores the engine on real performances where the piano itself recorded which
// keys were struck (MAESTRO, fetched by tools/fetch_maestro.py).
// Every clear moment of 1-4 notes is asked for twice: as played, and with one
// key wrong. Even-numbered recordings are for tuning; odd ones are only for
// checking, so an improvement there is a real one.
// usage: node test/maestro.mjs [--set=tune|check|all] [--engine=path] [-v]
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const dir = join(here, '../datasets/maestro');
const arg = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? d;
const engine = resolve(arg('engine', process.env.ENGINE || join(here, '../app/engine.js')));

export function load(id) {
  const info = JSON.parse(readFileSync(join(dir, `${id}.json`)));
  const b = readFileSync(join(dir, `${id}.s16`)), n = b.length >> 1, fs = info.rate;
  const x = new Float32Array(n);
  let peak = 1, lp = 0, seed = 88172645;
  for (let i = 0; i < n; i++) { x[i] = b.readInt16LE(i * 2); peak = Math.max(peak, Math.abs(x[i])); }
  const k = Math.exp((-2 * Math.PI * 140) / fs); // a phone hears little bass
  for (let i = 0; i < n; i++) {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
    const v = (x[i] / peak) * 0.4;
    lp = k * lp + (1 - k) * v;
    x[i] = v - lp + 0.0006 * ((seed >>> 0) / 4294967296 - 0.5);
  }
  const groups = [];
  for (const [on, , pitch, vel] of info.notes) {
    const g = groups[groups.length - 1];
    if (g && on - g.t < 0.05) { g.notes.push(pitch); g.vel.push(vel); g.end = on; } else groups.push({ t: on, end: on, notes: [pitch], vel: [vel] });
  }
  const moments = groups.filter((g, i) => g.t > 1 && g.t < n / fs - 0.5 && g.notes.length <= 4 && new Set(g.notes).size === g.notes.length
    && g.notes.every((m) => m >= 45 && m <= 88) && (!i || g.t - groups[i - 1].end > 0.2) && (!groups[i + 1] || groups[i + 1].t - g.end > 0.2));
  moments.forEach((g) => { g.next = groups.find((h) => h.t > g.end)?.t ?? 1e9; });
  return { info, x, fs, moments };
}

export function ask({ x, fs, moments }, PianoEngine, wants, again = false) {
  const res = moments.map(() => ({ got: new Set(), done: null, early: false, wrong: null, twice: false }));
  let i = -1, next = 0, after = -1;
  PianoEngine.prime?.(x, fs);
  const e = new PianoEngine(fs, (ev) => {
    // Ask for the same note again straight away: hearing it twice is a double trigger.
    if (i < 0 && after >= 0 && ev.type === 'hit' && ev.strike / fs > moments[after].end + 0.03) res[after].twice = true;
    if (i < 0 || ev.type === 'strike' || ev.type === 'ignored') return;
    const r = res[i], t = moments[i].t;
    if (ev.type === 'hit') {
      ev.notes.forEach((m) => r.got.add(m));
      if (ev.strike / fs < t - 0.04) r.early = true;
      if (ev.done) { r.done = (ev.at / fs - moments[i].end) * 1000; after = i; i = -1; e.setExpected(again ? moments[after].notes : null); }
    } else if (ev.type === 'wrong') r.wrong ||= ev.notes;
  });
  for (let k = 0; k + 128 <= x.length; k += 128) {
    const t = k / fs;
    if (i >= 0 && t > Math.min(moments[i].end + 0.4, moments[i].next - 0.06)) { i = -1; e.setExpected(null); }
    if (after >= 0 && t > Math.min(moments[after].end + 1.5, moments[after].next - 0.06)) { after = -1; if (i < 0) e.setExpected(null); }
    if (next < moments.length && t >= moments[next].t - 0.08) { after = -1; i = next++; e.setExpected(wants[i]); }
    e.process(x.subarray(k, k + 128));
  }
  return res;
}

export function spoiled(moments) {
  let s = 12345;
  return moments.map((g) => {
    for (let tries = 0; tries < 30; tries++) {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      const k = (s >> 8) % g.notes.length, d = [-2, -1, 1, 2, 12, -12][(s >> 16) % 6], m = g.notes[k] + d;
      if (!g.notes.includes(m) && m >= 45 && m <= 88) return g.notes.map((n, j) => (j === k ? m : n));
    }
    return null;
  });
}

const job = arg('job');
if (job) {
  const { PianoEngine, LIMITS } = await import(pathToFileURL(engine));
  if (LIMITS) Object.assign(LIMITS, JSON.parse(arg('limits', '{}')));
  const p = load(job), bad = spoiled(p.moments);
  const right = ask(p, PianoEngine, p.moments.map((g) => g.notes), true);
  const wrong = ask(p, PianoEngine, bad.map((b, i) => b || p.moments[i].notes));
  console.log(JSON.stringify({ id: job, m: p.moments.map((g, i) => ({
    t: g.t, notes: g.notes, vel: g.vel, ok: !!right[i].done && !right[i].early, early: right[i].early, twice: right[i].twice, lag: right[i].done,
    missing: g.notes.filter((n) => !right[i].got.has(n)), red: right[i].wrong, asked: bad[i], fooled: bad[i] ? wrong[i].done !== null : null })) }));
} else if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const set = arg('set', 'tune');
  const jobs = readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort()
    .filter((id) => set === 'all' || (parseInt(id, 10) % 2 === 0) === (set === 'tune'));
  const out = [];
  await Promise.all(Array.from({ length: Math.max(1, availableParallelism() - 2) }, async () => {
    for (let id; (id = jobs.shift());) {
      out.push(JSON.parse(await new Promise((res, rej) => {
        const c = spawn(process.execPath, [fileURLToPath(import.meta.url), `--job=${id}`, `--engine=${engine}`, `--limits=${arg('limits', '{}')}`], { stdio: ['ignore', 'pipe', 'inherit'] });
        let s = ''; c.stdout.on('data', (d) => (s += d));
        c.on('close', (code) => (code ? rej(new Error(`${id} failed`)) : res(s)));
      })));
    }
  }));
  const all = out.flatMap((o) => o.m.map((m) => ({ ...m, id: o.id })));
  const pct = (l, f) => `${((100 * l.filter(f).length) / Math.max(1, l.length)).toFixed(1)}%`.padStart(6);
  const row = (n, l) => {
    const lag = l.filter((m) => m.ok).map((m) => m.lag).sort((a, b) => a - b), w = l.filter((m) => m.fooled !== null);
    console.log(`${n.padEnd(16)} ${String(l.length).padStart(5)} | accepted ${pct(l, (m) => m.ok)} | flagged red ${pct(l, (m) => !m.ok && m.red)} | wrong key accepted ${pct(w, (m) => m.fooled)} | counted twice ${pct(l.filter((m) => m.ok), (m) => m.twice)} | ${lag[lag.length >> 1]?.toFixed(0)} ms, 95th ${lag[Math.floor(lag.length * 0.95)]?.toFixed(0)} ms`);
  };
  console.log(`${set} set, ${out.length} recordings`);
  for (const n of [1, 2, 3, 4]) row(`${n} note${n > 1 ? 's' : ''}`, all.filter((m) => m.notes.length === n));
  row('all', all);
  if (process.argv.includes('-v')) {
    const one = all.filter((m) => m.notes.length === 1);
    for (const [a, b] of [[45, 54], [55, 64], [65, 74], [75, 88]]) row(` single ${a}-${b}`, one.filter((m) => m.notes[0] >= a && m.notes[0] <= b));
    for (const [a, b] of [[1, 39], [40, 59], [60, 127]]) row(` single vel ${a}-${b}`, one.filter((m) => m.vel[0] >= a && m.vel[0] <= b));
    for (const d of [-12, -2, -1, 1, 2, 12]) { const l = all.filter((m) => m.asked && m.asked.some((n, j) => n - m.notes[j] === d)); console.log(`  asked ${d > 0 ? '+' : ''}${d} from what was played: accepted ${pct(l, (m) => m.fooled)} of ${l.length}`); }
  }
}
