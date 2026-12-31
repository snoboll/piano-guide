"""Fetch a small sample of MAESTRO v3 (Google Magenta, CC BY-NC-SA 4.0).

Real performances with MIDI recorded by the piano itself. The full set is
108 GB, so this reads single files out of the remote zip and stops after the
first SECONDS of each. Output: mono 16-bit samples plus the true notes.
usage: python3 -I tools/fetch_maestro.py <outdir> [pieces]
"""
import io, json, csv, struct, sys, zlib, zipfile, urllib.request, os
from array import array
from concurrent.futures import ThreadPoolExecutor

BASE = "https://storage.googleapis.com/magentadata/datasets/maestro/v3.0.0/"
AUDIO, MIDI = BASE + "maestro-v3.0.0.zip", BASE + "maestro-v3.0.0-midi.zip"
SECONDS = 70
out, count = sys.argv[1], int(sys.argv[2]) if len(sys.argv) > 2 else 36

def get(url, a=None, b=None):
    h = {} if a is None else {"Range": f"bytes={a}-{b}"}
    with urllib.request.urlopen(urllib.request.Request(url, headers=h), timeout=120) as r:
        if a is not None and r.status != 206: raise RuntimeError("range not honoured")
        return r.read()

def notes_of(data):
    """(onset, offset, pitch, velocity) in seconds from a standard MIDI file."""
    tracks, div = struct.unpack(">HH", data[10:14])
    pos, ev = 14, []
    for _ in range(tracks):
        n = struct.unpack(">I", data[pos + 4:pos + 8])[0]
        i, end, t, run = pos + 8, pos + 8 + n, 0, 0
        def var(i):
            v = 0
            while True:
                c = data[i]; i += 1; v = v << 7 | c & 127
                if c < 128: return v, i
        while i < end:
            d, i = var(i); t += d
            if data[i] & 128: run = data[i]; i += 1
            if run == 0xFF:
                kind = data[i]; n, i = var(i + 1)
                if kind == 0x51: ev.append((t, 0, "tempo", int.from_bytes(data[i:i + n], "big"), 0))
                i += n
            elif run in (0xF0, 0xF7): n, i = var(i); i += n
            elif run >> 4 in (0xC, 0xD): i += 1
            else:
                if run >> 4 in (8, 9):
                    on = run >> 4 == 9 and data[i + 1] > 0
                    ev.append((t, 2 if on else 1, "on" if on else "off", data[i], data[i + 1]))
                i += 2
        pos = end
    ev.sort(key=lambda e: e[:2])
    res, live, sec, last, tempo = [], {}, 0.0, 0, 500000
    for t, _, k, p, v in ev:
        sec += (t - last) * tempo / 1e6 / div; last = t
        if k == "tempo": tempo = p
        elif k == "on": live.setdefault(p, []).append((sec, v))
        elif live.get(p):
            s, w = live[p].pop(0); res.append((round(s, 4), round(sec, 4), p, w))
    return sorted(res)

def clear_moments(notes):
    """How many small groups of notes start with a gap on either side."""
    on = [n[0] for n in notes if n[0] < SECONDS - 1]; groups = []
    for s in on:
        if groups and s - groups[-1][0] < 0.05: groups[-1].append(s)
        else: groups.append([s])
    return sum(1 for a, g, b in zip(groups, groups[1:], groups[2:]) if len(g) <= 4 and g[0] - a[-1] > 0.2 and b[0] - g[-1] > 0.2)

mz = zipfile.ZipFile(io.BytesIO(get(MIDI)))
names = mz.namelist()
rows = list(csv.DictReader(io.TextIOWrapper(mz.open(next(n for n in names if n.endswith(".csv"))), "utf-8")))
where = {n.split("/", 1)[1]: n for n in names if "/" in n}
cand = []
for r in rows:
    notes = notes_of(mz.read(where[r["midi_filename"]]))
    cand.append((clear_moments(notes), r, notes))
cand.sort(key=lambda c: -c[0])
picked, titles, years = [], set(), {}
for c, r, notes in cand:
    if r["canonical_title"] in titles or years.get(r["year"], 0) >= count // 7 + 1: continue
    titles.add(r["canonical_title"]); years[r["year"]] = years.get(r["year"], 0) + 1
    picked.append((c, r, notes))
    if len(picked) == count: break

# Remote zip: read only its index, then only the parts we need.
req = urllib.request.Request(AUDIO, method="HEAD")
size = int(urllib.request.urlopen(req, timeout=60).headers["Content-Length"])
tail = get(AUDIO, size - 70000, size - 1)
loc = tail.rfind(b"PK\x06\x07"); eocd64 = struct.unpack("<Q", tail[loc + 8:loc + 16])[0]
e = get(AUDIO, eocd64, eocd64 + 55); cdsize, cdoff = struct.unpack("<QQ", e[40:56])
cd = get(AUDIO, cdoff, cdoff + cdsize - 1); index, i = {}, 0
while cd[i:i + 4] == b"PK\x01\x02":
    method = struct.unpack("<H", cd[i + 10:i + 12])[0]
    csz, usz, nl, xl, cl = struct.unpack("<IIHHH", cd[i + 20:i + 34]); off = struct.unpack("<I", cd[i + 42:i + 46])[0]
    name = cd[i + 46:i + 46 + nl].decode(); x = cd[i + 46 + nl:i + 46 + nl + xl]; j = 0
    while j + 4 <= len(x):
        hid, hl = struct.unpack("<HH", x[j:j + 4]); b = x[j + 4:j + 4 + hl]; j += 4 + hl
        if hid == 1:
            q = 0
            if usz == 0xFFFFFFFF: usz = struct.unpack("<Q", b[q:q + 8])[0]; q += 8
            if csz == 0xFFFFFFFF: csz = struct.unpack("<Q", b[q:q + 8])[0]; q += 8
            if off == 0xFFFFFFFF: off = struct.unpack("<Q", b[q:q + 8])[0]
    index[name.split("/", 1)[-1]] = (method, csz, off); i += 46 + nl + xl + cl

def fetch(job):
    k, (c, r, notes) = job
    method, csz, off = index[r["audio_filename"]]
    h = get(AUDIO, off, off + 29); start = off + 30 + sum(struct.unpack("<HH", h[26:30]))
    z = zlib.decompressobj(-15) if method == 8 else None
    pcm, pos, need, used = bytearray(), start, 1 << 20, 0
    while len(pcm) < need and pos < start + csz:
        b = get(AUDIO, pos, min(pos + (4 << 20), start + csz) - 1); pos += len(b); used += len(b)
        pcm += z.decompress(b) if z else b
        ch, rate = struct.unpack("<HI", pcm[22:28]); need = 200 + SECONDS * rate * ch * 2
    d = pcm.find(b"data") + 8
    a = array("h"); raw = bytes(pcm[d:d + SECONDS * rate * ch * 2]); a.frombytes(raw[:len(raw) // (2 * ch) * 2 * ch])
    mono = array("h", ((sum(a[q:q + ch])) // ch for q in range(0, len(a), ch)))
    pid = f"{k:02d}-{r['year']}"
    with open(os.path.join(out, pid + ".s16"), "wb") as f: mono.tofile(f)
    info = dict(id=pid, composer=r["canonical_composer"], title=r["canonical_title"], source=r["audio_filename"], rate=rate, clear=c,
                notes=[n for n in notes if n[0] < SECONDS])
    json.dump(info, open(os.path.join(out, pid + ".json"), "w"))
    return used, f"{pid} {rate} Hz, {c} clear moments: {r['canonical_composer'][:28]} - {r['canonical_title'][:48]}"

with ThreadPoolExecutor(6) as ex:
    total = 0
    for used, line in ex.map(fetch, enumerate(picked)): total += used; print(line, flush=True)
print(f"audio downloaded: {total / 1e6:.0f} MB")
lic = [n for n in names if "LICENSE" in n.upper()]
if lic: open(os.path.join(out, "LICENSE.txt"), "wb").write(mz.read(lic[0])); print(mz.read(lic[0])[:160].decode("utf-8", "replace"))
