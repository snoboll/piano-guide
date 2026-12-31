// Plays songs from the library to the listening engine the way the app does:
// one step at a time, through a simulated phone. Counts steps accepted before
// the next one is struck, and false reds.
// usage: ENGINE is always the network. node test/play.mjs [level ...]
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { phoneSim } from './phone.mjs';
import { arrange, nearlyThere } from '../app/arrange.js';
import { PianoEngine } from './neural.mjs';
import { CHORD_SONGS } from '../app/songs.js';
import { readChords, fromChords } from '../app/make.js';
const FS = 48000, here = dirname(fileURLToPath(import.meta.url)), dir = process.env.AUDIO_DIR || join(tmpdir(), 'instrument-test-audio');
mkdirSync(dir, { recursive: true });
const SONGS = process.env.ONLY?.split(',') || ['aldrig-ga', 'twinkle', 'korobeiniki', 'jingle', 'fur-elise-beethoven', 'gymnopedie-no-1-satie', 'prelude-in-c-bach', 'the-entertainer-joplin', 'minuet-in-g-petzold'];
const library = JSON.parse(readFileSync(new URL('../app/library.json', import.meta.url)));
for (const c of CHORD_SONGS) library.push({ id: c.id, ...fromChords(readChords(c.chords).chords, c.each, c.tempo) });
const levels = process.argv.slice(2).map(Number);
const scenes = [];
for (const l of levels.length ? levels : [1, 2, 3, 4, 5]) for (const id of SONGS) {
  const s = library.find((x) => x.id === id); let t = 0.8;
  const steps = arrange(s, l).slice(0, 36).map((x, i, all) => { const at = t, gap = i + 1 < all.length ? Math.max(0.35, ((all[i + 1].beat - x.beat) * 60) / s.tempo) : 1; t += Math.min(gap, 1.2); return { ...x, at, gap }; });
  const text = steps.flatMap((x, i) => x.notes.map((k, j) => [(x.at + j * 0.006).toFixed(3), k, 58 + ((i * 17 + j * 11) % 35), Math.min(1.5, x.gap * 0.9).toFixed(3)].join(' ')));
  scenes.push({ l, id, steps, dur: t + 0.5, name: `p_${id}_${l}_${[...text.join()].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7)}`, text });
}
const bin = join(dir, 'render'), missing = scenes.filter((s) => !existsSync(join(dir, s.name + '.f32')));
if (missing.length) {
  if (!existsSync(bin)) execFileSync('swiftc', ['-O', '-o', bin, join(here, 'render.swift')], { stdio: 'inherit' });
  const list = join(dir, `events-play-${process.pid}.txt`);
  writeFileSync(list, missing.map((s) => [`SCENE ${s.name} ${s.dur.toFixed(2)} 0 0`, ...s.text].join('\n')).join('\n'));
  execFileSync(bin, [list, dir], { stdio: ['ignore', 'ignore', 'ignore'] });
}
const total = {};
for (const s of scenes) {
  const audio = phoneSim(join(dir, s.name + '.f32'), 0.002);
  PianoEngine.prime(audio, FS);
  let i = 0, late = 0, red = 0, got = new Set(), nearly = Infinity; const how = [], lag = [];
  const next = (why) => { if (why === 'missed' && process.env.V) console.log(`  missed ${s.id} ${s.l}: wanted ${s.steps[i].notes.join('+')}, heard ${[...got].join('+') || 'nothing'}, after ${s.steps[i - 1]?.notes.join('+')}`); how.push([why, s.steps[i].notes.length]); i++; got = new Set(); nearly = Infinity; if (s.steps[i]) e.setExpected(s.steps[i].notes); };
  let now = 0;
  const e = new PianoEngine(FS, (ev) => {
    const st = s.steps[i]; if (!st) return;
    if (ev.type === 'hit') {
      ev.notes.forEach((n) => got.add(n));
      if (ev.done) { lag.push(now - st.at); next('hit'); } else if (nearlyThere(st.notes, got)) nearly = now + 0.35;
    } else if (ev.type === 'wrong') red++;
  });
  e.setExpected(s.steps[0].notes);
  for (let k = 0; k + 480 <= audio.length; k += 480) {
    now = (k + 480) / FS; e.process(audio.subarray(k, k + 480));
    if (now >= nearly) next('nearly');
    if (s.steps[i + 1] && now > s.steps[i + 1].at) next('missed');
  }
  while (s.steps[i]) next('missed');
  const t = total[s.l] ||= { steps: 0, missed: 0, nearly: 0, red: 0, lag: [], by: {} };
  t.steps += how.length; t.missed += how.filter((h) => h[0] === 'missed').length; t.nearly += how.filter((h) => h[0] === 'nearly').length; t.red += red; t.lag.push(...lag);
  for (const [w, n] of how) { const b = t.by[n] ||= [0, 0]; b[1]++; b[0] += w !== 'missed'; }
  if (process.env.V) console.log(`  level ${s.l} ${s.id}: ${how.filter((h) => h[0] !== 'missed').length}/${how.length}, reds ${red}`);
}
for (const [l, t] of Object.entries(total)) console.log(`level ${l}: ${(100 * (1 - t.missed / t.steps)).toFixed(1)}% of ${t.steps} steps accepted (${t.nearly} with one key let through), ${t.red} false reds, ${Math.round(t.lag.sort((a, b) => a - b)[t.lag.length >> 1] * 1000)} ms; by keys per step: ${Object.entries(t.by).map(([n, b]) => `${n}: ${b[0]}/${b[1]}`).join(', ')}`);
