// Builds chords out of the player's own recorded notes and checks each one is
// heard in full. Uses gold single-note takes in recordings/.
import { execFileSync, spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { SONGS } from '../app/songs.js';

// ENGINE picks another engine file, LIMITS (JSON) other settings.
const { PianoEngine, LIMITS } = await import(process.env.ENGINE ? new URL(`file://${process.cwd()}/${process.env.ENGINE}`) : '../app/engine.js');
Object.assign(LIMITS || {}, JSON.parse(process.env.LIMITS || '{}'));

const folder = fileURLToPath(new URL('../recordings', import.meta.url));
const verbose = process.argv.includes('-v');
const bank = {}; // note -> clips cut from real playing
let fs = 0, room = null;
for (const f of readdirSync(folder).filter((n) => /^piano-(ode|five)-right.*\.zip$/.test(n))) {
  const get = (n) => execFileSync('unzip', ['-p', join(folder, f), n], { maxBuffer: 2e8 });
  const info = JSON.parse(get('take.json')), b = get('audio.wav');
  const x = Float32Array.from({ length: (b.length - 44) >> 1 }, (_, i) => b.readInt16LE(44 + 2 * i) / 32767);
  if (fs && info.sampleRate !== fs) continue;
  fs = info.sampleRate;
  room ||= x.slice(0, Math.round(0.45 * fs));
  let i = 0;
  PianoEngine.prime?.(x, fs);
  const e = new PianoEngine(fs, (ev) => {
    if (ev.type !== 'hit' || !ev.done) return;
    const m = info.steps[i++][0];
    e.setExpected(info.steps[i] || [20]);
    const from = ev.strike - Math.round(0.02 * fs);
    // Remember the note before: its last ring is still faintly in the clip.
    (bank[m] ||= []).push({ x: x.slice(from, from + Math.round(0.36 * fs)), before: info.steps[i - 2]?.[0] });
  });
  e.setExpected(info.steps[0]);
  for (let k = 0; k + 128 <= x.length; k += 128) e.process(x.subarray(k, k + 128));
}
// Notes the player has not recorded are made by speeding up or slowing down a near one.
function clip(m, take) {
  const near = Object.keys(bank).map(Number).sort((a, b) => Math.abs(a - m) - Math.abs(b - m))[0];
  const { x: src, before } = bank[near][take % bank[near].length], r = 2 ** ((m - near) / 12);
  const x = Float32Array.from({ length: Math.floor((src.length - 1) / r) }, (_, i) => {
    const p = i * r, k = Math.floor(p);
    return src[k] + (p - k) * (src[k + 1] - src[k]);
  });
  return { x, before: before + m - near };
}
const level = (c) => Math.sqrt(c.reduce((s, v) => s + v * v, 0) / c.length);
function build(notes, take, gains, rolls) {
  const out = new Float32Array(Math.round(1.1 * fs)), ghosts = new Set();
  // Room noise played forwards then backwards, so the loop has no click in it.
  const R = room.length - 1;
  for (let i = 0; i < out.length; i++) out[i] = room[R - Math.abs(R - (i % (2 * R)))];
  notes.forEach((m, k) => {
    const { x: c, before } = clip(m, take + k), g = (gains[k] * 0.04) / level(c), at = Math.round((0.8 + rolls[k]) * fs);
    ghosts.add(before);
    for (let i = 0; i < c.length && at + i < out.length; i++) out[at + i] += c[i] * g * Math.min(1, i / 200, (c.length - i) / 2000);
  });
  return { a: out, ghosts };
}
const chords = [...new Set(SONGS.find((s) => s.id === 'chords').steps.map((s) => s[0].join()))].map((s) => s.split(',').map(Number));
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const label = (c) => c.map((m) => NAMES[m % 12]).join('-');
export function run(a, want, rate = fs) {
  const ev = [];
  PianoEngine.prime?.(a, rate);
  const e = new PianoEngine(rate, (x) => ev.push(x));
  e.setExpected(want);
  for (let k = 0; k + 128 <= a.length; k += 128) e.process(a.subarray(k, k + 128));
  return ev;
}
function part(c, take) {
  const chord = chords[c], r = { ok: 0, n: 0, lost: {}, lag: [], wrongs: 0, fooled: {} };
  const add = (o, k) => { o[k] = (o[k] || 0) + 1; };
  for (let soft = -1; soft < 3; soft++) for (const quiet of [0.5, 0.3]) for (const roll of [0, 0.015, 0.04]) {
    if (soft < 0 && quiet === 0.3) continue;
    const { a, ghosts } = build(chord, take, chord.map((_, k) => (k === soft ? quiet : 1)), chord.map((_, k) => ((k + take) % 3) * roll));
    const got = new Set();
    let done = null;
    for (const ev of run(a, chord)) if (ev.type === 'hit') { ev.notes.forEach((m) => got.add(m)); if (ev.done) done = ev; }
    r.n++;
    if (done) { r.ok++; r.lag.push((done.at / fs - 0.8 - 2 * roll) * 1000); }
    else for (const m of chord) if (!got.has(m)) add(r.lost, `${NAMES[m % 12]}${chord[soft] === m ? ` at ${quiet}` : ''} roll ${roll * 1000}`);
    // One note asked for a step or a semitone away from what was played: must not pass.
    for (let k = 0; k < 3; k++) for (const d of [-2, -1, 1, 2]) {
      const bad = chord.map((m, j) => (j === k ? m + d : m));
      if (new Set(bad).size < 3 || ghosts.has(bad[k])) continue;
      r.wrongs++;
      if (run(a, bad).some((x) => x.type === 'hit' && x.done)) add(r.fooled, `${label(bad)} roll ${roll * 1000}`);
    }
  }
  return r;
}
const job = process.argv.find((x) => x.startsWith('--job='));
if (job) console.log(JSON.stringify(part(...job.slice(6).split(',').map(Number))));
else {
  const jobs = chords.flatMap((_, c) => [0, 1, 2, 3].map((t) => [c, t]));
  const all = chords.map(() => []);
  const work = async () => {
    for (let j; (j = jobs.shift());) {
      all[j[0]].push(JSON.parse(await new Promise((res, rej) => {
        const c = spawn(process.execPath, [fileURLToPath(import.meta.url), `--job=${j}`], { stdio: ['ignore', 'pipe', 'inherit'] });
        let s = ''; c.stdout.on('data', (d) => (s += d));
        c.on('close', (code) => (code ? rej(new Error(`part ${j} failed`)) : res(s)));
      })));
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, availableParallelism() - 2) }, work));
  const merge = (rs, k) => { const o = {}; for (const r of rs) for (const [n, v] of Object.entries(r[k])) o[n] = (o[n] || 0) + v; return Object.entries(o).sort((x, y) => y[1] - x[1]).map(([n, v]) => `${n} x${v}`).join(', '); };
  const add = (rs, k) => rs.reduce((s, r) => s + r[k], 0), size = (rs) => rs.reduce((s, r) => s + Object.values(r.fooled).reduce((x, y) => x + y, 0), 0);
  chords.forEach((c, i) => {
    console.log(`${label(c)}: ${add(all[i], 'ok')}/${add(all[i], 'n')} complete${verbose ? `\n   missing: ${merge(all[i], 'lost')}\n   fooled:  ${merge(all[i], 'fooled')}` : ''}`);
  });
  const f = all.flat(), lag = f.flatMap((r) => r.lag).sort((x, y) => x - y);
  console.log(`Chords from your own notes: ${add(f, 'ok')}/${add(f, 'n')} complete (${((100 * add(f, 'ok')) / add(f, 'n')).toFixed(1)}%), decided ${lag[lag.length >> 1]?.toFixed(0)} ms after the last key; wrong chord accepted ${size(f)}/${add(f, 'wrongs')}`);
}
