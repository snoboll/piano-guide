"""Makes beginner-style practice audio with exact labels, using the piano built
into macOS: repeated keys, slow single notes, close chords, held notes.
usage: .venv/bin/python -I train/practice.py <render binary> <tmpdir> <outdir>
"""
import os, sys, json, subprocess, random
import numpy as np
from scipy.signal import resample_poly
from concurrent.futures import ThreadPoolExecutor
binary, tmp, out = sys.argv[1:4]
os.makedirs(tmp, exist_ok=True); os.makedirs(out, exist_ok=True)
SCENES, DUR = 96, 60
rnd = random.Random(7)
SHAPES = [(0,4,7),(0,3,7),(0,5,9),(0,3,8),(0,4,9),(0,5,8),(0,4),(0,3),(0,7),(0,5),(0,12),(0,2),(0,1),(0,4,7,12),(0,4,7,10),(0,3,6)]
MAJOR = [0,2,4,5,7,9,11]
def scene():
    t, ev, low = 0.6, [], rnd.randint(-3, 3)
    while t < DUR - 2:
        style = rnd.choice(["repeat","repeat","tune","tune","chords","chords","jump","hands"])
        root = rnd.randint(43, 74); soft = rnd.randint(25, 100)
        vel = lambda: max(15, min(120, soft + rnd.randint(-18, 18)))
        gap = rnd.choice([0.18,0.25,0.35,0.5,0.7,1.0,1.4]) if style != "chords" else rnd.choice([0.4,0.6,0.9,1.3])
        hold = rnd.choice([0.3,0.7,0.95,1.0,1.6])
        for i in range(rnd.randint(4, 14)):
            if t > DUR - 2: break
            if style == "repeat": ns = [root]; g = gap; L = min(hold, 0.93) * gap
            elif style == "tune": ns = [root + low + rnd.choice([0,12][:1 + (rnd.random() < .1)]) + MAJOR[(i * rnd.choice([1,2]) + rnd.randint(0, 2)) % 7]]; g = gap; L = hold * gap
            elif style == "jump": ns = [rnd.randint(36, 90)]; g = gap; L = hold * gap
            elif style == "chords": b = root + rnd.choice([0,0,5,7,-1,2]); ns = [b + d for d in rnd.choice(SHAPES)]; g = gap; L = min(hold, .95) * gap
            else: ns = [root + rnd.choice(MAJOR), root - rnd.choice([12,14,17,19,24])] if i % 2 == 0 else [root + rnd.choice(MAJOR)]; g = gap; L = hold * gap
            roll = rnd.choice([0,0,.01,.02,.04]) ; v = vel()
            for k, n in enumerate(ns):
                if 33 <= n <= 96: ev.append((t + k * roll * rnd.random(), n, max(12, min(120, v + rnd.randint(-12, 12))), max(.08, L)))
            t += g * rnd.uniform(.93, 1.07)
        t += rnd.choice([0, .4, 1.5])
    # one key cannot be pressed again while it is still down
    ev.sort(); last = {}
    for i, (s, n, v, L) in enumerate(ev):
        j = last.get(n)
        if j is not None and ev[j][0] + ev[j][3] > s - .03: ev[j] = (*ev[j][:3], max(.04, s - .03 - ev[j][0]))
        last[n] = i
    keep, seen = [], {}
    for e in ev:
        if e[0] - seen.get(e[1], -9) > .1: keep.append(e); seen[e[1]] = e[0]
    return keep
jobs = [(f"pr{i:03d}", rnd.choice([0,0,1,2,3]), rnd.randint(-25, 25), scene()) for i in range(SCENES)]
def render(part):
    k, js = part; txt = os.path.join(tmp, f"ev{k}.txt")
    open(txt, "w").write("\n".join(l for n, p, c, ev in js for l in [f"SCENE {n} {DUR} {p} {c}"] + [f"{a:.4f} {b} {v} {d:.3f}" for a, b, v, d in ev]))
    subprocess.run([binary, txt, tmp], check=True, stderr=subprocess.DEVNULL)
    for n, p, c, ev in js:
        f = os.path.join(tmp, n + ".f32"); y = resample_poly(np.fromfile(f, np.float32), 1, 3); y = y / np.abs(y).max() * .9
        (y * 32767).astype(np.int16).tofile(os.path.join(out, n + ".s16")); os.remove(f)
        json.dump(dict(source="practice", seconds=len(y) / 16000, notes=[[round(a, 4), round(a + d, 4), b, v] for a, b, v, d in ev]), open(os.path.join(out, n + ".json"), "w"))
with ThreadPoolExecutor(4) as ex: list(ex.map(render, [(k, jobs[k::4]) for k in range(4)]))
print(len(jobs), "scenes,", sum(len(j[3]) for j in jobs), "notes")
