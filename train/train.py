"""Trains the listening network. usage: .venv/bin/python train/train.py <out.pt> [steps] [resume.pt]
Validation uses pieces from MAESTRO's own validation split, never trained on."""
import sys, os, glob, json, time, math
import numpy as np, torch, torch.nn.functional as F
sys.path.insert(0, os.path.dirname(__file__)); from net import *
out, steps = sys.argv[1], int(sys.argv[2]) if len(sys.argv) > 2 else 4000
root = os.path.join(os.path.dirname(__file__), '../datasets')
dev = torch.device('mps' if torch.backends.mps.is_available() else 'cpu')
rng = np.random.default_rng(int(os.environ.get('SEED', 1))); SEG, BATCH = 4 * SR, 24

def load(pat):
    r = []
    for f in sorted(glob.glob(os.path.join(root, pat))):
        j = json.load(open(f)); x = np.fromfile(f[:-5] + '.s16', np.int16)
        r.append((x, np.array([n[:4] for n in j['notes']], np.float32).reshape(-1, 4)))
    return r
real, practice, val = load('train/tr*.json'), load('train/pr*.json'), load('train/va*.json')
speech = np.concatenate([np.fromfile(f, np.int16) for f in sorted(glob.glob(os.path.join(root, 'speech/*.s16')))]).astype(np.float32) / 32768
print(f"{len(real)} real recordings, {len(practice)} practice scenes, {len(val)} for validation, on {dev}", flush=True)

def labels(notes, t0, T, shift=0):
    """heads: struck DELAYS[k] frames ago; last one: key is down"""
    y = np.zeros((T, NOTES, len(DELAYS) + 1), np.float32)
    for on, off, p, _ in notes:
        n = int(p) - LOW + shift
        if not 0 <= n < NOTES: continue
        f = (on - t0) * SR / HOP                    # strike time in frames
        for k, D in enumerate(DELAYS):
            a = math.ceil(f + D - 1)                # first frame that has heard D frames of it
            if a + 2 > 0 and a < T: y[max(0, a):a + 2, n, k] = 1
        a, b = max(0, math.ceil(f)), min(T, int((off - t0) * SR / HOP))
        if b > a: y[a:b, n, -1] = 1
    return y

def cut(src):
    x, notes = src[rng.integers(len(src))]
    s = int(rng.integers(0, len(x) - SEG)); t0 = s / SR
    m = (notes[:, 1] > t0) & (notes[:, 0] < t0 + SEG / SR)
    return x[s:s + SEG].astype(np.float32) / 32768, labels(notes[m], t0, SEG // HOP)

freqs = torch.fft.rfftfreq(SEG * 2, 1 / SR).to(dev)
def colour(B, amount):
    """random smooth tone curves, in log gain"""
    lf = torch.log2(freqs.clamp(min=20) / 20) / math.log2(400) * 11
    pts = torch.randn(B, 13, device=dev) * amount; i = lf.long().clamp(0, 11); a = lf - i
    return pts[:, i] * (1 - a) + pts[:, i + 1] * a
def roughen(x):
    """make clean recordings sound like a phone or laptop in a living room"""
    B = len(x); u = lambda a, b: torch.rand(B, 1, device=dev) * (b - a) + a
    X = torch.fft.rfft(x, SEG * 2)
    cut_hz = 2 ** u(math.log2(25), math.log2(280)); order = u(1, 3)
    X = X * torch.exp(colour(B, .45)) / torch.sqrt(1 + (cut_hz / freqs.clamp(min=1)) ** (2 * order))
    n = int(.5 * SR); t = torch.arange(n, device=dev) / SR           # room echo
    ir = torch.randn(B, n, device=dev) * torch.exp(-t * 6.9 / u(.1, .7)) * (t > .002)
    ir = ir / ir.square().sum(1, keepdim=True).sqrt() * u(0, .7) * (torch.rand(B, 1, device=dev) < .7); ir[:, 0] = 1
    y = torch.fft.irfft(X * torch.fft.rfft(ir, SEG * 2), SEG * 2)[:, :SEG]
    y = y / y.abs().amax(1, keepdim=True).clamp(min=1e-3)
    k = torch.rand(B, device=dev) < .3                               # knocks of keys, dampers, pedal, bench
    th = torch.zeros_like(y); tt = torch.arange(4000, device=dev) / SR
    for b in torch.nonzero(k).flatten().tolist():
        for _ in range(int(rng.integers(1, 7))):
            p = int(rng.integers(0, SEG - 4000)); c = 2 ** rng.uniform(5.5, 9.5)
            z = torch.randn(4000, device=dev); Z = torch.fft.rfft(z); fz = torch.fft.rfftfreq(4000, 1 / SR).to(dev)
            z = torch.fft.irfft(Z / (1 + ((fz - c) / (c * .6)) ** 2), 4000) * torch.exp(-tt / rng.uniform(.008, .05)) * (tt * 400).clamp(max=1)
            th[b, p:p + 4000] += z / z.abs().max() * 10 ** rng.uniform(-2.3, -.7)
    y = y + th
    N = torch.fft.rfft(torch.randn(B, SEG, device=dev), SEG * 2) * torch.exp(colour(B, .8)) / freqs.clamp(min=20) ** u(0, 1)
    N = torch.fft.irfft(N, SEG * 2)[:, :SEG]; N = N / N.square().mean(1, keepdim=True).sqrt()
    y = y + N * 10 ** u(-4.2, -1.9)
    for b in range(B):
        if rng.random() < .12:
            p = int(rng.integers(0, len(speech) - SEG)); y[b] += torch.tensor(speech[p:p + SEG], device=dev) * 10 ** rng.uniform(-1.5, -.2)
    return y / y.abs().amax(1, keepdim=True) * 10 ** u(-2.1, 0)

def batch():
    xs, ys = zip(*(cut(practice if rng.random() < .3 else real) for _ in range(BATCH)))
    return roughen(torch.tensor(np.stack(xs), device=dev)), torch.tensor(np.stack(ys), device=dev)

def picks(p, thr):
    """frames where a head peaks above thr, at most once in 80 ms: [(frame, note)]"""
    m = F.max_pool1d(p.T[None], 7, 1, 3)[0].T; q = ((p == m) & (p > thr)).nonzero().cpu().numpy()
    return q
def score(net, feat, thrs=(.2, .3, .4, .5, .6, .7)):
    net.eval(); res = {}
    with torch.no_grad():
        for x, notes in val:
            L = min(len(x), 60 * SR) // HOP * HOP; w = torch.tensor(x[:L].astype(np.float32) / 32768 * .4, device=dev)[None]
            w = w + .0008 * torch.randn_like(w); P = torch.sigmoid(net(feat(w))[0])
            ref = [(n[0] * 100, int(n[2]) - LOW) for n in notes if n[0] < L / SR - .1 and 0 <= n[2] - LOW < NOTES]
            for k, D in enumerate(DELAYS):
                for t in thrs:
                    q = picks(P[..., k], t); by = {}
                    for f, n in q: by.setdefault(n, []).append(f - D)
                    tp = 0
                    for f, n in ref:
                        c = by.get(n, []); j = next((j for j, g in enumerate(c) if abs(g - f) <= 4), None)
                        if j is not None: c.pop(j); tp += 1
                    a = res.setdefault((k, t), [0, 0, 0]); a[0] += tp; a[1] += len(q); a[2] += len(ref)
    net.train(); return res

if __name__ == '__main__':
    feat, net = Features().to(dev), Net().to(dev)
    if len(sys.argv) > 3: net.load_state_dict(torch.load(sys.argv[3], map_location=dev))
    opt = torch.optim.AdamW(net.parameters(), 3e-3, weight_decay=1e-3)
    sch = torch.optim.lr_scheduler.OneCycleLR(opt, 4e-3 if len(sys.argv) <= 3 else 1.5e-3, steps, pct_start=.1)
    t0, run = time.time(), 0
    for i in range(1, steps + 1):
        x, y = batch(); o = net(feat(x))[:, 45:]; y = y[:, 45:]      # skip the cold start
        l = F.binary_cross_entropy_with_logits(o[..., :-1], y[..., :-1], pos_weight=torch.tensor(2., device=dev)) + .1 * F.binary_cross_entropy_with_logits(o[..., -1], y[..., -1])
        opt.zero_grad(); l.backward(); torch.nn.utils.clip_grad_norm_(net.parameters(), 1.); opt.step(); sch.step(); run += l.item()
        if i % 50 == 0 and i % 400: print(f"step {i} loss {run / 50:.5f} {time.time() - t0:.0f} s", flush=True)
        if i % 50 == 0: run = 0
        if i % 400 == 0 or i == steps:
            r = score(net, feat); s = []
            for k, D in enumerate(DELAYS):
                t = max((t for kk, t in r if kk == k), key=lambda t: 2 * r[k, t][0] / max(1, r[k, t][1] + r[k, t][2])); a, b, c = r[k, t]
                s.append(f"{D * 10} ms: F1 {200 * a / max(1, b + c):.2f}% (precision {100 * a / max(1, b):.1f}, recall {100 * a / c:.1f}, at {t})")
            print(f"== step {i} | " + " | ".join(s) + f" | {time.time() - t0:.0f} s", flush=True); torch.save(net.state_dict(), out)
