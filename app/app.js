import { SONGS, CHORD_SONGS } from './songs.js';
import { openListener } from './listener.js';
import { packTake } from './take.js';
import { arrange, nearlyThere, LEVELS } from './arrange.js';
import { readScore } from './midi.js';
import { Piano } from './player.js';
import { readChords, fromChords, fromPlaying } from './make.js';

const $ = (id) => document.getElementById(id);
const NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const name = (m) => NAMES[m % 12];
const fullName = (m) => name(m) + (Math.floor(m / 12) - 1);
const isBlack = (m) => [1, 3, 6, 8, 10].includes(m % 12);
const list = (notes, f = name) => notes.map(f).join(' ');
const calm = matchMedia('(prefers-reduced-motion: reduce)');

let song = SONGS[1];
let listener = null;
let piano = null; // the built-in piano, while the app plays
let lock = null;
let run = null; // state of the current play-through
let opening = false;
let take = null; // the finished run, ready to save
let played = null; // the same run as a song to practise

// --- choosing ------------------------------------------------------------
document.querySelector('.keys').innerHTML = Array.from({ length: 10 }, (_, i) =>
  `<i class="${[0, 1, 3, 4, 5, 7, 8].includes(i) ? 'sharp' : ''} ${i === 2 ? 'lit' : ''}"></i>`).join('');
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); return true; } catch { return false; } }, // private browsing, or full
};
const START = 'Start here', MINE = 'My songs', MADE = 'Play-along chords';
for (const s of SONGS) s.group = START;
const made = CHORD_SONGS.map((s) => ({ id: s.id, name: s.name, by: s.by, group: MADE, ...fromChords(readChords(s.chords).chords, s.each, s.tempo) }));
let touched = false; // has a song been picked by hand since the page opened
let library = [], mine = [], group = 'All', tab = 'mine', level = 1, hand = 'both';
try { mine = JSON.parse(store.get('mine')) || []; } catch { mine = []; }
const everything = () => [...SONGS, ...made, ...mine, ...library];
const plain = (t) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const el = (tag, text, props = {}) => Object.assign(document.createElement(tag), { textContent: text }, props);

function showSongs() {
  const names = ['All', ...new Set(library.map((s) => s.group))];
  if (!names.includes(group)) group = 'All';
  const scrolled = $('groups').scrollLeft;
  $('groups').replaceChildren(...names.map((n) => {
    const b = el('button', n, { onclick: () => { group = n; showSongs(); } });
    b.setAttribute('aria-pressed', n === group);
    return b;
  }));
  $('groups').scrollLeft = scrolled;
  // The main view holds only your own songs and the basics. Searching looks everywhere.
  const words = plain($('search').value).split(/\s+/).filter(Boolean);
  $('tabs').hidden = words.length > 0;
  for (const t of ['mine', 'library']) $(`tab-${t}`).setAttribute('aria-pressed', tab === t);
  $('making').hidden = words.length === 0 && tab !== 'mine';
  $('groups').hidden = words.length > 0 || tab !== 'library';
  const pool = words.length ? [...mine, ...made, ...SONGS, ...library] : tab === 'mine' ? [...mine, ...made, ...SONGS] : library.filter((s) => group === 'All' || s.group === group);
  const found = pool.filter((s) => words.every((w) => plain(`${s.name} ${s.by || ''} ${s.about || ''} ${s.group}`).includes(w)));
  const rows = [];
  if (!words.length && tab === 'mine' && !mine.length) rows.push(el('p', 'Your own songs show up here. Add a MIDI or MusicXML file, make one from chords, or play something in Free play with recording on and keep it.', { id: 'hint' }));
  let last = '';
  for (const s of found) {
    if (s.group !== last) rows.push(el('h2', last = s.group));
    const b = el('button', '', { id: `song-${s.id}`, onclick: () => { touched = true; choose(s); } });
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', s === song);
    b.append(el('b', s.name), el('span', s.about || s.by));
    if (s.group === MINE) {
      const row = el('div', '', { className: 'mine' });
      const x = el('button', 'Remove', { className: 'remove', onclick: () => {
        if (x.textContent === 'Remove') { x.textContent = 'Sure?'; setTimeout(() => { x.textContent = 'Remove'; }, 3000); return; }
        mine = mine.filter((m) => m !== s);
        store.set('mine', JSON.stringify(mine));
        if (song === s) choose(SONGS[1]);
        showSongs();
      } });
      x.setAttribute('aria-label', `Remove ${s.name}`);
      row.append(b, x);
      rows.push(row);
    } else rows.push(b);
  }
  $('songs').replaceChildren(...rows);
  $('none').hidden = found.length > 0;
  $('none').textContent = `No song matches \u201c${$('search').value.trim()}\u201d. If you have it as a MIDI or MusicXML file, tap Add a file.`;
}
$('search').oninput = showSongs;
for (const t of ['mine', 'library']) $(`tab-${t}`).onclick = () => { tab = t; showSongs(); };

// --- your own files --------------------------------------------------------
function addSong(title, by, score) {
  const s = { id: `mine-${Date.now().toString(36)}-${mine.length}`, name: title, by, group: MINE, ...score };
  mine.push(s);
  const kept = store.set('mine', JSON.stringify(mine));
  touched = true;
  choose(s);
  return kept ? `Added ${title}.` : `Added ${title}, but only until you close this page.`;
}
function tell(text) {
  $('added').textContent = text;
  $('added').hidden = !text;
}
$('fromChords').onclick = () => { $('makerProblem').hidden = true; $('maker').showModal(); };
$('makerForm').onsubmit = (e) => {
  if (e.submitter?.value === 'cancel') return;
  const { chords, unknown } = readChords($('makerChords').value);
  const problem = unknown.length ? `These are not chords I know: ${[...new Set(unknown)].slice(0, 6).join(', ')}. Write them like Am, F#m7 or C/E.`
    : !chords.length ? 'Write at least one chord, for example Am F C G.' : '';
  $('makerProblem').textContent = problem;
  $('makerProblem').hidden = !problem;
  if (problem) { e.preventDefault(); return; }
  const tempo = Math.min(200, Math.max(40, Math.round(+$('makerTempo').value) || 90));
  tell(addSong($('makerName').value.trim() || 'My song', 'Made from chords', fromChords(chords, +$('makerEach').value, tempo)));
  $('makerName').value = $('makerChords').value = '';
  tab = 'mine';
  $('search').value = '';
  showSongs();
};
$('keepSongSave').onclick = () => {
  if (!played) return;
  tell(addSong($('keepSongName').value.trim() || 'My song', 'You played it', played));
  played = null;
  take = null;
  tab = 'mine';
  $('search').value = '';
  showSongs();
  show('home');
};
$('add').onclick = () => $('file').click();
$('file').onchange = async () => {
  const notes = [];
  for (const f of $('file').files) {
    const title = f.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || 'My song';
    try {
      const score = await readScore(f.name, await f.arrayBuffer());
      notes.push(addSong(title, 'Your file', score));
    } catch (err) {
      console.warn(err);
      notes.push(/\.(pdf|png|jpe?g|mp3|m4a|wav)$/i.test(f.name)
        ? `${f.name} is a picture or a sound. The app needs a MIDI (.mid) or MusicXML (.musicxml, .mxl) file.`
        : `${f.name} could not be read. The app needs a MIDI (.mid) or MusicXML (.musicxml, .mxl) file.`);
    }
  }
  $('file').value = '';
  tell(notes.join('\n'));
  if (song.group === MINE) { tab = 'mine'; $('search').value = ''; }
  showSongs();
};

// --- level and hands -------------------------------------------------------
const LEVEL_NOTES = [
  'Main notes, easy key',
  'More of the tune, easy key',
  'Whole tune, simple left hand',
  'Up to two keys per hand',
  'Every note',
];
const CHORD_NOTES = ['One key in each hand', 'Bass note and whole chords', 'A chord on every beat', 'Rolling left hand', 'Rolling left hand, pop rhythm'];
$('levels').replaceChildren(...LEVELS.map((n, i) => {
  const b = el('button', i + 1, { id: `level-${i + 1}`, onclick: () => { level = i + 1; store.set('level', level); showSetup(); } });
  b.setAttribute('role', 'radio');
  b.setAttribute('aria-label', `Level ${i + 1}, ${n}`);
  return b;
}));
for (const h of ['L', 'both', 'R']) $(`hand-${h}`).onclick = () => { hand = h; store.set('hand', h); showSetup(); };
// A song with one hand only can be played with that hand only.
const handFor = (s) => (!s.L.length ? 'R' : hand);
function showSetup() {
  $('setup').hidden = !song.R;
  $('picked').textContent = song.name;
  if (!song.R) return;
  LEVELS.forEach((_, i) => $(`level-${i + 1}`).setAttribute('aria-checked', level === i + 1));
  const what = (song.byLevel ? CHORD_NOTES : LEVEL_NOTES)[level - 1];
  $('levelNote').textContent = song.byLevel ? what : `${LEVELS[level - 1]}: ${what[0].toLowerCase()}${what.slice(1)}`;
  for (const h of ['L', 'both', 'R']) {
    $(`hand-${h}`).setAttribute('aria-checked', handFor(song) === h);
    $(`hand-${h}`).disabled = h !== 'R' && !song.L.length;
  }
}

let recordFree = false; // Free play and the song library: keep the sound or not
const optional = () => song.id === 'free' || !!song.R;
const keeps = () => !optional() || recordFree;
function showMode() {
  $('modes').hidden = song.id !== 'free';
  $('rec').hidden = !song.R;
  $('rec').setAttribute('aria-checked', recordFree);
  $('mode-play').setAttribute('aria-checked', !recordFree);
  $('mode-record').setAttribute('aria-checked', recordFree);
  $('recordNote').textContent = keeps() ? 'Recorded, but kept only if you save it.' : 'The microphone only listens. No sound is kept.';
}
function chooseMode(on) {
  recordFree = on;
  showMode();
  store.set('recordFree', on ? '1' : '');
}
$('rec').onclick = () => chooseMode(!recordFree);
$('mode-play').onclick = () => chooseMode(false);
$('mode-record').onclick = () => chooseMode(true);
function choose(s) {
  song = s;
  $('hear').hidden = !song.R && !song.steps;
  showMode();
  showSetup();
  for (const b of document.querySelectorAll('#songs [role=radio]')) b.setAttribute('aria-checked', b.id === `song-${s.id}`);
  store.set('song', s.id);
}
const saved = store.get('song');
recordFree = !!store.get('recordFree');
level = Math.min(5, Math.max(1, +store.get('level') || 1));
if (['L', 'both', 'R'].includes(store.get('hand'))) hand = store.get('hand');
choose(everything().find((s) => s.id === saved) || song);
showSongs();
fetch('library.json').then((r) => { if (!r.ok) throw new Error(`library ${r.status}`); return r.json(); }).then((l) => {
  const order = [...new Set(l.map((s) => s.group))];
  library = l.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group) || a.hard - b.hard); // easiest first
  const s = library.find((x) => x.id === saved);
  if (s && !touched && !run && !opening) choose(s);
  showSongs();
  const ul = el('ul', '');
  for (const x of library) if (x.source && x.licence !== 'Public Domain') {
    const li = el('li', `${x.name}, ${x.by}. Typeset by ${x.typeset || 'a Mutopia volunteer'}, ${x.licence}. `);
    li.append(el('a', 'Original score', { href: x.source.split('#')[0].replace(/[^/]+$/, ''), target: '_blank', rel: 'noopener' }));
    ul.append(li);
  }
  $('creditList').replaceChildren(
    el('p', 'All songs are free to use. The classical scores come from the Mutopia Project (mutopiaproject.org), and most are public domain. The ones below are shared under Creative Commons licences. Levels 1 to 4 are simplified here, and those simplified versions are shared under the same licence as the original.'), ul);
}).catch((err) => {
  console.error(err);
  $('added').textContent = 'The song library could not be loaded. Reload the page to try again.';
  $('added').hidden = false;
});

function show(id) {
  for (const v of ['home', 'play', 'done']) $(v).hidden = v !== id;
  window.scrollTo(0, 0);
}

// --- starting and stopping -----------------------------------------------
const PROBLEMS = {
  NotAllowedError: 'The microphone is blocked here. Allow it and tap Start again. If you are inside the Claude app, open this page in Safari or Chrome instead.',
  NotFoundError: 'No microphone was found on this device.',
  NotReadableError: 'Another app is using the microphone. Close it and tap Start again.',
  NoMicApi: 'This browser cannot use the microphone on this page. Open it in Safari or Chrome over a secure (https) link.',
};
async function start() {
  if (opening) return;
  opening = true;
  $('problem').hidden = true;
  $('start').textContent = 'Opening the microphone…';
  try {
    if (!listener) {
      listener = await openListener(onEvent, { record: keeps() });
      listener.ctx.onstatechange = checkAwake;
    }
    try { lock = await navigator.wakeLock?.request('screen'); } catch { /* screen may dim */ }
    begin();
  } catch (err) {
    console.error(err);
    $('problem').textContent = PROBLEMS[err.name] || `The microphone could not start (${err.name}).`;
    $('problem').hidden = false;
  } finally {
    opening = false;
    $('start').textContent = 'Start listening';
  }
}
function stop() {
  clearInterval(run?.timer);
  piano?.close();
  piano = null;
  listener?.close();
  listener = null;
  lock?.release?.().catch(() => {});
  lock = null;
  run = null;
}
function checkAwake() {
  const ctx = (listener || piano)?.ctx;
  $('resume').textContent = piano ? 'Tap to keep playing' : 'Tap to keep listening';
  $('resume').hidden = !ctx || ctx.state === 'running' || !!run?.paused || !!run?.over;
}
$('start').onclick = start;
$('again').onclick = start;
$('back').onclick = () => {
  if ((keeps() || song.R) && run?.log.some((e) => ['hit', 'wrong', 'heard', 'unsure'].includes(e.type))) finish(true);
  else { stop(); show('home'); }
};
$('other').onclick = () => { take = null; show('home'); };
$('resume').onclick = () => (listener || piano)?.ctx.resume();
document.addEventListener('visibilitychange', async () => {
  if (piano && run?.demo) { if (document.hidden) piano.ctx.suspend(); else if (!run.paused) piano.ctx.resume(); return; }
  if (document.hidden || !listener || !run) return;
  listener.ctx.resume();
  try { lock = await navigator.wakeLock?.request('screen'); } catch { /* screen may dim */ }
});

// --- playing -------------------------------------------------------------
// The chosen song as steps to play, with the other hand kept faint.
function stepsNow() {
  let beat = 0, steps = null, ghosts = [];
  const fresh = (s) => ({ state: 'waiting', got: new Set(), slips: 0, helped: false, ...s });
  if (song.R) {
    const h = handFor(song);
    steps = arrange(song, level, h).map(fresh);
    // The hand you are not playing stays visible, but faint.
    if (h !== 'both') ghosts = arrange(song, level, h === 'R' ? 'L' : 'R');
  } else if (song.steps) {
    steps = song.steps.map(([notes, beats, fingers]) => {
      const s = fresh({ notes, lengths: notes.map(() => beats), fingers, beat });
      beat += beats;
      return s;
    });
  }
  return { steps, ghosts };
}
function begin() {
  const { steps, ghosts } = stepsNow();
  showControls(false);
  run = { steps, ghosts, i: 0, pos: steps ? steps[0].beat : 0, ...framing(steps), flashes: new Map(), delays: [], trail: [], log: [], readyAt: performance.now() + 900 };
  $('title').textContent = song.id === 'free' && recordFree ? 'Free play, recording' : song.name;
  $('title').className = (!steps || song.R) && keeps() ? 'live' : '';
  $('misheard').textContent = steps ? 'I played it right' : keeps() ? 'Finish and save' : 'Finish';
  $('delay').textContent = song.quiet ? '' : 'Delay: play a note';
  show('play');
  size();
  take = null;
  expect(steps ? steps[0].notes : null, 'start');
  prompt();
  requestAnimationFrame(draw);
}
function showControls(demo) {
  document.querySelector('#play footer').className = demo ? 'demo' : '';
  for (const id of ['pause', 'speed', 'yourTurn']) $(id).hidden = !demo;
  $('status').setAttribute('aria-live', demo ? 'off' : 'polite');
}

// --- the app plays, you listen -------------------------------------------
// run.pos is the place in the song, in beats. It follows the sound clock from
// the last fixed point: run.from (beats) at run.since (seconds).
const EASY_TEMPO = 90; // for the songs that have none of their own
const beatsPerSecond = () => (song.tempo || EASY_TEMPO) / 60 * +$('speed').value;
const demoAt = (t) => run.from + Math.max(0, t - run.since) * beatsPerSecond();
function hear() {
  if (opening) return;
  stop();
  piano = new Piano();
  piano.ctx.onstatechange = checkAwake;
  const { steps, ghosts } = stepsNow();
  run = { demo: true, steps, ghosts, i: 0, pos: 0, sent: 0, ...framing(steps), flashes: new Map(), trail: [], log: [] };
  run.end = Math.max(...steps.map((s) => s.beat + Math.max(...s.lengths)));
  $('title').textContent = song.name;
  $('title').className = '';
  $('pause').textContent = 'Pause';
  showControls(true);
  show('play');
  size();
  piano.prepare(steps.flatMap((s) => s.notes));
  demoFrom(steps[0].beat - 1.2 * beatsPerSecond()); // the first notes fall into place
  run.timer = setInterval(send, 40);
  prompt();
  navigator.wakeLock?.request('screen').then((l) => { if (piano) lock = l; else l.release(); }).catch(() => {});
  requestAnimationFrame(draw);
}
function demoFrom(beat) {
  run.from = beat;
  run.since = piano.ctx.currentTime;
}
// Hands the sound card the notes of the next moment, so timing stays exact
// even when the screen is busy.
function send() {
  if (!run?.demo || run.paused || run.over || piano.ctx.state !== 'running') return;
  piano.prepareNext();
  const now = piano.ctx.currentTime, bps = beatsPerSecond();
  for (; run.sent < run.steps.length; run.sent++) {
    const s = run.steps[run.sent], at = run.since + (s.beat - run.from) / bps;
    if (at > now + 0.18) break;
    const top = Math.max(...s.notes);
    s.notes.forEach((n, k) => piano.play(n, at, s.lengths[k] / bps * 0.96, (n === top ? 0.8 : 0.5) * (s.hands?.[k] === 'L' ? 0.8 : 1)));
  }
  if (demoAt(now) > run.end + 0.3 * bps) {
    run.over = true;
    checkAwake();
    $('pause').textContent = 'Again';
    say('Your turn?', 'Tap Your turn and the app listens to you');
  }
}
function followDemo() {
  if (run.over || run.paused) return;
  run.pos = demoAt(piano.ctx.currentTime - (piano.ctx.outputLatency || 0)); // what you hear now
  let i = run.i;
  while (i + 1 < run.steps.length && run.steps[i + 1].beat <= run.pos + 0.01) i++;
  if (i !== run.i) { run.i = i; prompt(); }
}
const sounding = (s, k) => run.pos >= s.beat - 0.01 && run.pos < s.beat + s.lengths[k] * 0.94;
$('hear').onclick = hear;
$('yourTurn').onclick = () => { stop(); show('home'); start(); };
$('pause').onclick = () => {
  if (!run?.demo) return;
  if (run.over) { hear(); return; }
  if (!run.paused) {
    run.paused = true; // before the clock stops, or it asks for a tap to go on
    piano.ctx.suspend();
  } else {
    run.paused = false;
    piano.ctx.resume();
  }
  $('pause').textContent = run.paused ? 'Go on' : 'Pause';
};
let speed = +$('speed').value; // some browsers remember it over a reload
$('speed').onchange = () => {
  const next = +$('speed').value;
  if (run?.demo && !run.over) { // carry on from the same place
    $('speed').value = String(speed);
    const here = demoAt(piano.ctx.currentTime);
    $('speed').value = String(next);
    // Notes already handed over keep their time, so none are skipped or doubled.
    demoFrom(here);
  }
  speed = next;
};

// How many white keys to show, so that the hands and what comes next fit.
function framing(steps) {
  if (!steps) return { need: 22, view: white(48) };
  const spans = steps.map((_, i) => {
    const n = steps.slice(i, i + AHEAD).flatMap((s) => s.notes);
    return white(Math.max(...n)) - white(Math.min(...n)) + 1;
  }).sort((a, b) => a - b);
  const widest = Math.max(...steps.map((s) => white(Math.max(...s.notes)) - white(Math.min(...s.notes)) + 1));
  const gaps = steps.slice(1).map((s, i) => s.beat - steps[i].beat).sort((a, b) => a - b);
  return { need: Math.max(9, spans[Math.floor(spans.length * 0.9)] + 2, widest + 1), view: null, gap: gaps[gaps.length >> 2] || 1 };
}
const AHEAD = 3;
function say(big, sub, cls = '') {
  if (big instanceof Node) $('big').replaceChildren(big); else $('big').textContent = big;
  $('big').classList.toggle('many', $('big').textContent.length > 12);
  $('sub').textContent = sub;
  $('status').className = cls;
}
const current = () => run?.steps?.[run.i];
// Times in the log are on the audio clock; they are made relative on saving.
function expect(notes, why) {
  listener.setExpected(notes);
  run.log.push({ type: 'step', i: run.i, notes, why, at: listener.ctx.currentTime });
}
function prompt() {
  const s = current();
  $('progress').textContent = !run.steps ? '' : song.R ? `Bar ${(s || run.steps.at(-1)).bar}/${run.steps.at(-1).bar}` : `${run.i + (run.demo ? 1 : 0)} of ${run.steps.length}`;
  if (song.quiet) say('Recording', 'Play in C major, white keys only. Tap Finish when you are done.');
  else if (!run.steps) say('Play anything', 'The keys you play light up');
  else if (run.demo) say(s.hands ? byHand(s) : list(s.notes), song.byLevel ? 'Backing chords only, without the tune' : 'Listen and watch the keys');
  else if (s?.hands) say(byHand(s), s.hands.includes('L') ? (s.hands.includes('R') ? 'Both hands together' : 'Left hand') : 'Right hand');
  else if (s) say(list(s.notes), s.notes.length > 1 ? `Play together, fingers ${s.fingers.join(' ')}` : `Play this with finger ${s.fingers[0]}`);
}
// The keys to press, left hand first, each hand in its own colour.
function byHand(s, f = name, skip = new Set()) {
  const out = document.createDocumentFragment();
  for (const h of ['L', 'R']) {
    const keys = s.notes.filter((n, k) => s.hands[k] === h && !skip.has(n)).sort((a, b) => a - b);
    // Two keys with the same letter are told apart by their octave number.
    const label = new Set(keys.map((n) => n % 12)).size < keys.length ? fullName : f;
    if (keys.length) { if (out.childNodes.length) out.append(' '); out.append(el('span', list(keys, label), { className: h })); }
  }
  return out;
}
function flash(notes, kind) {
  for (const n of notes) run.flashes.set(n, { kind, until: performance.now() + (kind === 'wrong' ? 900 : 350) });
}
// Time from the key strike to the first frame that shows the answer.
function measure(strike) {
  const r = run;
  requestAnimationFrame(() => {
    if (!listener || run !== r) return;
    const ms = Math.round((listener.ctx.currentTime - strike) * 1000);
    r.delays.push(ms);
    $('delay').textContent = `Delay ${ms} ms`;
  });
}
// Free play reports keys one by one. Those struck within 80 ms are one chord.
function chordsOf(events) {
  const out = [];
  for (const e of events) {
    const last = out[out.length - 1];
    if (last && e.strike - last.strike < 0.08) last.notes = [...new Set([...last.notes, ...e.notes])].sort((a, b) => a - b);
    else out.push({ strike: e.strike, notes: [...e.notes] });
  }
  return out;
}
function onEvent(e) {
  if (!run) return;
  if (e.type === 'level') {
    const db = 20 * Math.log10(e.level + 1e-6);
    $('level').style.transform = `scaleX(${Math.max(0, Math.min(1, (db + 65) / 50))})`;
    return;
  }
  if (e.type !== 'strike') run.log.push({ ...e, i: run.i });
  if (!run.steps && !keeps() && run.log.length > 60) run.log.splice(0, 30);
  if (song.quiet) return; // recorded, but nothing on screen to distract
  if (e.type === 'heard') {
    flash(e.notes, 'right');
    run.trail.push({ notes: e.notes, t: performance.now() });
    if (run.trail.length > 24) run.trail.shift();
    say(list(chordsOf(run.log.filter((x) => x.type === 'heard').slice(-8)).pop().notes, fullName), 'Heard');
    measure(e.strike);
    return;
  }
  const s = current();
  if (!s) return;
  if (e.type === 'hit') {
    if (!e.notes.every((n) => s.notes.includes(n))) return; // meant for the last step
    e.notes.forEach((n) => s.got.add(n));
    flash(e.notes, 'right');
    measure(e.strike);
    if (e.done) advance();
    else {
      const left = s.notes.filter((n) => !s.got.has(n));
      say(s.hands ? byHand(s, name, s.got) : list(left), 'Still missing');
      if (s.hands && nearlyThere(s.notes, s.got)) { // don't get stuck on it
        const r = run;
        setTimeout(() => { if (run === r && current() === s && nearlyThere(s.notes, s.got)) advance('nearly'); }, 350);
      }
    }
  } else if (e.type === 'wrong') {
    s.slips++;
    flash(e.notes, 'wrong');
    measure(e.strike);
    // Name the octave only when the letter alone would look right.
    const f = e.notes.some((n) => s.notes.some((m) => m % 12 === n % 12)) ? fullName : name;
    say(s.hands ? byHand(s, f) : list(s.notes, f), `Heard ${list(e.notes, f)}. Try again.`, 'wrong');
  }
}
function advance(why = 'hit') {
  const s = current();
  s.state = 'done';
  run.i++;
  prompt();
  if (current()) expect(current().notes, why);
  else {
    expect([20], why); // nothing left to hear
    say('Done', '', 'right');
    const r = run;
    setTimeout(() => { if (run === r) finish(); }, 700);
  }
}
$('misheard').onclick = () => {
  if (run && !run.steps) {
    if (keeps()) finish();
    else { stop(); show('home'); }
    return;
  }
  const s = current();
  if (!s) return;
  s.helped = true;
  flash(s.notes, 'right');
  advance('misheard');
};
function finish(early = false) {
  const { steps, delays, log } = run;
  if (steps && run.i >= steps.length) early = false;
  const passed = steps?.slice(0, run.i);
  const { tape, ctx, settings, thread, engine } = listener;
  take = {
    chunks: tape.chunks,
    info: {
      song: song.group === MINE ? 'mine' : song.id, ...(song.R ? { title: song.name, level, hand: handFor(song), hands: steps.map((s) => s.hands.join('')) } : {}), key: song.key || null, steps: steps?.map((s) => s.notes) || null, early,
      sampleRate: ctx.sampleRate, thread, engine, microphone: settings, browser: navigator.userAgent, delays,
      log: log.map((e) => ({
        ...e, at: +(e.at - tape.start).toFixed(4), ...(e.strike === undefined ? {} : { strike: +(e.strike - tape.start).toFixed(4) }),
      })),
    },
  };
  const heard = chordsOf(log.filter((e) => e.type === 'heard'));
  $('keepNote').textContent = steps
    ? 'Did you press only the right keys, whatever the app said? Runs that were 100% right become the gold standard the listening is tuned against.'
    : 'Is that exactly what you played, with nothing missing or extra?';
  $('saveRight').textContent = steps ? 'I was 100% right' : 'Yes, it heard everything';
  $('saveSlips').textContent = steps ? 'I made a mistake' : 'No, or not sure';
  $('saveRight').disabled = $('saveSlips').disabled = false;
  $('saved').hidden = true;
  $('keep').hidden = !keeps();
  if (!keeps()) take = null;
  played = steps ? null : fromPlaying(heard);
  $('keepSong').hidden = !played;
  $('keepSongName').value = '';
  if (!steps) {
    $('doneTitle').textContent = heard.length ? `Heard ${heard.length} ${heard.length === 1 ? 'strike' : 'strikes'}` : 'Nothing heard';
    $('stats').innerHTML = '';
    $('verdict').textContent = heard.map((e) => e.notes.map(fullName).join('+')).join('  ');
    stop();
    show('done');
    return;
  }
  const sorted = [...delays].sort((a, b) => a - b);
  const clean = passed.filter((s) => !s.slips && !s.helped).length;
  const misheard = passed.filter((s) => s.helped).length;
  const delay = sorted.length ? sorted[sorted.length >> 1] : null;
  $('doneTitle').textContent = early ? `Stopped at ${run.i} of ${steps.length}` : clean === steps.length ? 'Every note right first time' : `${song.name}, finished`;
  $('stats').innerHTML = [
    [`${clean}/${passed.length}`, 'right first time'], [misheard, 'misheard'], [delay === null ? '–' : `${delay} ms`, 'typical delay'],
  ].map(([v, k]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
  $('verdict').textContent = misheard
    ? 'If it keeps mishearing, move the phone closer to the piano and try again.' : '';
  stop();
  show('done');
}

// --- saving --------------------------------------------------------------
const local = ['localhost', '127.0.0.1'].includes(location.hostname);
const downloads = window.claude?.use ? window.claude.use('downloads') : Promise.resolve(null);
const SAVE_PROBLEMS = {
  declined: 'Not saved. Tap a button to try again.',
  rate_limited: 'A save is already waiting for your answer. Try again in a moment.',
  host_unavailable: 'This app cannot save files. Open the page in Safari or Chrome.',
};
async function save(allRight) {
  if (!take) return;
  const buttons = [$('saveRight'), $('saveSlips')];
  buttons.forEach((b) => { b.disabled = true; });
  const note = (text) => { $('saved').textContent = text; $('saved').hidden = false; };
  const d = new Date(), two = (n) => String(n).padStart(2, '0');
  const info = { ...take.info, savedAt: d.toISOString(), allRight };
  const mark = allRight ? '-right' : info.steps ? '-slips' : '-misheard';
  const filename = `piano-${info.song}${mark}-${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}.zip`;
  try {
    const data = packTake(info, take.chunks);
    if (local) {
      const res = await fetch(`/recordings/${filename}`, { method: 'PUT', body: data });
      if (!res.ok) throw new Error(`server said ${res.status}`);
      note(`Saved to the recordings folder as ${filename}`);
      return;
    }
    const files = await downloads;
    if (!files) throw new Error('downloads unavailable');
    await files.save({ filename, data });
    note(`Saved as ${filename}. On an iPhone it is in Files, under Downloads.`);
  } catch (err) {
    console.error(err);
    note(SAVE_PROBLEMS[err.code] || 'The recording could not be saved here. Open the page in Safari or Chrome and try again.');
    buttons.forEach((b) => { b.disabled = false; });
  }
}
$('saveRight').onclick = () => save(true);
$('saveSlips').onclick = () => save(false);

// --- drawing -------------------------------------------------------------
const canvas = $('stage'), g = canvas.getContext('2d');
let W = 0, H = 0;
function size() {
  const r = canvas.getBoundingClientRect(), d = Math.min(3, devicePixelRatio || 1);
  W = r.width; H = r.height;
  canvas.width = Math.round(W * d);
  canvas.height = Math.round(H * d);
  g.setTransform(d, 0, 0, d, 0, 0);
}
const stageObserver = new ResizeObserver(() => { if (run) size(); });
stageObserver.observe(canvas);

// Position of a key counted in white keys from the bottom of the MIDI range.
const white = (m) => 7 * Math.floor(m / 12) + [0, 1, 1, 2, 2, 3, 4, 4, 5, 5, 6, 6][m % 12];
function keyRect(m, view, ww) {
  const x = (white(m) - view) * ww;
  return isBlack(m) ? { x: x - ww * 0.3, w: ww * 0.6 } : { x, w: ww };
}
// Slide the keyboard only when the coming notes would fall outside it.
function follow(cols) {
  const { steps } = run;
  const fit = (notes) => {
    const lo = white(Math.min(...notes)), hi = white(Math.max(...notes)) + 1;
    if (hi - lo > cols) return false;
    if (run.goal === undefined || lo < run.goal || hi > run.goal + cols) run.goal = (lo + hi) / 2 - cols / 2;
    return true;
  };
  if (steps) {
    const coming = steps.slice(run.i, run.i + AHEAD).flatMap((s) => s.notes);
    if (coming.length && !fit(coming)) fit(current().notes);
  } else {
    if (run.goal === undefined) run.goal = Math.max(0, white(66) + 0.5 - cols / 2);
    const last = run.trail.at(-1);
    if (last) fit(last.notes);
  }
  if (run.goal === undefined) run.goal = white(60);
  run.view = run.view === null || calm.matches ? run.goal : Math.abs(run.goal - run.view) < 0.01 ? run.goal : run.view + (run.goal - run.view) * 0.14;
}
function box(x, y, w, h, r, fill) {
  g.fillStyle = fill;
  g.beginPath();
  if (g.roundRect) g.roundRect(x, y, w, h, r); else g.rect(x, y, w, h);
  g.fill();
}
function draw(now) {
  if (!run || $('play').hidden) return;
  requestAnimationFrame(draw);
  const { steps } = run;
  if (!run.demo && song.quiet) {
    const t = Math.floor((listener.tape.length || 0) / listener.ctx.sampleRate);
    $('progress').textContent = `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
  }
  const cols = Math.max(run.need, W / 64), ww = W / cols;
  follow(cols);
  const view = run.view, whites = [], blacks = [];
  for (let m = 21; m <= 108; m++) {
    const at = white(m) - view;
    if (at > -1.5 && at < cols + 1) (isBlack(m) ? blacks : whites).push(m);
  }
  const keyH = Math.min(H * 0.42, Math.max(90, ww * 4.2));
  const top = H - keyH;
  const font = (px, weight = 700) => { g.font = `${weight} ${px}px ui-rounded, "SF Pro Rounded", "Avenir Next", system-ui, sans-serif`; };
  g.clearRect(0, 0, W, H);
  g.textAlign = 'center';
  g.textBaseline = 'middle';

  // lanes
  g.fillStyle = 'rgba(255,255,255,.05)';
  for (const m of whites) if (white(m) % 2) g.fillRect(keyRect(m, view, ww).x, 0, ww, top);

  const next = current();
  if (steps) {
    const goal = next ? next.beat : steps[steps.length - 1].beat + 4;
    if (run.demo) followDemo();
    else run.pos = calm.matches ? goal : run.pos + (goal - run.pos) * 0.22;
    // Quick notes need more room per beat to stay readable.
    const beatH = Math.min(260, Math.max(46, Math.min(84, top / 4.5), 30 / run.gap));
    g.save();
    g.beginPath(); g.rect(0, 0, W, top); g.clip();
    const tiles = (s, paint) => s.notes.forEach((m, k) => {
      const bottom = top - (s.beat - run.pos) * beatH, h = Math.max(8, s.lengths[k] * beatH - 4);
      if (bottom < 0 || bottom - h > top) return;
      const { x, w } = keyRect(m, view, ww), edge = Math.min(3, w * 0.08);
      paint(x + edge, bottom - h, w - 2 * edge, h, m, k, bottom);
    });
    for (const s of run.ghosts) tiles(s, (x, y, w, h) => box(x, y, w, h, Math.min(9, w / 3), 'rgba(255,255,255,.13)'));
    // The last ones first, so the notes to play now are on top.
    for (let i = steps.length - 1; i >= 0; i--) {
      const s = steps[i];
      tiles(s, (x, y, w, h, m, k, bottom) => {
        const done = s.state === 'done' || s.got.has(m), left = s.hands?.[k] === 'L', now = run.demo ? sounding(s, k) : s === next;
        box(x, y, w, h, Math.min(9, w / 3), done ? '#37d892' : now ? (left ? '#6fe3ff' : '#ffd23f') : left ? '#4f9fd6' : s.hands ? '#b9a566' : '#8ea6f5');
        if (h < 15 || w < 11) return;
        g.fillStyle = '#14213f';
        const label = s.fingers ? String(s.fingers[k]) : name(m);
        font(Math.min(20, h - 1, w * (label.length > 1 ? 0.55 : w < 22 ? 0.8 : 0.5)));
        g.fillText(label, x + w / 2, bottom - Math.min(18, h / 2));
      });
    }
    g.restore();
  } else {
    run.trail = run.trail.filter((t) => now - t.t < 6000);
    for (const t of run.trail) {
      const age = Math.max(0, now - t.t) / 6000;
      g.globalAlpha = 1 - age;
      for (const m of t.notes) {
        const { x, w } = keyRect(m, view, ww);
        box(x + 1, top - 22 - age * top, w - 2, 16, 5, '#ffd23f');
      }
      g.globalAlpha = 1;
    }
  }

  // keyboard
  const down = new Map(); // the keys the app is holding
  if (run.demo && !run.over) for (let i = Math.max(0, run.i - 40); i <= run.i; i++) steps[i].notes.forEach((m, k) => { if (sounding(steps[i], k)) down.set(m, steps[i].hands?.[k] === 'L' ? 'left' : 'next'); });
  const look = (m) => {
    if (run.demo) return down.get(m) || '';
    const f = run.flashes.get(m);
    if (f && f.until > now) return f.kind;
    if (next?.got.has(m)) return 'right';
    if (next?.notes.includes(m)) return next.hands?.[next.notes.indexOf(m)] === 'L' ? 'left' : 'next';
    return '';
  };
  const FILL = { right: '#37d892', wrong: '#ff7a66', next: '#ffd23f', left: '#6fe3ff' };
  for (const m of whites) {
    const { x } = keyRect(m, view, ww);
    box(x + 1, top, ww - 2, keyH - 4, [0, 0, 7, 7], FILL[look(m)] || '#fffdf5');
    if (ww >= 26 || m % 12 === 0) {
      g.fillStyle = '#14213f';
      font(Math.min(18, Math.max(11, ww * 0.42)), 600);
      g.fillText(ww >= 26 ? name(m) : 'C', x + ww / 2, H - 22);
    }
  }
  for (const m of blacks) {
    const { x, w } = keyRect(m, view, ww);
    box(x, top, w, keyH * 0.6, [0, 0, 5, 5], FILL[look(m)] || '#101a3a');
  }
  g.fillStyle = '#d6304a'; // the felt strip above the keys
  g.fillRect(0, top - 3, W, 4);
}
