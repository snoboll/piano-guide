// Free play on real recordings: with nothing expected, does the app show
// exactly the keys that were pressed, once each?
// Uses the player's own correct takes and any "Yes, it heard everything" note
// list, plus clear moments from MAESTRO (tuning half, or --set=check).
import { execFileSync, spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { load } from './maestro.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const arg = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? d;
const engine = resolve(arg('engine', process.env.ENGINE || join(here, '../app/engine.js')));
const verbose = process.argv.includes('-v');

async function listen(x, fs) {
  const { PianoEngine, LIMITS } = await import(engine);
  Object.assign(LIMITS || {}, JSON.parse(process.env.LIMITS || '{}'));
  const heard = [];
  PianoEngine.prime?.(x, fs);
  const e = new PianoEngine(fs, (ev) => { if (ev.type === 'heard') heard.push({ t: ev.strike / fs, notes: ev.notes, lag: ((ev.at - ev.strike) / fs) * 1000 }); });
  for (let k = 0; k + 128 <= x.length; k += 128) e.process(x.subarray(k, k + 128));
  const out = []; // keys struck within 80 ms are one chord, as in the app
  for (const h of heard) {
    const l = out[out.length - 1];
    if (l && h.t - l.t < 0.08) { l.notes = [...new Set([...l.notes, ...h.notes])]; l.lags.push(h.lag); } else out.push({ t: h.t, notes: [...h.notes], lags: [h.lag] });
  }
  return out;
}
// Line up what was shown with what was pressed, in order.
function align(shown, played) {
  const cost = (a, b) => { const s = new Set(b); const same = a.filter((n) => s.has(n)).length; return same ? (a.length + b.length - 2 * same) / (a.length + b.length) : 1.2; };
  const n = shown.length, m = played.length, d = Array.from({ length: n + 1 }, (_, i) => Array(m + 1).fill(i));
  for (let j = 0; j <= m; j++) d[0][j] = j;
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost(shown[i - 1].notes, played[j - 1]));
  const out = []; let i = n, j = m;
  while (i || j) {
    if (i && j && Math.abs(d[i][j] - d[i - 1][j - 1] - cost(shown[i - 1].notes, played[j - 1])) < 1e-9) out.push([shown[--i], played[--j]]);
    else if (i && Math.abs(d[i][j] - d[i - 1][j] - 1) < 1e-9) out.push([shown[--i], null]);
    else out.push([null, played[--j]]);
  }
  return out.reverse();
}
const count = (pairs) => {
  const r = { presses: 0, exact: 0, keys: 0, found: 0, ghosts: 0, extra: 0, lags: [], detail: [] };
  for (const [s, p] of pairs) {
    if (p) { r.presses++; r.keys += p.length; }
    if (s) r.lags.push(...s.lags);
    const got = s ? s.notes : [], want = p || [];
    r.found += want.filter((n) => got.includes(n)).length;
    r.ghosts += got.filter((n) => !want.includes(n)).length;
    if (!p) r.extra++;
    else if (s && got.length === want.length && want.every((n) => got.includes(n))) { r.exact++; continue; }
    r.detail.push(`${s ? s.t.toFixed(2) : '  - '} pressed ${want.join('+') || '-'} shown ${got.join('+') || '-'}`);
  }
  return r;
};

const job = arg('part');
if (job) {
  let r;
  if (job.endsWith('.zip')) {
    const get = (n) => execFileSync('unzip', ['-p', job, n], { maxBuffer: 3e8 });
    const info = JSON.parse(get('take.json')), b = get('audio.wav');
    const x = Float32Array.from({ length: (b.length - 44) >> 1 }, (_, i) => b.readInt16LE(44 + 2 * i) / 32767);
    r = count(align(await listen(x, info.sampleRate), info.steps));
  } else {
    // Only judge around clear moments; elsewhere the music is too dense.
    const p = load(job), shown = await listen(p.x, p.fs);
    r = count(p.moments.flatMap((g) => {
      const l = shown.filter((s) => s.t > g.t - 0.05 && s.t < Math.min(g.end + 1, g.next - 0.05));
      const i = l.findIndex((s) => s.notes.some((n) => g.notes.includes(n)));
      const main = i < 0 ? 0 : i;
      return l.length ? l.map((s, k) => [s, k === main ? g.notes : null]) : [[null, g.notes]];
    }));
  }
  console.log(JSON.stringify(r));
} else if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const rec = join(here, '../recordings'), set = arg('set', 'tune');
  const takes = readdirSync(rec).filter((f) => /^piano-(ode|chords|five).*-right-.*\.zip$/.test(f)).sort();
  const songs = readdirSync(join(here, '../datasets/maestro')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).filter((id) => (parseInt(id, 10) % 2 === 0) === (set === 'tune'));
  const jobs = [...takes.map((f) => join(rec, f)), ...songs], all = {};
  await Promise.all(Array.from({ length: Math.max(1, availableParallelism() - 2) }, async () => {
    for (let j; (j = jobs.shift());) all[j] = JSON.parse(await new Promise((res, rej) => {
      const c = spawn(process.execPath, [fileURLToPath(import.meta.url), `--part=${j}`, `--engine=${engine}`], { stdio: ['ignore', 'pipe', 'inherit'] });
      let s = ''; c.stdout.on('data', (d) => (s += d)); c.on('close', (code) => (code ? rej(new Error(`${j} failed`)) : res(s)));
    }));
  }));
  const line = (n, l) => {
    const t = (k) => l.reduce((a, r) => a + r[k], 0);
    const lag = l.flatMap((r) => r.lags).sort((a, b) => a - b);
    console.log(`${n.padEnd(34)} exact ${((100 * t('exact')) / t('presses')).toFixed(1)}% of ${t('presses')} | keys found ${((100 * t('found')) / t('keys')).toFixed(1)}% | ghost notes ${t('ghosts')} | strikes from nowhere ${t('extra')} | ${lag[lag.length >> 1]?.toFixed(0)} ms, 95th ${lag[Math.floor(lag.length * 0.95)]?.toFixed(0)}`);
  };
  for (const f of takes) { line(f.replace('.zip', ''), [all[join(rec, f)]]); if (verbose) console.log('   ' + all[join(rec, f)].detail.join('\n   ')); }
  line(`concert recordings (${set})`, songs.map((s) => all[s]));
}
