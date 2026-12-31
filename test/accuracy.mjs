// Measures the listening engine on sampled piano notes, heard through a
// simulated phone: small-mic bass loss, room echo and background noise.
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir, availableParallelism } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { phoneSim } from './phone.mjs';

// ENGINE picks another engine file, LIMITS (JSON) other settings.
const { PianoEngine, LIMITS } = await import(process.env.ENGINE ? new URL(`file://${process.cwd()}/${process.env.ENGINE}`) : '../app/engine.js');
Object.assign(LIMITS || {}, JSON.parse(process.env.LIMITS || '{}'));

const FS = 48000;
const here = dirname(fileURLToPath(import.meta.url));
const dir = process.env.AUDIO_DIR || join(tmpdir(), 'instrument-test-audio');
mkdirSync(dir, { recursive: true });
const phone = (name, noise) => phoneSim(join(dir, name + '.f32'), noise);

// --- scenes -------------------------------------------------------------
const scenes = [];
const singles = [];
for (const prog of [0, 1]) for (const cents of [0, -20]) {
  for (const vel of [45, 75, 105]) for (let m = 41; m <= 84; m++) {
    const name = `s_${prog}_${cents}_${vel}_${m}`;
    singles.push({ name, m, vel, prog, cents });
    scenes.push({ name, dur: 1.5, prog, cents, ev: [[0.8, m, vel, 0.6]] });
  }
}
const melodies = [];
const ode = [64, 64, 65, 67, 67, 65, 64, 62, 60, 60, 62, 64, 64, 62, 62];
for (const prog of [0, 1]) for (const [style, gap, len] of [['legato', 0.45, 0.47], ['detached', 0.5, 0.3], ['pedal', 0.5, 2.5], ['fast', 0.25, 0.24]]) {
  for (const shift of [0, -12, 7]) {
    const name = `m_${prog}_${style}_${shift}`;
    const notes = ode.map((n) => n + shift);
    melodies.push({ name, style, gap, notes });
    scenes.push({ name, dur: 1 + gap * notes.length + 0.6, prog, cents: 0, ev: notes.map((n, i) => [0.8 + i * gap, n, 60 + (i * 17) % 40, style !== 'pedal' && notes[i + 1] === n ? Math.min(len, gap - 0.05) : len]) });
  }
}
const chords = [];
for (const prog of [0, 1]) for (let root = 48; root <= 72; root++) for (const [kind, iv] of [['maj', [0, 4, 7]], ['min', [0, 3, 7]], ['fifth', [0, 7]], ['third', [0, 4]]]) {
  for (const roll of [0, 0.02]) {
    const name = `c_${prog}_${root}_${kind}_${roll}`;
    chords.push({ name, root, iv, kind });
    scenes.push({ name, dur: 1.5, prog, cents: 0, ev: iv.map((d, i) => [0.8 + i * roll, root + d, 70 + i * 5, 0.6]) });
  }
}
const missing = scenes.filter((s) => !existsSync(join(dir, s.name + '.f32')));
if (missing.length) {
  console.log(`rendering ${missing.length} piano clips...`);
  const list = join(dir, 'events.txt');
  writeFileSync(list, missing.map((s) => [`SCENE ${s.name} ${s.dur} ${s.prog} ${s.cents}`, ...s.ev.map((e) => e.join(' '))].join('\n')).join('\n'));
  const bin = join(dir, 'render');
  execFileSync('swiftc', ['-O', '-o', bin, join(here, 'render.swift')], { stdio: 'inherit' });
  execFileSync(bin, [list, dir], { stdio: ['ignore', 'inherit', 'ignore'] });
}

function run(audio, expected) {
  const events = [];
  PianoEngine.prime?.(audio, FS);
  const e = new PianoEngine(FS, (ev) => events.push(ev));
  e.setExpected(expected);
  for (let i = 0; i + 128 <= audio.length; i += 128) e.process(audio.subarray(i, i + 128));
  return events;
}
const pct = (a, b) => `${((100 * a) / b).toFixed(1)}% (${a}/${b})`;
const q = (arr, p) => [...arr].sort((a, b) => a - b)[Math.floor(p * (arr.length - 1))];
const verbose = process.argv.includes('-v');
const ROOMS = { quiet: 0.0006, noisy: 0.004 };
const SHARDS = 8;

const parts = {
  singles(noise, shard) {
    const r = { ok: 0, n: 0, lat: [], free: 0, wn: 0, fooled: 0, flagged: 0, notes: [] };
    singles.forEach((s, i) => {
      if (i % SHARDS !== shard) return;
      const id = `${s.m}v${s.vel}p${s.prog}c${s.cents}`;
      const a = phone(s.name, noise);
      r.n++;
      const hit = run(a, [s.m]).find((e) => e.type === 'hit');
      if (hit) { r.ok++; r.lat.push((hit.at / FS - 0.8) * 1000); } else r.notes.push(`missed ${id}`);
      const h = run(a, null).filter((e) => e.type === 'heard');
      if (h.length === 1 && h[0].notes.length === 1 && h[0].notes[0] === s.m) r.free++;
      else r.notes.push(`free ${id}->${h.map((e) => e.notes.join('+')).join('|') || '-'}`);
      if (s.cents === 0) for (const d of [1, -1, 2, -2, 12, -12, 7, -5]) {
        const ev = run(a, [s.m + d]);
        r.wn++;
        if (ev.some((e) => e.type === 'hit')) { r.fooled++; r.notes.push(`fooled ${id} expecting ${s.m + d}`); }
        else if (ev.some((e) => e.type === 'wrong')) r.flagged++;
      }
    });
    return r;
  },
  chords(noise, shard) {
    const r = { cok: 0, cn: 0, crej: 0, notes: [] };
    chords.forEach((c, i) => {
      if (i % SHARDS !== shard) return;
      const a = phone(c.name, noise);
      const want = c.iv.map((d) => c.root + d);
      r.cn++;
      if (run(a, want).some((e) => e.type === 'hit' && e.done)) r.cok++; else r.notes.push(`chord ${c.name}`);
      const bad = [...want]; bad[c.iv.length > 2 ? 1 : c.iv.length - 1] += 2;
      if (!run(a, bad).some((e) => e.type === 'hit' && e.done)) r.crej++; else r.notes.push(`chord fooled ${c.name}`);
    });
    return r;
  },
  // Wait mode: each strike must advance the song exactly one step.
  melodies(noise) {
    const r = { notes: [] };
    for (const m of melodies) {
      const a = phone(m.name, noise);
      let i = 0, wrong = 0; const hits = [];
      PianoEngine.prime?.(a, FS);
      const e = new PianoEngine(FS, (ev) => {
        if (ev.type === 'wrong') { wrong++; r.notes.push(`wrong ${m.name} step ${i} want ${m.notes[i]} got ${ev.notes} at ${(ev.strike / FS).toFixed(2)}`); }
        if (ev.type === 'hit') { hits.push(ev.strike / FS); i++; e.setExpected(m.notes[i] ? [m.notes[i]] : [90]); }
      });
      e.setExpected([m.notes[0]]);
      for (let k = 0; k + 128 <= a.length; k += 128) e.process(a.subarray(k, k + 128));
      const ok = m.notes.filter((_, k) => Math.abs((hits[k] ?? -9) - (0.8 + k * m.gap)) < 0.08).length;
      r[`mel ${m.style} ok`] = (r[`mel ${m.style} ok`] || 0) + ok;
      r[`mel ${m.style} n`] = (r[`mel ${m.style} n`] || 0) + m.notes.length;
      r[`mel ${m.style} wrong`] = (r[`mel ${m.style} wrong`] || 0) + wrong;
    }
    return r;
  },
  // Someone talking near the phone must not count as playing.
  talking(noise) {
    const a = phone('speech', noise);
    const r = { talkSec: 0, talkHits: 0, talkWrong: 0, notes: [] };
    for (let m = 48; m <= 76; m += 2) {
      const ev = run(a, [m]);
      r.talkSec += a.length / FS;
      r.talkHits += ev.filter((e) => e.type === 'hit').length;
      r.talkWrong += ev.filter((e) => e.type === 'wrong').length;
    }
    return r;
  },
};

const job = process.argv.find((a) => a.startsWith('--job='));
if (job) {
  const [part, room, shard] = job.slice(6).split(',');
  console.log(JSON.stringify(parts[part](ROOMS[room], +shard)));
} else {
  if (!existsSync(join(dir, 'speech.f32'))) {
    const aiff = join(dir, 'speech.aiff');
    execFileSync('say', ['-o', aiff, 'Okay, put your thumb on middle C and keep your wrist loose. Now count with me. One, two, three, four. That was nice, try it again a little slower this time.']);
    execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', aiff, '-ar', '48000', '-ac', '1', '-af', 'adelay=800', '-f', 'f32le', join(dir, 'speech.f32')]);
  }
  const jobs = Object.keys(ROOMS).flatMap((room) => [
    ...[...Array(SHARDS).keys()].flatMap((k) => [['singles', room, k], ['chords', room, k]]),
    ['melodies', room, 0], ['talking', room, 0]]);
  const out = { quiet: { notes: [] }, noisy: { notes: [] } };
  const work = async () => {
    for (let j; (j = jobs.shift());) {
      const text = await new Promise((res, rej) => {
        const c = spawn(process.execPath, [fileURLToPath(import.meta.url), `--job=${j}`], { stdio: ['ignore', 'pipe', 'inherit'] });
        let s = ''; c.stdout.on('data', (d) => (s += d));
        c.on('close', (code) => (code ? rej(new Error(`part ${j} failed`)) : res(s)));
      });
      const t = out[j[1]];
      for (const [k, v] of Object.entries(JSON.parse(text))) t[k] = Array.isArray(v) ? [...(t[k] || []), ...v] : (t[k] || 0) + v;
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, availableParallelism() - 2) }, work));
  for (const [room, r] of Object.entries(out)) {
    console.log(`\n== ${room} room ==`);
    console.log('right note accepted     ', pct(r.ok, r.n));
    console.log('delay from key strike    median', q(r.lat, 0.5).toFixed(0), 'ms, 95th', q(r.lat, 0.95).toFixed(0), 'ms');
    console.log('wrong note rejected     ', pct(r.wn - r.fooled, r.wn), ' named as wrong', pct(r.flagged, r.wn));
    console.log('free play named exactly ', pct(r.free, r.n));
    console.log('chord accepted          ', pct(r.cok, r.cn), ' with a wrong note rejected', pct(r.crej, r.cn));
    for (const s of ['legato', 'detached', 'pedal', 'fast']) console.log(`melody ${s.padEnd(9)} in step `, pct(r[`mel ${s} ok`], r[`mel ${s} n`]), ' false alarms', r[`mel ${s} wrong`]);
    console.log(`talking for ${r.talkSec.toFixed(0)} s: ${r.talkHits} false hits, ${r.talkWrong} "wrong note" flags`);
    if (verbose) console.log(r.notes.join('\n'));
  }
}
