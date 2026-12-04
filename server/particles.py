"""Couche de particules néon sur fond noir, en boucle parfaite de 40 s (1920x1080, 30 i/s).
Elle est ensuite superposée au fond en mode « écran » par ffmpeg.

  python3 particles.py --style float --color 39ff14 --density 1 --out boucle.mp4
  python3 particles.py --style snow  --color b026ff --density 1 --frame 7.3 --out apercu.png
"""
import argparse, subprocess, sys
import numpy as np

p = argparse.ArgumentParser()
p.add_argument('--style', choices=['float', 'snow', 'rise'], default='float')
p.add_argument('--color', default='39ff14')
p.add_argument('--density', type=float, default=1.0)
p.add_argument('--size', type=float, default=1.0)
p.add_argument('--seed', type=int, default=7)
p.add_argument('--frame', type=float, default=None)
p.add_argument('--out', required=True)
a = p.parse_args()

W, H, FPS, T = 1920, 1080, 30, 40.0
NF = int(FPS * T)
rng = np.random.default_rng(a.seed)
MARGIN = 60.0
SPAN_Y, SPAN_X = H + 2 * MARGIN, W + 2 * MARGIN

# --- couleurs : halo dans la teinte choisie, cœur presque blanc ---------
hexc = a.color.lstrip('#')
NEON = np.array([int(hexc[i:i + 2], 16) / 255 for i in (0, 2, 4)], np.float32)
CORE = NEON * 0.35 + 0.65

# --- sprites lumineux (tailles, décalages sous-pixel) -------------------
RADII = np.geomspace(1.8, 16.0, 14) * a.size
SUB = 4

def make_sprite(r, dx, dy, soft):
    half = int(np.ceil(r * 4.5)) + 1
    yy, xx = np.mgrid[-half:half + 1, -half:half + 1].astype(np.float32)
    d2 = (xx - dx) ** 2 + (yy - dy) ** 2
    core_s = r * (0.45 + 0.5 * soft)
    core = np.exp(-d2 / (2 * core_s ** 2)) * (1.2 - 0.7 * soft)
    halo = np.exp(-d2 / (2 * (r * 1.9) ** 2)) * 0.55
    return core[..., None] * CORE + halo[..., None] * NEON, half

SPR = []
for i, r in enumerate(RADII):
    soft = max(0.0, (i - 8) / 5.0)  # les plus grosses deviennent un flou de profondeur (bokeh)
    SPR.append([[make_sprite(r, sx / SUB, sy / SUB, soft) for sx in range(SUB)] for sy in range(SUB)])

# --- particules : tous les mouvements sont périodiques sur T -> boucle invisible ---
N = max(10, int(340 * a.density))
z = rng.random(N) ** 1.3                         # profondeur
size_i = np.clip((z * (len(RADII) - 1) + rng.normal(0, 0.8, N)).round(), 0, len(RADII) - 1).astype(int)
y0, x0 = rng.random(N) * SPAN_Y, rng.random(N) * SPAN_X
if a.style == 'snow':      # chute de neige qui virevolte
    k_fall = np.where(z < 0.35, 1, np.where(z < 0.7, 2, rng.integers(2, 4, N)))
    k_drift = rng.choice([0, 0, 0, 1, -1], N)
    m1 = rng.integers(3, 9, N); r1 = (8 + 30 * z) * rng.uniform(0.5, 1.2, N)
    m2 = rng.integers(1, 4, N); r2 = (15 + 45 * z) * rng.uniform(0.4, 1.0, N)
    q = rng.integers(4, 16, N)
elif a.style == 'rise':    # braises qui montent
    k_fall = -np.where(z < 0.5, 1, 2)
    k_drift = np.zeros(N, int)
    m1 = rng.integers(2, 6, N); r1 = (6 + 20 * z) * rng.uniform(0.5, 1.2, N)
    m2 = rng.integers(1, 3, N); r2 = (20 + 50 * z) * rng.uniform(0.5, 1.0, N)
    q = rng.integers(5, 14, N)
else:                      # flottement : sur place ou montée lente
    k_fall = -rng.choice([0, 1, 1], N)
    k_drift = np.zeros(N, int)
    m1 = rng.integers(2, 6, N); r1 = (10 + 30 * z) * rng.uniform(0.5, 1.2, N)
    m2 = rng.integers(1, 3, N); r2 = (40 + 90 * z) * rng.uniform(0.5, 1.0, N)
    q = rng.integers(3, 10, N)
v_fall, v_drift = k_fall * SPAN_Y / T, k_drift * SPAN_X / T
p1 = rng.random(N) * 2 * np.pi; p2 = rng.random(N) * 2 * np.pi; pq = rng.random(N) * 2 * np.pi
dirn = rng.choice([-1, 1], N)
base_a = 0.7 + 0.3 * z
base_a[size_i >= 11] *= 0.6
order = np.argsort(z)

def frame(t):
    w = 2 * np.pi * t / T
    y = (y0 + v_fall * t) % SPAN_Y - MARGIN + r1 * np.sin(m1 * w + p1)
    x = ((x0 + v_drift * t) % SPAN_X - MARGIN + dirn * r1 * np.cos(m1 * w + p1) + r2 * np.sin(m2 * w + p2))
    al = base_a * (0.65 + 0.35 * np.sin(q * w + pq))
    ov = np.zeros((H, W, 3), np.float32)
    for i in order:
        xi, yi = int(np.floor(x[i])), int(np.floor(y[i]))
        sx, sy = int((x[i] - xi) * SUB), int((y[i] - yi) * SUB)
        spr, half = SPR[size_i[i]][sy][sx]
        x1, y1, x2, y2 = xi - half, yi - half, xi + half + 1, yi + half + 1
        cx1, cy1, cx2, cy2 = max(x1, 0), max(y1, 0), min(x2, W), min(y2, H)
        if cx1 >= cx2 or cy1 >= cy2:
            continue
        ov[cy1:cy2, cx1:cx2] += al[i] * spr[cy1 - y1:cy2 - y1, cx1 - x1:cx2 - x1]
    np.clip(ov, 0, 1, out=ov)
    return (ov * 255 + 0.5).astype(np.uint8)

raw_in = ['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{W}x{H}']
if a.frame is not None:
    subprocess.run(raw_in + ['-i', '-', a.out], input=frame(a.frame).tobytes(), check=True)
    sys.exit()

# libx264rgb quasi sans perte : la couche reste parfaitement nette pour la fusion
enc = subprocess.Popen(raw_in + ['-r', str(FPS), '-i', '-', '-c:v', 'libx264rgb', '-preset', 'fast', '-crf', '6',
                                 '-g', str(FPS * 2), a.out], stdin=subprocess.PIPE)
for f in range(NF):
    enc.stdin.write(frame(f / FPS).tobytes())
    if f % 60 == 0:
        print(f'PROGRESS {f / NF:.3f}', flush=True)
enc.stdin.close()
sys.exit(enc.wait())
