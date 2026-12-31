// Reads .mid, .musicxml and .mxl files into the app's score format:
// { beats: [per bar, beat length], tempo, R: [[start, length, key]...], L: [...] }
// Times are in quarter notes. R and L are the right and left hand.

export async function readScore(name, buffer) {
  const b = new Uint8Array(buffer);
  if (b[0] === 0x4d && b[1] === 0x54 && b[2] === 0x68) return readMidi(b);
  let text;
  if (b[0] === 0x50 && b[1] === 0x4b) text = await fromZip(b);
  else text = new TextDecoder(b[0] === 0xff ? 'utf-16le' : b[0] === 0xfe ? 'utf-16be' : 'utf-8').decode(b);
  if (!text.includes('<score-partwise')) throw new Error('unknown file');
  return readXml(text);
}

export function readMidi(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const count = v.getUint16(10), div = v.getUint16(12);
  if (div & 0x8000) throw new Error('unsupported timing');
  const tracks = [];
  let sig = null, tempo = null, at = 14;
  for (let t = 0; t < count && at + 8 <= b.length; t++) {
    const size = v.getUint32(at + 4), end = Math.min(b.length, at + 8 + size);
    if (v.getUint32(at) !== 0x4d54726b) { at = end; t--; continue; }
    let i = at + 8, time = 0, run = 0, label = '';
    const live = new Map(), byCh = new Map();
    const num = () => { let n = 0, c; do { c = b[i++]; n = (n << 7) | (c & 127); } while (c & 128); return n; };
    while (i < end) {
      time += num();
      if (b[i] & 128) run = b[i++];
      if (run === 0xff) {
        const kind = b[i++], len = num();
        if (kind === 3 && !label) label = new TextDecoder('latin1').decode(b.subarray(i, i + len));
        if (kind === 0x58 && !sig) sig = [b[i], 4 / 2 ** b[i + 1]];
        if (kind === 0x51 && !tempo) tempo = 6e7 / ((b[i] << 16) | (b[i + 1] << 8) | b[i + 2]);
        i += len;
      } else if (run === 0xf0 || run === 0xf7) i += num();
      else {
        const hi = run >> 4, ch = run & 15, key = b[i++];
        if (hi === 12 || hi === 13) continue;
        const vel = b[i++];
        if (hi !== 8 && hi !== 9) continue;
        if (ch === 9) continue; // drums
        const id = ch * 128 + key;
        const open = live.get(id);
        if (open !== undefined) {
          const list = byCh.get(ch) || byCh.set(ch, []).get(ch);
          if (time > open) list.push([open / div, (time - open) / div, key]);
          live.delete(id);
        }
        if (hi === 9 && vel) live.set(id, time);
      }
    }
    for (const [ch, notes] of byCh) if (notes.length) tracks.push({ label, ch, notes });
    at = end;
  }
  if (!tracks.length) throw new Error('no notes');
  return finish(hands(tracks), sig, tempo);
}

// Which tracks belong to which hand: by name if it says so, else by pitch.
function hands(tracks) {
  const mean = (l) => l.reduce((s, n) => s + n[2], 0) / l.length;
  const side = (t) => (/(right|upper|treble|\brh\b|soprano|melod|höger|voca)/i.test(t.label) ? 'R' : /(left|lower|bass|\blh\b|vänster)/i.test(t.label) ? 'L' : '');
  const R = [], L = [];
  const named = tracks.map(side);
  if (named.includes('R') && named.includes('L')) {
    const r = mean(tracks.filter((_, i) => named[i] === 'R').flatMap((t) => t.notes)), l = mean(tracks.filter((_, i) => named[i] === 'L').flatMap((t) => t.notes));
    tracks.forEach((t, i) => { const s = named[i] || (mean(t.notes) > (r + l) / 2 ? 'R' : 'L'); (s === 'R' ? R : L).push(...t.notes); });
    return { R, L };
  }
  if (tracks.length > 1) {
    const sorted = [...tracks].sort((a, b) => mean(b.notes) - mean(a.notes));
    const top = mean(sorted[0].notes), low = mean(sorted.at(-1).notes);
    if (top - low > 7) {
      for (const t of tracks) (Math.abs(mean(t.notes) - top) <= Math.abs(mean(t.notes) - low) ? R : L).push(...t.notes);
      return { R, L };
    }
  }
  return split(tracks.flatMap((t) => t.notes));
}

// One line of music for both hands: cut each moment at its widest gap,
// staying close to where the hands were.
export function split(notes) {
  const R = [], L = [], groups = new Map();
  for (const n of notes) { const k = Math.round(n[0] * 12); (groups.get(k) || groups.set(k, []).get(k)).push(n); }
  let cut = 59.5;
  for (const k of [...groups.keys()].sort((a, b) => a - b)) {
    const g = groups.get(k).sort((a, b) => a[2] - b[2]);
    let best = null, score = -Infinity;
    for (let i = 0; i <= g.length; i++) {
      const lo = i ? g[i - 1][2] : g[0][2] - 12, hi = i < g.length ? g[i][2] : g.at(-1)[2] + 12;
      const mid = (lo + hi) / 2, reach = Math.max(i ? g[i - 1][2] - g[0][2] : 0, i < g.length ? g.at(-1)[2] - g[i][2] : 0);
      const s = Math.min(hi - lo, 12) * 0.5 - Math.abs(mid - cut) * 0.6 - Math.abs(mid - 59.5) * 0.35 - Math.max(0, reach - 14) * 3;
      if (s > score) { score = s; best = i; }
    }
    L.push(...g.slice(0, best)); R.push(...g.slice(best));
    if (best > 0 && best < g.length) cut = cut * 0.7 + ((g[best - 1][2] + g[best][2]) / 2) * 0.3;
  }
  return { R, L };
}

function finish({ R, L }, sig, tempo) {
  const tidy = (list) => {
    const seen = new Map();
    for (const [s, d, k] of list) {
      // Written notes fall on a grid; snap to 24ths of a beat (16ths and triplets).
      const at = Math.round(s * 24) / 24, len = Math.max(1 / 24, Math.round(d * 24) / 24), id = `${at}/${k}`;
      seen.set(id, [+at.toFixed(3), +Math.max(len, seen.get(id)?.[1] || 0).toFixed(3), k]);
    }
    return [...seen.values()].sort((a, b) => a[0] - b[0] || a[2] - b[2]);
  };
  R = tidy(R); L = tidy(L);
  const inR = new Set(R.map((n) => `${n[0]}/${n[2]}`));
  L = L.filter((n) => !inR.has(`${n[0]}/${n[2]}`)); // the same key cannot be pressed by both hands
  if (!R.length) [R, L] = [L, R];
  return { beats: sig || [4, 1], tempo: Math.round(Math.min(240, Math.max(30, tempo || 100))), R, L };
}

// --- sheet music files ----------------------------------------------------
async function fromZip(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let e = b.length - 22;
  while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('broken file');
  const files = {};
  for (let i = 0, at = v.getUint32(e + 16, true); i < v.getUint16(e + 10, true); i++) {
    const n = v.getUint16(at + 28, true), name = new TextDecoder().decode(b.subarray(at + 46, at + 46 + n));
    files[name] = { how: v.getUint16(at + 10, true), size: v.getUint32(at + 20, true), at: v.getUint32(at + 42, true) };
    at += 46 + n + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
  }
  const name = Object.keys(files).find((f) => !f.startsWith('META-INF') && /\.(musicxml|xml)$/i.test(f));
  if (!name) throw new Error('no score inside');
  const f = files[name], start = f.at + 30 + v.getUint16(f.at + 26, true) + v.getUint16(f.at + 28, true);
  const data = b.subarray(start, start + f.size);
  if (f.how === 0) return new TextDecoder().decode(data);
  return new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
}

const STEP = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
export function readXml(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('broken file');
  const parts = [...doc.querySelectorAll('score-partwise > part')];
  let sig = null, tempo = null;
  const tempoTag = doc.querySelector('sound[tempo]');
  if (tempoTag) tempo = +tempoTag.getAttribute('tempo');
  const read = (part) => {
    const staves = {}, open = {};
    let div = 1, shift = 0, bar = 0;
    for (const m of part.children) {
      let t = bar, longest = bar, last = bar;
      for (const el of m.children) {
        const val = (q) => +(el.querySelector(q)?.textContent ?? NaN);
        if (el.tagName === 'attributes') {
          div = val('divisions') || div;
          if (el.querySelector('transpose')) shift = (val('transpose > chromatic') || 0) + 12 * (val('transpose > octave-change') || 0);
          if (el.querySelector('time') && !sig) sig = [val('time > beats'), 4 / val('time > beat-type')];
        } else if (el.tagName === 'backup') t -= val('duration') / div;
        else if (el.tagName === 'forward') t += val('duration') / div;
        else if (el.tagName === 'note') {
          const chord = el.querySelector(':scope > chord'), d = (val(':scope > duration') || 0) / div, s = chord ? last : t;
          const staff = val(':scope > staff') || 1, p = el.querySelector(':scope > pitch');
          if (p && d) {
            const key = 12 * (+p.querySelector('octave').textContent + 1) + STEP[p.querySelector('step').textContent] + (+(p.querySelector('alter')?.textContent || 0)) + shift;
            const ties = [...el.querySelectorAll(':scope > tie')].map((x) => x.getAttribute('type')), id = `${staff}/${key}`;
            if (ties.includes('stop') && open[id]) open[id][1] = s + d - open[id][0];
            else (staves[staff] ||= []).push(open[id] = [s, d, key]);
            if (!ties.includes('start')) delete open[id];
          }
          if (!chord) { last = t; t += d; }
        }
        longest = Math.max(longest, t);
      }
      bar = longest;
    }
    return staves;
  };
  const all = parts.map(read);
  // A piano part has two staves. Without one, the first part is the tune.
  const piano = all.find((s) => s[1] && s[2]);
  if (piano) return finish({ R: piano[1], L: piano[2] }, sig, tempo);
  const tracks = all.flatMap((s) => Object.values(s)).map((notes) => ({ label: '', ch: 0, notes }));
  if (!tracks.length) throw new Error('no notes');
  return finish(hands(tracks), sig, tempo);
}
