// Replays saved takes through the current engine and shows what it gets wrong.
// usage: node test/replay.mjs [-v] [takes...]   (default: everything in recordings/)
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { SONGS } from '../app/songs.js';

// ENGINE picks another engine file, LIMITS (JSON) other settings.
const { PianoEngine, LIMITS } = await import(process.env.ENGINE ? new URL(`file://${process.cwd()}/${process.env.ENGINE}`) : '../app/engine.js');
Object.assign(LIMITS || {}, JSON.parse(process.env.LIMITS || '{}'));

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const nm = (l) => (l || []).map((m) => NAMES[m % 12] + (Math.floor(m / 12) - 1)).join('+');
const verbose = process.argv.includes('-v');
const folder = fileURLToPath(new URL('../recordings', import.meta.url));
let takes = process.argv.slice(2).filter((a) => a !== '-v');
if (!takes.length) takes = readdirSync(folder).filter((f) => f.startsWith('piano-')).sort().map((f) => join(folder, f));

// A take may arrive as a zip, or as a folder if the Mac unpacked it.
function open(path) {
  const get = statSync(path).isDirectory() ? (n) => readFileSync(join(path, n))
    : (n) => execFileSync('unzip', ['-p', path, n], { maxBuffer: 2e8 });
  const info = JSON.parse(get('take.json')), b = get('audio.wav');
  const audio = new Float32Array((b.length - 44) >> 1);
  for (let i = 0; i < audio.length; i++) audio[i] = b.readInt16LE(44 + i * 2) / 32767;
  return { info, audio };
}
// Play the audio to the engine the way the app does: move on at each hit, and
// where the player tapped "I played it right" if the engine is still stuck there.
function replay({ info, audio }) {
  const fs = info.sampleRate, out = [];
  let i = 0;
  const ask = () => e.setExpected(!info.steps ? null : info.steps[i] || [20]);
  PianoEngine.prime?.(audio, fs);
  const e = new PianoEngine(fs, (ev) => {
    if (ev.type === 'strike') return;
    out.push({ ...ev, i, strike: ev.strike / fs, at: ev.at / fs });
    if (ev.type === 'hit' && ev.done) { i++; ask(); }
  });
  ask();
  const taps = info.log.filter((c) => c.type === 'step' && c.why === 'misheard');
  for (let k = 0; k + 128 <= audio.length; k += 128) {
    while (taps.length && k / fs >= taps[0].at) { if (i < taps.shift().i) { i++; ask(); } }
    e.process(audio.subarray(k, k + 128));
  }
  return { out, tuning: e.tuning, reached: i };
}

const sum = { takes: 0, steps: 0, first: 0, wrong: 0, early: 0 };
for (const path of takes) {
  const t = open(path), { info, audio } = t;
  let peak = 0;
  for (const s of audio) peak = Math.max(peak, Math.abs(s));
  console.log(`\n== ${path.split('/').pop()} ==`);
  console.log(`${(audio.length / info.sampleRate).toFixed(1)} s at ${info.sampleRate} Hz, ${info.thread}, loudest ${(20 * Math.log10(peak + 1e-9)).toFixed(0)} dB${peak > 0.98 ? ' (clipping)' : ''}`);
  console.log('microphone', JSON.stringify(info.microphone));
  const now = replay(t);
  if (!info.steps) {
    const seq = (ev) => ev.filter((e) => e.type === 'heard').map((e) => ({ n: nm([...e.notes].sort((a, b) => a - b)), t: e.strike }));
    const was = seq(info.log), is = seq(now.out);
    console.log('live:', was.map((e) => `${e.n}@${e.t.toFixed(2)}`).join('  '));
    if (!info.allRight) { console.log('now: ', is.map((e) => `${e.n}@${e.t.toFixed(2)}`).join('  ')); continue; }
    // The player confirmed the live list, so it is the answer.
    const ok = was.filter((w) => is.some((e) => e.n === w.n && Math.abs(e.t - w.t) < 0.06)).length;
    console.log(`confirmed by the player: ${ok}/${was.length} still heard the same, ${Math.max(0, is.length - ok)} extra`);
    sum.takes++; sum.steps += was.length; sum.first += ok; sum.wrong += Math.max(0, is.length - ok);
    continue;
  }
  const goal = info.early ? Math.max(...info.log.filter((e) => e.type === 'step').map((e) => e.i)) : info.steps.length;
  const beats = SONGS.find((s) => s.id === info.song).steps.map((s) => s[1]);
  const score = (events) => {
    const hits = [];
    let first = 0;
    for (let i = 0; i < goal; i++) {
      const mine = events.filter((e) => e.i === i && e.type !== 'ignored' && e.type !== 'step');
      hits[i] = mine.filter((e) => e.type === 'hit').pop()?.strike;
      if (mine[0]?.type === 'hit') first++;
    }
    // Tempo from the player's own strikes, then any hit that came far too soon.
    const pace = hits.slice(1).map((h, i) => (h - hits[i]) / beats[i]).filter((x) => x > 0).sort((a, b) => a - b);
    const beat = pace[pace.length >> 1];
    const early = hits.map((h, i) => (i && (h - hits[i - 1]) / beats[i - 1] < 0.45 * beat ? i : 0)).filter(Boolean);
    return { first, hits, beat, early, wrong: events.filter((e) => e.type === 'wrong').length };
  };
  const live = score(info.log), r = score(now.out);
  const taps = info.log.filter((c) => c.why === 'misheard').length;
  console.log(`player says: ${info.allRight ? '100% right, so every problem below is the app\'s' : 'made mistakes'}; tapped "I played it right" ${taps} times`);
  const line = (n, x) => console.log(`${n} right on first strike ${x.first}/${goal}, false red ${x.wrong}, double triggers ${x.early.length}${x.early.length ? ` (steps ${x.early.map((i) => i + 1).join(', ')})` : ''}`);
  line('live  ', live);
  line('now   ', r);
  const lag = now.out.filter((e) => e.type === 'hit').map((e) => (e.at - e.strike) * 1000).sort((a, b) => a - b);
  console.log(`tempo ${(60 / r.beat).toFixed(0)} bpm; decision ${(lag[lag.length >> 1] ?? 0).toFixed(0)} ms after the strike, slowest ${lag.at(-1)?.toFixed(0)} ms; tuning ${(now.tuning ?? 0).toFixed(0)} cents; ignored ${['echo', 'thump'].map((w) => `${now.out.filter((e) => e.why === w).length} ${w}`).join(', ')}`);
  if (info.allRight) {
    sum.takes++; sum.steps += goal; sum.first += r.first; sum.wrong += r.wrong; sum.early += r.early.length;
  }
  for (let i = 0; i < goal; i++) {
    const mine = now.out.filter((e) => e.i === i);
    const bad = mine.find((e) => e.type !== 'ignored')?.type !== 'hit' || r.early.includes(i);
    if (!verbose && !bad) continue;
    const gap = i && r.hits[i] ? ((r.hits[i] - r.hits[i - 1]) / r.beat / beats[i - 1]).toFixed(2) : '-';
    console.log(`${bad ? '! ' : '  '}step ${String(i + 1).padStart(2)} ${nm(info.steps[i]).padEnd(8)} came at ${gap} of the expected gap: ${mine.map((e) => `${e.why || e.type} ${nm(e.notes)}@${e.strike.toFixed(2)}`).join(', ') || 'nothing'}`);
  }
}
if (sum.steps) console.log(`\nGOLD STANDARD, ${sum.takes} take(s): ${sum.first}/${sum.steps} right on first strike (${((100 * sum.first) / sum.steps).toFixed(1)}%), ${sum.wrong} false red, ${sum.early} double triggers`);
