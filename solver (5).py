#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
solver.py  -  Xếp rập cắt vải (bản Python để chạy trên Google Colab)

Port từ file index.html (Xếp rập cắt vải - Offline), cùng thuật toán:
  1) Xếp nhanh theo kệ (baseline)
  2) Xoay mảnh theo cạnh dài, ghép đôi / ghép cụm các mảnh bù nhau
  3) MaxRects + tìm nhị phân số bộ
  4) Lấp chỗ trống bằng hình học thật, dồn mảnh sát nhau, nhét thêm bộ
  5) Kiểm tra lại bằng hình học vector (khe >= 1 mm, nằm trong vải, đúng hình, đủ bộ)

Cách dùng trên Colab:
  Cách A (khuyên dùng):  upload file đề (vd input.json) vào Colab rồi chạy
        !python solver.py input.json --time 100
  Cách B:  %run solver.py      (sẽ hiện hộp thoại upload và tự tải output.json về)

Đầu ra: output.json  dạng {"placements": [{"set_id":1,"piece_id":"A","vertices":[[x,y],...]} | {... "center":[x,y]}]}
"""
import sys, os, json, math, time, random, argparse, subprocess, importlib, importlib.util
from types import SimpleNamespace


def _ensure(pkg, mod=None):
    try:
        importlib.import_module(mod or pkg)
    except ImportError:
        subprocess.check_call([sys.executable, "-m", "pip", "install", "-q", pkg])


for _p, _m in (("numpy", None), ("shapely", None), ("scipy", None), ("pillow", "PIL")):
    _ensure(_p, _m)

import numpy as np
from shapely.geometry import LinearRing, MultiPoint
from scipy.ndimage import distance_transform_edt
from PIL import Image, ImageDraw

# ----------------------------------------------------------------------------
# Tham số mặc định (có thể đổi ở đây hoặc qua dòng lệnh)
# ----------------------------------------------------------------------------
GAP = 1.001          # khe giữa các mảnh (mm), đề yêu cầu >= 1
MARGIN = 0.001       # lề mép vải (mm)
TIME_BUDGET = 100.0  # giây tối ưu (web dùng tối đa 105 s)

EPS = 1e-6           # dung sai checker
MIN_GAP = 1.0
PROX = 6.0
TRACE = 60.0
TAU = 2 * math.pi
INF = float("inf")

_T0 = time.perf_counter()
_last_log = [0.0]


def now():
    return time.perf_counter()


def log(msg, force=True):
    t = now()
    if not force and t - _last_log[0] < 2.0:
        return
    _last_log[0] = t
    print(f"[{t - _T0:7.1f}s] {msg}", flush=True)


def round9(v):
    return np.round(v, 9)


# ----------------------------------------------------------------------------
# Hình học cơ bản
# ----------------------------------------------------------------------------
class Geo:
    """Một mảnh đã đặt: đa giác (pts) hoặc hình tròn (cx, cy, r)."""
    __slots__ = ("circle", "pts", "cx", "cy", "r", "minx", "miny", "maxx", "maxy", "_ring")

    def __init__(self, pts=None, circle=None):
        self._ring = None
        if circle is not None:
            cx, cy, r = circle
            self.circle = True
            self.pts = None
            self.cx, self.cy, self.r = cx, cy, r
            self.minx, self.miny, self.maxx, self.maxy = cx - r, cy - r, cx + r, cy + r
        else:
            self.circle = False
            self.pts = pts
            self.cx = self.cy = self.r = 0.0
            self.minx, self.miny = float(pts[:, 0].min()), float(pts[:, 1].min())
            self.maxx, self.maxy = float(pts[:, 0].max()), float(pts[:, 1].max())

    @property
    def ring(self):
        if self._ring is None:
            self._ring = LinearRing(self.pts)
        return self._ring


def mk_piece(pts):
    return Geo(pts=np.asarray(pts, dtype=float))


def mk_circle(cx, cy, r):
    return Geo(circle=(float(cx), float(cy), float(r)))


def poly_area(v):
    v = np.asarray(v, dtype=float)
    x, y = v[:, 0], v[:, 1]
    return abs(float(np.dot(x, np.roll(y, -1)) - np.dot(np.roll(x, -1), y))) / 2.0


def rotate_all(pts, c, s):
    return np.column_stack((c * pts[:, 0] - s * pts[:, 1], s * pts[:, 0] + c * pts[:, 1]))


def point_in_poly(x, y, pts):
    xs, ys = pts[:, 0], pts[:, 1]
    xj, yj = np.roll(xs, 1), np.roll(ys, 1)
    cond = (ys > y) != (yj > y)
    if not cond.any():
        return False
    with np.errstate(divide="ignore", invalid="ignore"):
        xint = (xj - xs) * (y - ys) / (yj - ys) + xs
    return bool(np.count_nonzero(cond & (x < xint)) % 2)


def _bbox_far(A, B, m):
    gx = max(A.minx, B.minx) - min(A.maxx, B.maxx)
    gy = max(A.miny, B.miny) - min(A.maxy, B.maxy)
    if gx < 0:
        gx = 0.0
    if gy < 0:
        gy = 0.0
    return gx * gx + gy * gy > m * m


def _circle_poly(C, P):
    if (P.minx <= C.cx <= P.maxx and P.miny <= C.cy <= P.maxy
            and point_in_poly(C.cx, C.cy, P.pts)):
        return 0.0
    a = P.pts
    b = np.roll(a, -1, axis=0)
    d = b - a
    l2 = (d * d).sum(1)
    safe = np.where(l2 > 0, l2, 1.0)
    t = np.where(l2 > 0, ((C.cx - a[:, 0]) * d[:, 0] + (C.cy - a[:, 1]) * d[:, 1]) / safe, 0.0)
    t = np.clip(t, 0.0, 1.0)
    qx, qy = a[:, 0] + t * d[:, 0], a[:, 1] + t * d[:, 1]
    best = float(np.hypot(C.cx - qx, C.cy - qy).min())
    return max(0.0, best - C.r)


def pair_dist(A, B, m=PROX):
    """Khoảng cách giữa 2 mảnh. Trả INF nếu chắc chắn xa hơn m."""
    if A.circle and B.circle:
        return max(0.0, math.hypot(A.cx - B.cx, A.cy - B.cy) - A.r - B.r)
    if _bbox_far(A, B, m):
        return INF
    if A.circle:
        return _circle_poly(A, B)
    if B.circle:
        return _circle_poly(B, A)
    d = A.ring.distance(B.ring)
    if d > 0:
        ax, ay = A.pts[0]
        bx, by = B.pts[0]
        if (B.minx <= ax <= B.maxx and B.miny <= ay <= B.maxy and point_in_poly(ax, ay, B.pts)):
            return 0.0
        if (A.minx <= bx <= A.maxx and A.miny <= by <= A.maxy and point_in_poly(bx, by, A.pts)):
            return 0.0
    return float(d)


def fit_rigid(P, Q):
    """Phép xoay + dời khớp nhất từ P sang Q (như checker). Trả (fitted, độ lệch lớn nhất)."""
    P = np.asarray(P, dtype=float)
    Q = np.asarray(Q, dtype=float)
    pm, qm = P.mean(0), Q.mean(0)
    p, q = P - pm, Q - qm
    sr = float((p * q).sum())
    si = float((p[:, 0] * q[:, 1] - p[:, 1] * q[:, 0]).sum())
    ln = math.hypot(sr, si)
    c, s = (sr / ln, si / ln) if ln else (1.0, 0.0)
    fitted = np.column_stack((qm[0] + c * p[:, 0] - s * p[:, 1], qm[1] + s * p[:, 0] + c * p[:, 1]))
    dev = float(np.hypot(*(fitted - Q).T).max())
    return fitted, dev


# ----------------------------------------------------------------------------
# Đọc đề bài
# ----------------------------------------------------------------------------
class Spec:
    __slots__ = ("id", "type", "qty", "vertices", "r", "area")

    def __init__(self, id, type, qty, vertices, r, area):
        self.id, self.type, self.qty, self.vertices, self.r, self.area = id, type, qty, vertices, r, area


def build_specs(data):
    if not isinstance(data, dict):
        raise ValueError("File không phải đối tượng JSON.")
    L, W = float(data["L"]), float(data["W"])
    if not (L > 0 and W > 0):
        raise ValueError("Thiếu hoặc sai L, W.")
    pieces = data.get("pieces")
    if not isinstance(pieces, list) or not pieces:
        raise ValueError("Thiếu danh sách pieces.")
    specs = {}
    total, area = 0, 0.0
    for p in pieces:
        pid = str(p["id"])
        qty = int(p.get("quantity", 1))
        if qty < 1:
            raise ValueError(f"Mảnh {pid} có quantity không hợp lệ.")
        if isinstance(p.get("vertices"), list):
            if len(p["vertices"]) < 3:
                raise ValueError(f"Mảnh {pid} có ít hơn 3 đỉnh.")
            v = np.array([[float(a[0]), float(a[1])] for a in p["vertices"]])
            a = poly_area(v)
            specs[pid] = Spec(pid, "poly", qty, v, 0.0, a)
        elif p.get("radius") is not None:
            r = float(p["radius"])
            if not r >= 1:
                raise ValueError(f"Mảnh {pid} có radius không hợp lệ.")
            a = math.pi * r * r
            specs[pid] = Spec(pid, "circle", qty, None, r, a)
        else:
            raise ValueError(f"Mảnh {pid} cần vertices hoặc radius.")
        area += specs[pid].area * qty
        total += qty
    return SimpleNamespace(specs=specs, types=len(specs), totalPieces=total, setArea=area, L=L, W=W)


# ----------------------------------------------------------------------------
# Bộ kiểm tra (giống validate() trong HTML)
# ----------------------------------------------------------------------------
def validate(inp, specs, placements, gap=MIN_GAP):
    L, W = float(inp["L"]), float(inp["W"])
    errors = []
    counts = dict(gap=0, outside=0, shape=0, set=0, id=0)
    bad_sets, all_sets, per_set = set(), set(), {}

    def add(kind, msg, sets):
        counts[kind] += 1
        if len(errors) < 500:
            errors.append((kind, msg))
        for s in sets:
            bad_sets.add(s)

    pcs = []
    for idx, p in enumerate(placements):
        sid, pid = p.get("set_id"), str(p.get("piece_id"))
        all_sets.add(sid)
        if not isinstance(sid, int):
            add("shape", f"Mảnh #{idx + 1}: set_id không phải số nguyên", [sid])
        spec = specs.get(pid)
        if spec is None:
            add("id", f"Bộ {sid}: piece_id '{pid}' không có trong đề", [sid])
            continue
        m = per_set.setdefault(sid, {})
        m[pid] = m.get(pid, 0) + 1
        if spec.type == "poly":
            V = p.get("vertices")
            ok = (isinstance(V, list) and len(V) == len(spec.vertices) and
                  all(isinstance(q, (list, tuple)) and len(q) >= 2 and math.isfinite(q[0]) and math.isfinite(q[1]) for q in V))
            if not ok:
                add("shape", f"Bộ {sid}, {pid}: sai số đỉnh", [sid])
                continue
            fitted, dev = fit_rigid(spec.vertices, np.array(V, dtype=float)[:, :2])
            if dev > EPS:
                add("shape", f"Bộ {sid}, {pid}: không phải bản xoay+dời của mảnh gốc (lệch {dev:.3g} mm)", [sid])
                continue
            g = mk_piece(fitted)
            if g.minx < -EPS or g.miny < -EPS or g.maxx > L + EPS or g.maxy > W + EPS:
                add("outside", f"Bộ {sid}, {pid}: vượt ra ngoài tấm vải", [sid])
            pcs.append((sid, pid, g))
        else:
            c = p.get("center")
            if not (isinstance(c, (list, tuple)) and len(c) >= 2 and math.isfinite(c[0]) and math.isfinite(c[1])):
                add("shape", f"Bộ {sid}, {pid}: hình tròn thiếu center", [sid])
                continue
            r, cx, cy = spec.r, float(c[0]), float(c[1])
            if cx - r < -EPS or cy - r < -EPS or cx + r > L + EPS or cy + r > W + EPS:
                add("outside", f"Bộ {sid}, {pid}: hình tròn vượt ra ngoài tấm vải", [sid])
            pcs.append((sid, pid, mk_circle(cx, cy, r)))

    for sid, m in per_set.items():
        for spec in specs.values():
            c = m.get(spec.id, 0)
            if c != spec.qty:
                add("set", f"Bộ {sid}: {spec.id} có {c} mảnh, đề cần {spec.qty}", [sid])

    pcs.sort(key=lambda t: t[2].minx)
    min_dist = INF
    n = len(pcs)
    for i in range(n):
        sa, pa, A = pcs[i]
        for j in range(i + 1, n):
            sb, pb, B = pcs[j]
            if B.minx > A.maxx + PROX:
                break
            if B.miny > A.maxy + PROX or B.maxy < A.miny - PROX:
                continue
            d = pair_dist(A, B)
            if d == INF:
                continue
            if d < min_dist:
                min_dist = d
            if d < gap - EPS:
                detail = "chạm hoặc chồng nhau" if d <= EPS else f"cách {d:.4f} mm, thiếu {gap - d:.4f} mm"
                add("gap", f"Bộ {sa}, {pa} và Bộ {sb}, {pb}: {detail}", [sa, sb])

    set_area = sum(s.area * s.qty for s in specs.values())
    n_sub = len(all_sets)
    n_valid = n_sub - len(bad_sets)
    return SimpleNamespace(errors=errors, counts=counts, total=sum(counts.values()), nSubmitted=n_sub,
                           nValid=n_valid, minDist=min_dist, setArea=set_area,
                           WA=L * W - n_valid * set_area, util=n_valid * set_area / (L * W))


# ----------------------------------------------------------------------------
# Bộ giải nhanh: xếp theo kệ
# ----------------------------------------------------------------------------
def _normalize_piece(p, L, W, margin):
    pid = str(p["id"])
    qty = int(p.get("quantity", 1))
    if isinstance(p.get("vertices"), list):
        pts = np.array([[float(a[0]), float(a[1])] for a in p["vertices"]])
        norm0 = pts - pts.min(0)
        w0, h0 = float(norm0[:, 0].max()), float(norm0[:, 1].max())
        norm90 = np.column_stack((h0 - norm0[:, 1], norm0[:, 0]))
        w90, h90 = h0, w0
        maxW, maxH = L - 2 * margin, W - 2 * margin
        fit0 = w0 <= maxW and h0 <= maxH
        fit90 = w90 <= maxW and h90 <= maxH
        use90 = fit90 and (not fit0 or h90 < h0)
        return dict(id=pid, type="poly", norm=norm90 if use90 else norm0,
                    w=w90 if use90 else w0, h=h90 if use90 else h0, qty=qty)
    r = float(p["radius"])
    return dict(id=pid, type="circle", r=r, w=2 * r, h=2 * r, qty=qty)


def _pack_shelves(pieces, L, W, n_sets, gap, margin):
    x, y, shelf_h = margin, margin, 0.0
    out = []
    for info in pieces:
        w, h = info["w"], info["h"]
        if w > L - 2 * margin or h > W - 2 * margin:
            return None
        for sid in range(1, n_sets + 1):
            for _ in range(info["qty"]):
                if x + w > L - margin:
                    x = margin
                    y += shelf_h + gap
                    shelf_h = 0.0
                if y + h > W - margin:
                    return None
                if info["type"] == "poly":
                    v = round9(info["norm"] + [x, y])
                    out.append(dict(set_id=sid, piece_id=info["id"], vertices=v.tolist()))
                else:
                    out.append(dict(set_id=sid, piece_id=info["id"],
                                    center=[float(round9(x + info["r"])), float(round9(y + info["r"]))]))
                x += w + gap
                shelf_h = max(shelf_h, h)
    return out


def solve_shelf(data, gap, margin):
    L, W = float(data["L"]), float(data["W"])
    pieces = [_normalize_piece(p, L, W, margin) for p in data["pieces"]]
    pieces.sort(key=lambda a: (-a["h"], -a["w"]))
    CAP = 5000
    lo, hi = 0, 1
    while hi <= CAP and _pack_shelves(pieces, L, W, hi, gap, margin) is not None:
        lo, hi = hi, hi * 2
    while lo + 1 < hi:
        mid = (lo + hi) // 2
        if _pack_shelves(pieces, L, W, mid, gap, margin) is not None:
            lo = mid
        else:
            hi = mid
    placements = _pack_shelves(pieces, L, W, lo, gap, margin) if lo > 0 else []
    return lo, placements


# ----------------------------------------------------------------------------
# Bộ tối ưu: hình học nhóm mảnh
# ----------------------------------------------------------------------------
def hull(P):
    h = MultiPoint(P).convex_hull
    if h.geom_type == "Polygon":
        return np.array(h.exterior.coords)[:-1]
    return np.array(h.coords)


def min_area_rect(P):
    H = hull(P)
    m = len(H)
    if m < 2:
        return dict(phi=0.0, w=0.0, h=0.0, minx=float(H[0, 0]), miny=float(H[0, 1]), area=0.0)
    nxt = np.roll(H, -1, axis=0)
    ang = np.arctan2(nxt[:, 1] - H[:, 1], nxt[:, 0] - H[:, 0])
    c, s = np.cos(-ang), np.sin(-ang)
    X = c[:, None] * H[None, :, 0] - s[:, None] * H[None, :, 1]
    Y = s[:, None] * H[None, :, 0] + c[:, None] * H[None, :, 1]
    mnx, mxx, mny, mxy = X.min(1), X.max(1), Y.min(1), Y.max(1)
    w, h = mxx - mnx, mxy - mny
    area = w * h
    k = int(np.argmin(area))
    return dict(phi=float(-ang[k]), w=float(w[k]), h=float(h[k]), minx=float(mnx[k]), miny=float(mny[k]), area=float(area[k]))


def top_edges_g(polys, K):
    lens, angs = [], []
    for P in polys:
        d = np.roll(P, -1, axis=0) - P
        lens.append(np.hypot(d[:, 0], d[:, 1]))
        angs.append(np.arctan2(d[:, 1], d[:, 0]))
    lens, angs = np.concatenate(lens), np.concatenate(angs)
    order = np.argsort(-lens, kind="stable")
    out = []
    for i in order:
        e = (float(lens[i]), float(angs[i]))
        ok = True
        for o in out:
            d = abs(o[1] - e[1]) % TAU
            d = min(d, TAU - d)
            if d <= 0.05:
                ok = False
                break
        if ok:
            out.append(e)
        if len(out) >= K:
            break
    return [dict(len=a, ang=b) for a, b in out]


def single_item(spec):
    if spec.type == "circle":
        d = 2 * spec.r
        return dict(w=d, h=d, area=spec.area, uses={spec.id: 1}, polys=None,
                    members=[dict(id=spec.id, circle=True, cx=spec.r, cy=spec.r)])
    rect = min_area_rect(spec.vertices)
    c, s = math.cos(rect["phi"]), math.sin(rect["phi"])
    poly = rotate_all(spec.vertices, c, s) - [rect["minx"], rect["miny"]]
    return dict(w=rect["w"], h=rect["h"], area=spec.area, uses={spec.id: 1}, polys=[poly],
                members=[dict(id=spec.id, theta=rect["phi"], tx=-rect["minx"], ty=-rect["miny"])])


def group_dist(PAs, PBs, m):
    best = INF
    for a in PAs:
        for b in PBs:
            d = pair_dist(a, b, m)
            if d < best:
                best = d
    return best


def try_pair_g(GA, GB, ctx, deadline, extra):
    """Ghép nhóm B vào sát nhóm A (trượt vào đến đúng khe). Trả tối đa 3 phương án nhỏ nhất."""
    gap = ctx.gap
    PAs = [mk_piece(P) for P in GA["polys"]]
    Aall = np.vstack(GA["polys"])
    eA = top_edges_g(GA["polys"], ctx.K)
    eB = top_edges_g(GB["polys"], ctx.K)
    S = ctx.S
    found = {}

    def scan(angT, th, key):
        tx, ty = math.cos(angT), math.sin(angT)
        nx, ny = ty, -tx
        pa_t = Aall[:, 0] * tx + Aall[:, 1] * ty
        pa_n = Aall[:, 0] * nx + Aall[:, 1] * ny
        a0, a1, an0, an1 = pa_t.min(), pa_t.max(), pa_n.min(), pa_n.max()
        c, s = math.cos(th), math.sin(th)
        Brp = [rotate_all(P, c, s) for P in GB["polys"]]
        Ball = np.vstack(Brp)
        pb_t = Ball[:, 0] * tx + Ball[:, 1] * ty
        pb_n = Ball[:, 0] * nx + Ball[:, 1] * ny
        b0, b1, bn0, bn1 = pb_t.min(), pb_t.max(), pb_n.min(), pb_n.max()
        lo, hi = a0 - b1 + 1, a1 - b0 - 1
        if not hi > lo:
            return

        def probe(sv):
            u = an1 - bn0 + gap + 1
            u_min = u - (an1 - an0) - (bn1 - bn0) - gap - 2
            ok_u, slack = None, INF
            for _ in range(60):
                ox, oy = sv * tx + u * nx, sv * ty + u * ny
                PBs = [mk_piece(P + [ox, oy]) for P in Brp]
                d = group_dist(PAs, PBs, TRACE)
                if d >= TRACE:
                    step = TRACE - gap - 0.5
                elif d < gap:
                    break
                else:
                    ok_u, slack = u, d - gap
                    step = d - gap
                    if step < 1e-3:
                        break
                u -= step
                if u < u_min:
                    break
            if ok_u is None or slack > 1:
                return None
            ox, oy = sv * tx + ok_u * nx, sv * ty + ok_u * ny
            rect = min_area_rect(np.vstack((Aall, Ball + [ox, oy])))
            lw, lh = min(rect["w"], rect["h"]), max(rect["w"], rect["h"])
            if lw > min(ctx.Lm, ctx.Wm) + 1e-9 or lh > max(ctx.Lm, ctx.Wm) + 1e-9:
                return None
            return dict(rect=rect, th=th, t=(float(ox), float(oy)), sv=sv)

        offs = [lo + (hi - lo) * (k / (S - 1)) for k in range(S)]
        for v in (a0 - b0, a1 - b1, (a0 + a1) / 2 - (b0 + b1) / 2):
            if lo < v < hi:
                offs.append(float(v))
        best_here = None
        for sv in offs:
            if now() > deadline:
                break
            r = probe(sv)
            if r and (best_here is None or r["rect"]["area"] < best_here["rect"]["area"]):
                best_here = r
        if best_here:
            step_sv = (hi - lo) / (S - 1) / 2
            for _ in range(2):
                centre = best_here["sv"]
                for d in (-1, 1, -0.5, 0.5):
                    sv = centre + d * step_sv
                    if sv <= lo or sv >= hi:
                        continue
                    r = probe(sv)
                    if r and r["rect"]["area"] < best_here["rect"]["area"]:
                        best_here = r
                step_sv /= 3
            prev = found.get(key)
            if prev is None or best_here["rect"]["area"] < prev["rect"]["area"]:
                found[key] = best_here

    # (1) căn cạnh dài của B ngược chiều cạnh dài của A
    for ia, ea in enumerate(eA):
        for ib, eb in enumerate(eB):
            if now() > deadline:
                break
            scan(ea["ang"], ea["ang"] + math.pi - eb["ang"], ia * 16 + ib)
    # (2) chồng cùng chiều / xoay 180° / 90° theo nhiều hướng tiến vào
    if ctx.extraDirs and extra:
        ths = [0, math.pi, math.pi / 2, -math.pi / 2]
        for ti, th in enumerate(ths):
            for di in range(ctx.extraDirs):
                if now() > deadline:
                    break
                scan(di * TAU / ctx.extraDirs, th, 1000 + ti * 100 + di)
    return sorted(found.values(), key=lambda x: x["rect"]["area"])[:3]


def compose_groups(GA, GB, best):
    rect, th, t = best["rect"], best["th"], best["t"]
    cp, sp = math.cos(rect["phi"]), math.sin(rect["phi"])
    ct, st = math.cos(th), math.sin(th)
    off = np.array([rect["minx"], rect["miny"]])

    def xf(P):
        return rotate_all(P, cp, sp) - off

    polys = [xf(P) for P in GA["polys"]]
    polys += [xf(rotate_all(P, ct, st) + t) for P in GB["polys"]]
    members = []
    for m in GA["members"]:
        if m.get("circle"):
            continue
        members.append(dict(id=m["id"], theta=m["theta"] + rect["phi"],
                            tx=cp * m["tx"] - sp * m["ty"] - rect["minx"],
                            ty=sp * m["tx"] + cp * m["ty"] - rect["miny"]))
    for m in GB["members"]:
        x1 = ct * m["tx"] - st * m["ty"] + t[0]
        y1 = st * m["tx"] + ct * m["ty"] + t[1]
        members.append(dict(id=m["id"], theta=m["theta"] + th + rect["phi"],
                            tx=cp * x1 - sp * y1 - rect["minx"],
                            ty=sp * x1 + cp * y1 - rect["miny"]))
    uses = dict(GA["uses"])
    for k, c in GB["uses"].items():
        uses[k] = uses.get(k, 0) + c
    return dict(w=rect["w"], h=rect["h"], area=GA["area"] + GB["area"], uses=uses, polys=polys, members=members)


# ----------------------------------------------------------------------------
# MaxRects (vector hoá bằng numpy)
# ----------------------------------------------------------------------------
def _prune(created, keep):
    if len(created) == 0:
        return created
    created = created[(created[:, 2] >= 1e-6) & (created[:, 3] >= 1e-6)]
    if len(created) == 0:
        return created

    def inside(a, b):
        return ((a[..., 0] >= b[..., 0] - 1e-9) & (a[..., 1] >= b[..., 1] - 1e-9) &
                (a[..., 0] + a[..., 2] <= b[..., 0] + b[..., 2] + 1e-9) &
                (a[..., 1] + a[..., 3] <= b[..., 1] + b[..., 3] + 1e-9))

    drop = np.zeros(len(created), dtype=bool)
    if len(keep):
        drop |= inside(created[:, None, :], keep[None, :, :]).any(1)
    M = inside(created[:, None, :], created[None, :, :])
    n = len(created)
    idx = np.arange(n)
    cond = M & (~M.T | (idx[None, :] < idx[:, None]))
    cond[idx, idx] = False
    drop |= cond.any(1)
    return created[~drop]


def maxrects_pack(items, binW, binH, gap, heur, allow_skip=False):
    free = np.array([[0.0, 0.0, binW, binH]])
    out, leftover = [], []
    for it in items:
        iw, ih = it["w"] + gap, it["h"] + gap
        fx, fy, fw, fh = free[:, 0], free[:, 1], free[:, 2], free[:, 3]
        sq = abs(iw - ih) < 1e-9
        best = None
        cand = []
        for r in (0, 1):
            if r == 1 and sq:
                continue
            w, h = (ih, iw) if r else (iw, ih)
            valid = (w <= fw + 1e-9) & (h <= fh + 1e-9)
            lw, lh = fw - w, fh - h
            if heur == 0:
                s1, s2 = np.minimum(lw, lh), np.maximum(lw, lh)
            elif heur == 1:
                s1, s2 = fy + h, fx
            else:
                s1, s2 = fw * fh - w * h, np.minimum(lw, lh)
            cand.append((valid, s1, s2, w, h, r))
        # chọn tốt nhất (s1 nhỏ nhất, hoà thì s2 nhỏ nhất), thứ tự duyệt: free rect rồi xoay
        best_key, best_sel = None, None
        for valid, s1, s2, w, h, r in cand:
            if not valid.any():
                continue
            s1v = np.where(valid, s1, INF)
            m1 = s1v.min()
            near = valid & (s1v <= m1 + 1e-9)
            s2v = np.where(near, s2, INF)
            k = int(np.argmin(s2v))
            key = (float(s1v[k]), float(s2v[k]))
            if best_key is None or key[0] < best_key[0] - 1e-9 or (abs(key[0] - best_key[0]) <= 1e-9 and key[1] < best_key[1]):
                best_key, best_sel = key, (float(fx[k]), float(fy[k]), w, h, r)
        if best_sel is None:
            if not allow_skip:
                return None
            leftover.append(it)
            continue
        bx, by, bw, bh, br = best_sel
        out.append(dict(item=it, x=bx, y=by, rot=br))
        inter = ~((bx >= fx + fw) | (bx + bw <= fx) | (by >= fy + fh) | (by + bh <= fy))
        keep = free[~inter]
        created = []
        for f in free[inter]:
            x, y, w, h = f
            if bx > x:
                created.append((x, y, bx - x, h))
            if bx + bw < x + w:
                created.append((bx + bw, y, x + w - bx - bw, h))
            if by > y:
                created.append((x, y, w, by - y))
            if by + bh < y + h:
                created.append((x, by + bh, w, y + h - by - bh))
        created = np.array(created, dtype=float).reshape(-1, 4)
        free = np.vstack((keep, _prune(created, keep))) if len(keep) or len(created) else free[:0]
        if len(free) == 0 and not allow_skip:
            free = free.reshape(0, 4)
    return dict(placed=out, leftover=leftover) if allow_skip else out


def build_items(n, ctx, use_comp, rng):
    T = {s.id: n * s.qty for s in ctx.specs.values()}
    items = []
    if use_comp:
        lst = ctx.comps
        if rng:
            keyed = sorted(((c, c["ratio"] * (1 + (rng() - 0.5) * 0.6)) for c in ctx.comps), key=lambda x: -x[1])
            lst = [c for c, _ in keyed]
        for c in lst:
            if rng and rng() < 0.15:
                continue
            k = min(T[i] // cnt for i, cnt in c["uses"].items())
            if rng and k > 1 and rng() < 0.3:
                k = max(1, int(math.floor(k * (0.4 + 0.6 * rng()))))
            if not k > 0:
                continue
            items.extend([c] * k)
            for i, cnt in c["uses"].items():
                T[i] -= k * cnt
    for s in ctx.specs.values():
        items.extend([ctx.singles[s.id]] * T[s.id])
    return items


def sorted_items(n, ctx, cfg, rng):
    items = build_items(n, ctx, cfg["useComp"], rng if cfg["rand"] else None)
    if cfg["order"] == 0:
        kf = lambda it: it["w"] * it["h"]
    elif cfg["order"] == 1:
        kf = lambda it: max(it["w"], it["h"])
    else:
        kf = lambda it: it["w"] + it["h"]
    noise = cfg.get("noise", 0.3)
    keyed = [(it, kf(it) * (1 + (rng() - 0.5) * noise) if cfg["rand"] else kf(it)) for it in items]
    keyed.sort(key=lambda x: -x[1])
    return [k[0] for k in keyed]


def try_layout(n, ctx, cfg, rng):
    placed = maxrects_pack(sorted_items(n, ctx, cfg, rng), ctx.binW, ctx.binH, ctx.gap, cfg["heur"])
    return None if placed is None else dict(placed=placed, extra=[])


def materialize(ctx, placed):
    recs = {s.id: [] for s in ctx.specs.values()}
    for pl in placed:
        it = pl["item"]
        X, Y = ctx.margin + pl["x"], ctx.margin + pl["y"]
        for m in it["members"]:
            spec = ctx.specs[m["id"]]
            if m.get("circle"):
                cx, cy = m["cx"], m["cy"]
                if pl["rot"]:
                    cx, cy = -cy + X + it["h"], cx + Y
                else:
                    cx, cy = cx + X, cy + Y
                recs[m["id"]].append(dict(center=[float(round9(cx)), float(round9(cy))], kx=cx, ky=cy))
                continue
            if pl["rot"]:
                theta = m["theta"] + math.pi / 2
                tx, ty = -m["ty"] + X + it["h"], m["tx"] + Y
            else:
                theta, tx, ty = m["theta"], m["tx"] + X, m["ty"] + Y
            c, s = math.cos(theta), math.sin(theta)
            verts = round9(rotate_all(spec.vertices, c, s) + [tx, ty])
            kx, ky = verts.mean(0)
            recs[m["id"]].append(dict(vertices=verts, kx=float(kx), ky=float(ky)))
    return recs


def layout_recs(ctx, layout):
    if "recs" in layout:
        return layout["recs"]
    recs = materialize(ctx, layout["placed"])
    for e in layout["extra"]:
        recs[e["id"]].append(e["rec"])
    return recs


def assemble(ctx, layout):
    recs = layout_recs(ctx, layout)
    out = []
    for spec in ctx.specs.values():
        arr = sorted(recs[spec.id], key=lambda r: (r["kx"], r["ky"]))
        for k, r in enumerate(arr):
            o = dict(set_id=k // spec.qty + 1, piece_id=spec.id)
            if "vertices" in r:
                o["vertices"] = np.asarray(r["vertices"]).tolist()
            else:
                o["center"] = [float(r["center"][0]), float(r["center"][1])]
            out.append(o)
    out.sort(key=lambda o: o["set_id"])
    return out


# ----------------------------------------------------------------------------
# Lấp chỗ trống bằng hình học thật
# ----------------------------------------------------------------------------
def piece_geo(rec, spec):
    if "vertices" in rec:
        return mk_piece(rec["vertices"])
    return mk_circle(rec["center"][0], rec["center"][1], spec.r)


def clone_rec(r):
    if "vertices" in r:
        return dict(vertices=np.array(r["vertices"], dtype=float), kx=r["kx"], ky=r["ky"])
    return dict(center=list(r["center"]), kx=r["kx"], ky=r["ky"])


def orient_variants(spec, ctx):
    if spec.id in ctx.orients:
        return ctx.orients[spec.id]
    if spec.type == "circle":
        lst = [dict(circle=True)]
    else:
        base = ctx.singles[spec.id]["members"][0]["theta"]
        angs = []

        def add(th):
            t = ((th % TAU) + TAU) % TAU
            for a in angs:
                if min(abs(a - t), TAU - abs(a - t)) < 0.02:
                    return
            angs.append(t)

        for k in range(4):
            add(base + k * math.pi / 2)
        e = top_edges_g([spec.vertices], 1)[0]
        for k in range(4):
            add(-e["ang"] + k * math.pi / 2)
        lst = []
        for th in angs:
            pts = rotate_all(spec.vertices, math.cos(th), math.sin(th))
            cx, cy = (pts[:, 0].min() + pts[:, 0].max()) / 2, (pts[:, 1].min() + pts[:, 1].max()) / 2
            lst.append(dict(theta=th, rel=pts - [cx, cy]))
    ctx.orients[spec.id] = lst
    return lst


def build_cand(spec, o, sx, sy):
    if spec.type == "circle":
        return mk_circle(round(sx, 9), round(sy, 9), spec.r)
    return mk_piece(round9(o["rel"] + [sx, sy]))


class Fill:
    RES = 6.0

    def __init__(self, ctx, recs):
        self.ctx = ctx
        self.geo, self.items, self.extra = [], [], []
        for pid, arr in recs.items():
            for r in arr:
                self.geo.append(piece_geo(r, ctx.specs[pid]))
                self.items.append(dict(id=pid, rec=r))
        self.maxSeeds = 2000
        self.nx = int(math.ceil(ctx.L / self.RES))
        self.ny = int(math.ceil(ctx.W / self.RES))
        self.bb = np.zeros((max(64, 2 * len(self.geo) + 16), 4))
        for i, g in enumerate(self.geo):
            self.bb[i] = (g.minx, g.miny, g.maxx, g.maxy)
        self.rebuild_raster()

    # --- raster ---
    def _mark(self, d, g):
        res = self.RES
        if g.circle:
            d.ellipse([(g.cx - g.r) / res - 0.5, (g.cy - g.r) / res - 0.5,
                       (g.cx + g.r) / res - 0.5, (g.cy + g.r) / res - 0.5], fill=1, outline=1)
        else:
            d.polygon([(float(x) / res - 0.5, float(y) / res - 0.5) for x, y in g.pts], fill=1, outline=1)

    def rebuild_raster(self):
        self.img = Image.new("L", (self.nx, self.ny), 0)
        self.draw = ImageDraw.Draw(self.img)
        for g in self.geo:
            self._mark(self.draw, g)
        self.compute_clear()

    def compute_clear(self):
        occ = np.asarray(self.img)
        if not occ.any():
            self.clear = np.full(occ.shape, 1e9)
        else:
            self.clear = distance_transform_edt(occ == 0)

    # --- lưới bbox ---
    def neighbors(self, g, pad):
        n = len(self.geo)
        b = self.bb[:n]
        mask = (b[:, 0] <= g.maxx + pad) & (b[:, 2] >= g.minx - pad) & (b[:, 1] <= g.maxy + pad) & (b[:, 3] >= g.miny - pad)
        return np.nonzero(mask)[0]

    def feasible_at(self, g, skip=-1):
        ctx = self.ctx
        m, gap = ctx.margin, ctx.gap
        if g.minx < m or g.miny < m or g.maxx > ctx.L - m or g.maxy > ctx.W - m:
            return False
        for i in self.neighbors(g, gap):
            if i == skip:
                continue
            if pair_dist(g, self.geo[i], gap + 0.5) < gap:
                return False
        return True

    def add_geo(self, g):
        n = len(self.geo)
        if n >= len(self.bb):
            self.bb = np.vstack((self.bb, np.zeros_like(self.bb)))
        self.bb[n] = (g.minx, g.miny, g.maxx, g.maxy)
        self.geo.append(g)
        self._mark(self.draw, g)


def shift_geo(g, dx, dy):
    if g.circle:
        return mk_circle(round(g.cx + dx, 9), round(g.cy + dy, 9), g.r)
    return mk_piece(round9(g.pts + [dx, dy]))


def _set_rec_from_geo(rec, g):
    if g.circle:
        rec["center"] = [g.cx, g.cy]
        rec["kx"], rec["ky"] = g.cx, g.cy
    else:
        rec["vertices"] = g.pts
        k = g.pts.mean(0)
        rec["kx"], rec["ky"] = float(k[0]), float(k[1])


def insert_piece(st, spec, deadline):
    ctx = st.ctx
    res, m = st.RES, ctx.margin
    ors = orient_variants(spec, ctx)
    single = ctx.singles[spec.id]
    rho = max(2.0, 0.3 * min(single["w"], single["h"]))
    X = (np.arange(st.nx) + 0.5) * res
    Y = (np.arange(st.ny) + 0.5) * res
    bnd = np.minimum(np.minimum(X[None, :] - m, ctx.L - m - X[None, :]),
                     np.minimum(Y[:, None] - m, ctx.W - m - Y[:, None]))
    cl = np.minimum(st.clear * res, bnd)
    ii, jj = np.nonzero((cl >= rho).T)
    if len(ii) == 0:
        return False
    stride = max(1, int(math.ceil(len(ii) / st.maxSeeds)))
    best, found = None, 0
    for si in range(0, len(ii), stride):
        if now() > deadline:
            break
        sx, sy = (ii[si] + 0.5) * res, (jj[si] + 0.5) * res
        stop = False
        for o in ors:
            g = build_cand(spec, o, sx, sy)
            if not st.feasible_at(g):
                continue
            score = g.maxx + 0.001 * g.maxy
            if best is None or score < best[3]:
                best = (o, sx, sy, score)
            found += 1
            if found >= ctx.fillCap:
                stop = True
                break
        if stop:
            break
    if best is None:
        return False
    o, sx, sy, _ = best
    for _ in range(3):
        for dx, dy in ((-1, 0), (0, -1)):
            step = 32.0
            while step > 0.02:
                if st.feasible_at(build_cand(spec, o, sx + dx * step, sy + dy * step)):
                    sx += dx * step
                    sy += dy * step
                else:
                    step /= 2
    g = build_cand(spec, o, sx, sy)
    if not st.feasible_at(g):
        return False
    rec = {}
    _set_rec_from_geo(rec, g)
    st.add_geo(g)
    st.compute_clear()
    st.extra.append(dict(id=spec.id, rec=rec))
    st.items.append(dict(id=spec.id, rec=rec))
    return True


def slide_piece(st, i, dx, dy):
    g = st.geo[i]
    total, step = 0.0, 64.0
    while step > 0.02:
        c = shift_geo(g, dx * step, dy * step)
        if st.feasible_at(c, i):
            g = c
            total += step
        else:
            step /= 2
    if total > 0:
        st.geo[i] = g
        st.bb[i] = (g.minx, g.miny, g.maxx, g.maxy)
        _set_rec_from_geo(st.items[i]["rec"], g)
    return total


def compact(st, deadline, rounds):
    for _ in range(rounds):
        idx = sorted(range(len(st.geo)), key=lambda i: st.geo[i].minx)
        moved = 0.0
        for i in idx:
            if now() > deadline:
                return
            moved += slide_piece(st, i, -1, 0)
            moved += slide_piece(st, i, 0, -1)
        if moved < 1:
            break


def grow_layout(ctx, layout, n0, deadline):
    recs0 = {pid: [clone_rec(r) for r in arr] for pid, arr in layout_recs(ctx, layout).items()}
    st = Fill(ctx, recs0)
    st.maxSeeds = 4000
    snapshot = lambda: [dict(id=it["id"], rec=clone_rec(it["rec"])) for it in st.items]
    n = n0
    log(f"Đang dồn mảnh sát nhau ({n} bộ)…", force=False)
    compact(st, deadline, 4)
    st.rebuild_raster()
    best = snapshot()
    need = sorted((sp for sp in ctx.specs.values() for _ in range(sp.qty)), key=lambda s: -s.area)
    while now() < deadline:
        log(f"Đang thử nhét thêm bộ thứ {n + 1} vào chỗ trống…", force=False)
        ok = True
        for sp in need:
            if not insert_piece(st, sp, deadline):
                ok = False
                break
        if not ok:
            break
        n += 1
        compact(st, deadline, 3)
        st.rebuild_raster()
        best = snapshot()
    recs = {s.id: [] for s in ctx.specs.values()}
    for it in best:
        recs[it["id"]].append(it["rec"])
    return n, dict(recs=recs)


def try_layout_fill(n, ctx, cfg, rng, deadline):
    res = maxrects_pack(sorted_items(n, ctx, cfg, rng), ctx.binW, ctx.binH, ctx.gap, cfg["heur"], True)
    if not res["leftover"]:
        return dict(placed=res["placed"], extra=[])
    pieces = []
    for it in res["leftover"]:
        for pid, cnt in it["uses"].items():
            pieces.extend([ctx.specs[pid]] * cnt)
    if len(pieces) > ctx.maxLeft:
        ctx.stats["tooMany"] += 1
        return None
    pieces.sort(key=lambda s: -s.area)
    st = Fill(ctx, materialize(ctx, res["placed"]))
    for sp in pieces:
        if not insert_piece(st, sp, deadline):
            ctx.stats["insertFail"] += 1
            return None
        ctx.stats["inserted"] += 1
    return dict(placed=res["placed"], extra=st.extra)


# ----------------------------------------------------------------------------
# Hàm tối ưu chính
# ----------------------------------------------------------------------------
def optimize(inp, specs, gap, margin, budget):
    L, W = float(inp["L"]), float(inp["W"])
    t0 = now()
    deadline = t0 + budget
    base_n, base_pl = solve_shelf(inp, gap, margin)
    set_area = sum(s.area * s.qty for s in specs.values())
    UB = int(math.floor(L * W / set_area + 1e-9))
    big = budget >= 40
    ctx = SimpleNamespace(
        specs=specs, gap=gap, margin=margin, L=L, W=W, Lm=L - 2 * margin, Wm=W - 2 * margin,
        binW=L - 2 * margin + gap, binH=W - 2 * margin + gap, singles={}, comps=[],
        K=6 if big else 4, S=10 if big else 7, extraDirs=16 if big else 8,
        stats=dict(attempts=0, fill=0, tooMany=0, insertFail=0, inserted=0), orients={},
        maxLeft=60, fillCap=12)
    hard_stop = t0 + budget * 1.08

    def result(pl, n, note):
        return dict(placements=pl, nSets=n, baseSets=base_n, UB=UB, note=note, sec=now() - t0)

    for s in specs.values():
        it = single_item(s)
        lw, lh = min(it["w"], it["h"]), max(it["w"], it["h"])
        if lw > min(ctx.Lm, ctx.Wm) + 1e-9 or lh > max(ctx.Lm, ctx.Wm) + 1e-9:
            return result(base_pl, base_n, "Có mảnh quá lớn so với bao nhỏ nhất, dùng bản xếp nhanh.")
        ctx.singles[s.id] = it
    if UB < 1:
        return result([], 0, "")
    log(f"Bản xếp nhanh: {base_n} bộ, cận trên lý thuyết: {UB} bộ")

    # 2) Ghép đôi
    polys = sorted((s for s in specs.values() if s.type == "poly"), key=lambda s: -s.area)
    tasks = [(s, s) for s in polys]
    cross = [(polys[i], polys[j]) for i in range(min(12, len(polys))) for j in range(i + 1, len(polys))]
    cross.sort(key=lambda p: -(p[0].area + p[1].area))
    tasks += cross
    comp_dl = min(t0 + budget * 0.18, t0 + 18)
    comp_dl2 = min(t0 + budget * 0.28, t0 + 26)
    comp_dl3 = min(t0 + budget * 0.36, t0 + 34)

    def add_comp(comp):
        baseline = sum(c * ctx.singles[i]["w"] * ctx.singles[i]["h"] for i, c in comp["uses"].items())
        comp["savings"] = baseline - comp["w"] * comp["h"]
        comp["ratio"] = comp["savings"] / baseline
        if comp["ratio"] > 0.02:
            ctx.comps.append(comp)

    for done, (A, B) in enumerate(tasks):
        if now() > comp_dl:
            break
        log(f"Đang ghép các mảnh bù nhau ({done}/{len(tasks)} cặp)…", force=False)
        GA, GB = ctx.singles[A.id], ctx.singles[B.id]
        for best in try_pair_g(GA, GB, ctx, comp_dl, True):
            if best["rect"]["area"] < 0.995 * (GA["w"] * GA["h"] + GB["w"] * GB["h"]):
                add_comp(compose_groups(GA, GB, best))

    done2 = 0
    for level in (2, 3):
        by_sig = {}
        for c in ctx.comps:
            sig = "+".join(sorted(f"{k}:{v}" for k, v in c["uses"].items()))
            by_sig.setdefault(sig, []).append(c)
        top = [c for arr in by_sig.values() for c in sorted(arr, key=lambda c: -c["savings"])[:2]]
        top = sorted(top, key=lambda c: -c["savings"])[: (8 if level == 2 else 6)]
        pairs2 = [(top[i], top[j]) for i in range(len(top)) for j in range(i, len(top))]
        pairs2.sort(key=lambda p: (-(p[0] is p[1]), -(p[0]["savings"] + p[1]["savings"])))
        lvl_dl = comp_dl2 if level == 2 else comp_dl3
        for GA, GB in pairs2:
            if now() > lvl_dl:
                break
            done2 += 1
            log(f"Đang ghép cụm lớn hơn (tầng {level}, {done2} cặp)…", force=False)
            for best in try_pair_g(GA, GB, ctx, lvl_dl, True):
                if best["rect"]["area"] < 0.995 * (GA["w"] * GA["h"] + GB["w"] * GB["h"]):
                    add_comp(compose_groups(GA, GB, best))
    ctx.comps.sort(key=lambda c: (-c["ratio"], -c["savings"]))
    log(f"Đã tạo {len(ctx.comps)} cụm ghép bù nhau.")

    # 3) MaxRects + tìm nhị phân
    configs = []
    for use_comp in ([True, False] if ctx.comps else [False]):
        for order in (0, 1, 2):
            for heur in (0, 2, 1):
                configs.append(dict(useComp=use_comp, order=order, heur=heur, rand=False))

    def feasible(n):
        for cfg in configs:
            if now() > hard_stop:
                return None
            log(f"Đang tìm số bộ lớn nhất (thử {n} bộ)…", force=False)
            placed = try_layout(n, ctx, cfg, None)
            if placed is not None:
                return placed
        return None

    lo, hi, best_placed = 0, UB + 1, None
    while lo + 1 < hi:
        mid = (lo + hi) // 2
        p = feasible(mid)
        if p is not None:
            lo, best_placed = mid, p
        else:
            hi = mid
    log(f"MaxRects xếp được {lo} bộ.")

    def grow_slice():
        return min(deadline, now() + max(10.0, budget * 0.35))

    if lo > 0 and best_placed is not None:
        n, lay = grow_layout(ctx, best_placed, lo, grow_slice())
        if n >= lo:
            lo, best_placed = n, lay
        log(f"Sau khi dồn + nhét thêm: {lo} bộ.")

    rnd = random.Random(20261218)
    rng = rnd.random
    attempts, last_gain = 0, now()
    stall = max(8.0, budget * 0.35)
    while now() < deadline and lo < UB and now() - last_gain < stall:
        n = lo + 1
        attempts += 1
        cfg = dict(useComp=(rng() < 0.75) if ctx.comps else False, order=int(rng() * 3), heur=int(rng() * 3),
                   rand=True, noise=0.1 + rng() * 0.5)
        log(f"Đang thử xếp {n} bộ (lần {attempts}), hiện có {lo} bộ, cận trên {UB}…", force=False)
        use_fill = rng() < 0.7
        ctx.stats["attempts"] += 1
        if use_fill:
            ctx.stats["fill"] += 1
            placed = try_layout_fill(n, ctx, cfg, rng, deadline)
        else:
            placed = try_layout(n, ctx, cfg, rng)
        if placed is not None:
            lo, best_placed, attempts, last_gain = n, placed, 0, now()
            log(f"Tìm được {lo} bộ.")
            n2, lay = grow_layout(ctx, best_placed, lo, grow_slice())
            if n2 >= lo:
                lo, best_placed = n2, lay
            last_gain = now()

    if lo <= base_n:
        return result(base_pl, base_n, "Bản xếp nhanh đã tốt bằng hoặc hơn, giữ bản xếp nhanh.")
    placements = assemble(ctx, best_placed)
    rep = validate(inp, specs, placements, MIN_GAP)
    if rep.total > 0:
        for k, msg in rep.errors[:5]:
            log(f"  vi phạm [{k}] {msg}")
        return result(base_pl, base_n, f"Bố cục tối ưu có {rep.total} vi phạm nên đã quay về bản xếp nhanh.")
    return result(placements, lo, "")


# ----------------------------------------------------------------------------
# Chạy chương trình
# ----------------------------------------------------------------------------
def run(input_path, output_path, gap, margin, budget):
    with open(input_path, "r", encoding="utf-8") as f:
        data = json.load(f)
    info = build_specs(data)
    gap = max(gap, MIN_GAP)
    margin = max(0.0, margin)
    budget = min(105.0, max(2.0, budget))
    log(f"Đề bài: {info.types} loại mảnh, {info.totalPieces} mảnh/bộ, diện tích 1 bộ = {info.setArea:,.2f} mm², "
        f"tấm vải {info.L:g} × {info.W:g} mm. Thời gian tối ưu tối đa {budget:g}s.")
    try:
        res = optimize(data, info.specs, gap, margin, budget)
    except Exception as e:  # an toàn: nếu bộ tối ưu lỗi thì dùng bản xếp nhanh
        import traceback
        traceback.print_exc()
        log(f"Bộ tối ưu gặp lỗi ({e}), dùng bản xếp nhanh.")
        n, pl = solve_shelf(data, gap, margin)
        res = dict(placements=pl, nSets=n, baseSets=n, UB=0, note="Dùng bản xếp nhanh do lỗi.", sec=0)

    rep = validate(data, info.specs, res["placements"], MIN_GAP)
    with open(output_path, "w", encoding="utf-8") as f:
        json.dump(dict(placements=res["placements"]), f, ensure_ascii=False, indent=2)

    log("=" * 60)
    log(f"Số bộ nộp: {res['nSets']}  (xếp nhanh: {res['baseSets']}, cận trên lý thuyết: {res['UB']})")
    log(f"Số bộ hợp lệ theo bộ kiểm tra: {rep.nValid}   |   vi phạm: {rep.total} {rep.counts}")
    md = rep.minDist if rep.minDist != INF else float('nan')
    log(f"Khe nhỏ nhất đo được: {md:.4f} mm (yêu cầu >= 1)")
    log(f"Vải thừa WA = {rep.WA:,.2f} mm²   |   tỉ lệ dùng vải = {rep.util * 100:.2f}%")
    if res.get("note"):
        log(res["note"])
    log(f"Đã ghi {output_path}  ({len(res['placements'])} mảnh)")
    return output_path


def _in_colab():
    return "google.colab" in sys.modules or importlib.util.find_spec("google.colab") is not None


def main(argv=None):
    ap = argparse.ArgumentParser(description="Xếp rập cắt vải")
    ap.add_argument("input", nargs="?", default=None, help="file đề bài .json")
    ap.add_argument("-o", "--output", default="output.json")
    ap.add_argument("--gap", type=float, default=GAP, help="khe giữa các mảnh (mm), >= 1")
    ap.add_argument("--margin", type=float, default=MARGIN, help="lề mép vải (mm)")
    ap.add_argument("--time", type=float, default=TIME_BUDGET, help="thời gian tối ưu (giây), tối đa 105")
    args, _ = ap.parse_known_args(argv)

    path = args.input
    uploaded = False
    if path is None or not os.path.exists(path):
        # thử các tên hay dùng
        for cand in ("input.json", "de_bai.json", "problem.json"):
            if os.path.exists(cand):
                path = cand
                break
    if path is None or not os.path.exists(path):
        if "ipykernel" in sys.modules:   # chạy bằng %run trong Colab
            from google.colab import files
            up = files.upload()
            if not up:
                sys.exit("Chưa chọn file đề bài.")
            path = next(iter(up))
            uploaded = True
        else:
            sys.exit("Không thấy file đề bài. Dùng: python solver.py input.json")
    out = run(path, args.output, args.gap, args.margin, args.time)
    if uploaded or "ipykernel" in sys.modules:
        try:
            from google.colab import files
            files.download(out)
        except Exception:
            pass


if __name__ == "__main__":
    main()
