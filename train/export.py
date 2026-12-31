"""Writes the trained network to app/net.bin with batch norms folded in, plus a
short check file so test/net.mjs can prove the app computes the same answers.
usage: .venv/bin/python train/export.py <model.pt> <out.bin> [check dir]"""
import sys, os, json, struct
import numpy as np, torch
sys.path.insert(0, os.path.dirname(__file__)); from net import *
net = Net(); net.load_state_dict(torch.load(sys.argv[1], map_location='cpu')); net.eval(); T = {}
g = lambda p: p.detach().numpy().astype(np.float32)
def folded(conv, bn):
    s = g(bn.weight) / np.sqrt(g(bn.running_var) + bn.eps); return g(conv.weight) * s[:, None, None, None], (g(conv.bias) - g(bn.running_mean)) * s + g(bn.bias)
# network input channels are window-major; the app stores overtone-major
W, B = folded(net.c1, net.n1); K = len(WINS); S = len(SHIFTS)
order = [s * K + k for s in range(S) for k in range(K)]   # torch.cat of (window) pairs per shift
T['c1w'] = W[:, order].transpose(2, 3, 1, 0); T['c1b'] = B
W, B = folded(net.c2, net.n2); T['c2w'] = W.transpose(2, 3, 1, 0); T['c2b'] = B
for k in range(4):
    W, B = folded(net.fr[k], net.norm[k]); T[f'fr{k}w'] = W.transpose(2, 3, 1, 0); T[f'fr{k}b'] = B
    T[f'tm{k}w'] = g(net.tm[k].weight)[:, 0, :, 0].T; T[f'far{k}w'] = g(net.far[k].weight)[:, 0, 0, :].T
    T[f'dep{k}b'] = g(net.tm[k].bias) + g(net.far[k].bias)
T['gi'] = g(net.gru.weight_ih_l0).T; T['gb'] = g(net.gru.bias_ih_l0); T['gh'] = g(net.gru.weight_hh_l0).T; T['ghb'] = g(net.gru.bias_hh_l0)
T['ow'] = g(net.out.weight); T['ob'] = g(net.out.bias)
for k, (n, f) in enumerate(WINS):
    w = window(n, f); T[f'w{k}'] = w / w.sum() * 2; M = filters(n); fr, ct, v = [], [], []
    for r in M:
        i = np.nonzero(r)[0]; a, b = (i[0], i[-1] + 1) if len(i) else (0, 0); fr.append(a); ct.append(b - a); v.append(r[a:b])
    T[f'from{k}'] = np.array(fr); T[f'count{k}'] = np.array(ct); T[f'val{k}'] = np.concatenate(v)
def pack(at):
    t = {}
    for n, a in T.items(): t[n] = [at, int(a.size)]; at += a.size * 4
    return json.dumps(dict(shifts=SHIFTS, delays=DELAYS, ch1=CH1, ch=CH, grid=GRID, wins=WINS, tensors=t), separators=(',', ':')).encode()
size = 8192; h = pack(4 + size); assert len(h) <= size
open(sys.argv[2], 'wb').write(struct.pack('<I', size) + h.ljust(size) + b''.join(np.ascontiguousarray(a, dtype=np.float32).tobytes() for a in T.values()))
print('wrote', sys.argv[2], os.path.getsize(sys.argv[2]) // 1024, 'KB')
if len(sys.argv) > 3:
    x = np.fromfile(sys.argv[3] + '/in.f32', np.float32)[None]
    with torch.no_grad(): p = torch.sigmoid(net(Features()(torch.tensor(x))))[0].numpy()
    p.astype(np.float32).tofile(sys.argv[3] + '/out.f32')
