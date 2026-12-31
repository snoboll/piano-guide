"""The listening network and its input features. app/net.js must match this."""
import numpy as np, torch, torch.nn as nn, torch.nn.functional as F
SR, HOP = 16000, 160           # 10 ms steps
WINS = [(4096, 256), (1024, 128)]  # (length, fall): long for pitch, short for timing
LOW, NOTES = 33, 64            # A1 to C7
PER = 3                        # bins per semitone
GRID = 109 * PER               # the input covers A1 up to the 8 kHz limit
SHIFTS = [0, -36] + [round(12 * PER * np.log2(h)) for h in (2, 3, 4, 5, 6, 7, 8)]
DELAYS = [3, 6]                # answer heads: 30 and 60 ms after the strike
CH1, CH = 24, 40

def window(n, fall):
    """Weights recent sound most: a slow rise and a quick fall."""
    r = n - fall
    return np.concatenate([np.sin(np.pi / 2 * (np.arange(r) + .5) / r) ** 2, np.cos(np.pi / 2 * (np.arange(fall) + .5) / fall) ** 2]).astype(np.float32)

def filters(n):
    """Triangles on a scale of PER per semitone, at least one FFT bin wide."""
    fr = np.arange(n // 2 + 1) * SR / n; M = np.zeros((GRID, len(fr)), np.float32)
    for i in range(GRID):
        c = 440 * 2 ** ((LOW + (i - 1) / PER - 69) / 12)
        if c > SR / 2 * .98: continue
        w = max(c * (2 ** (1 / 12 / PER) - 1), SR / n)
        t = np.maximum(0, 1 - np.abs(fr - c) / w); M[i] = t / max(1e-9, t.sum())
    return M

class Features(nn.Module):
    def __init__(s):
        super().__init__()
        for k, (n, f) in enumerate(WINS):
            w = window(n, f); s.register_buffer(f"w{k}", torch.tensor(w / w.sum() * 2)); s.register_buffer(f"m{k}", torch.tensor(filters(n)).T.contiguous())
    def forward(s, x):                       # x: batch, samples -> batch, 2, frames, GRID
        out = []
        for k, (n, _) in enumerate(WINS):
            fr = F.pad(x, (n - HOP, 0)).unfold(1, n, HOP)   # frame t ends at sample (t+1)*HOP
            out.append(torch.log10((torch.fft.rfft(fr * getattr(s, f"w{k}")).abs() @ getattr(s, f"m{k}")) + 1e-5) / 2 + 2)
        return torch.stack(out, 1)

class Net(nn.Module):
    def __init__(s):
        super().__init__()
        s.c1 = nn.Conv2d(len(WINS) * len(SHIFTS), CH1, (3, 5)); s.c2 = nn.Conv2d(CH1, CH, (1, 3), stride=(1, 3))
        s.fr = nn.ModuleList(nn.Conv2d(CH, CH, (1, 5), padding=(0, 2)) for _ in range(4))
        s.tm = nn.ModuleList(nn.Conv2d(CH, CH, (3, 1), dilation=(d, 1), groups=CH) for d in (1, 2, 4, 8))
        s.far = nn.ModuleList(nn.Conv2d(CH, CH, (1, 25), padding=(0, 12), groups=CH) for _ in range(4))  # sees octaves
        s.norm = nn.ModuleList(nn.BatchNorm2d(CH) for _ in range(4)); s.n1 = nn.BatchNorm2d(CH1); s.n2 = nn.BatchNorm2d(CH)
        s.gru = nn.GRU(CH, CH, batch_first=True); s.out = nn.Linear(CH * 2, len(DELAYS) + 1)
        nn.init.constant_(s.out.bias, -4)
    def forward(s, f):
        B, C, T, G = f.shape; w = NOTES * PER + 4; parts = []
        for sh in SHIFTS:                     # line up each note's overtones
            a = sh - 2 ; lo, hi = max(0, a), min(G, a + w)
            parts.append(F.pad(f[..., lo:hi], (lo - a, a + w - hi)))
        x = torch.cat(parts, 1)
        x = F.relu(s.n1(s.c1(F.pad(x, (0, 0, 2, 0)))))
        x = F.relu(s.n2(s.c2(x)))
        for k, d in enumerate((1, 2, 4, 8)):
            y = s.tm[k](F.pad(x, (0, 0, 2 * d, 0))) + s.far[k](x)
            x = x + F.relu(s.norm[k](s.fr[k](y)))
        z = x.permute(0, 3, 2, 1).reshape(B * NOTES, T, CH)
        g, _ = s.gru(z)
        return s.out(torch.cat([z, g], -1)).reshape(B, NOTES, T, -1).permute(0, 2, 1, 3)  # batch, frames, notes, heads
