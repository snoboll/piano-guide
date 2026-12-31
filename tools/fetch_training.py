"""Fetch training audio from MAESTRO v3 (CC BY-NC-SA 4.0) as 16 kHz mono.

Takes the first SECONDS of many recordings from the official training split,
spread over all years (= different pianos and halls). Recordings used by our
own tests in datasets/maestro are left out.
usage: .venv/bin/python -I tools/fetch_training.py <outdir> <testdir> [recordings]
"""
import io, json, csv, struct, sys, zlib, zipfile, urllib.request, os, glob, time
import numpy as np
from scipy.signal import resample_poly
from concurrent.futures import ThreadPoolExecutor

BASE = "https://storage.googleapis.com/magentadata/datasets/maestro/v3.0.0/"
AUDIO, MIDI = BASE + "maestro-v3.0.0.zip", BASE + "maestro-v3.0.0-midi.zip"
SECONDS = 120
out, tests = sys.argv[1:3]
count = int(sys.argv[3]) if len(sys.argv) > 3 else 240
os.makedirs(out, exist_ok=True)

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

def zip_index():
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
    return index

def fetch(job):
    k, r = job
    pid = f"{r['split'][:2]}{k:03d}-{r['year']}"
    if os.path.exists(os.path.join(out, pid + ".json")): return 0
    for attempt in range(3):
        try: return fetch_once(pid, r)
        except Exception as e: err = e; time.sleep(2 + 4 * attempt)
    print("skipped", pid, err, flush=True); return 0

def fetch_once(pid, r):
    notes = notes_of(mz.read(where[r["midi_filename"]]))
    method, csz, off = index[r["audio_filename"]]
    h = get(AUDIO, off, off + 29); start = off + 30 + sum(struct.unpack("<HH", h[26:30]))
    z = zlib.decompressobj(-15) if method == 8 else None
    pcm, pos, need, used = bytearray(), start, 1 << 20, 0
    while len(pcm) < need and pos < start + csz:
        b = get(AUDIO, pos, min(pos + (4 << 20), start + csz) - 1); pos += len(b); used += len(b)
        pcm += z.decompress(b) if z else b
        ch, rate = struct.unpack("<HI", pcm[22:28]); need = 200 + SECONDS * rate * ch * 2
    d = pcm.find(b"data") + 8
    raw = bytes(pcm[d:d + SECONDS * rate * ch * 2]); raw = raw[:len(raw) // (2 * ch) * 2 * ch]
    x = np.frombuffer(raw, np.int16).reshape(-1, ch).mean(1) / 32768
    g = np.gcd(16000, rate); y = resample_poly(x, 16000 // g, rate // g)
    y = y / max(1e-6, np.abs(y).max()) * 0.9
    (y * 32767).astype(np.int16).tofile(os.path.join(out, pid + ".s16"))
    dur = len(y) / 16000
    json.dump(dict(source=r["audio_filename"], seconds=dur, notes=[n for n in notes if n[0] < dur]), open(os.path.join(out, pid + ".json"), "w"))
    return used

mz = zipfile.ZipFile(io.BytesIO(get(MIDI)))
names = mz.namelist()
rows = list(csv.DictReader(io.TextIOWrapper(mz.open(next(n for n in names if n.endswith(".csv"))), "utf-8")))
where = {n.split("/", 1)[1]: n for n in names if "/" in n}
used_titles = set()
for f in glob.glob(os.path.join(tests, "*.json")): used_titles.add(json.load(open(f))["source"])
rows = [r for r in rows if r["audio_filename"] not in used_titles]
def spread(split, n):
    by = {}
    for r in sorted((r for r in rows if r["split"] == split), key=lambda r: zlib.crc32(r["audio_filename"].encode())): by.setdefault(r["year"], []).append(r)
    res = []
    while len(res) < n and any(by.values()):
        for y in sorted(by):
            if by[y] and len(res) < n: res.append(by[y].pop(0))
    return res
index = zip_index()
jobs = list(enumerate(spread("train", count))) + list(enumerate(spread("validation", 12)))
t0, total, done = time.time(), 0, 0
with ThreadPoolExecutor(8) as ex:
    for used in ex.map(fetch, jobs):
        total += used; done += 1
        if done % 10 == 0: print(f"{done}/{len(jobs)} recordings, {total / 1e9:.2f} GB in {time.time() - t0:.0f} s", flush=True)
print("done")
