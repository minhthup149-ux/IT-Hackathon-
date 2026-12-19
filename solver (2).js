#!/usr/bin/env node
/*
 * solver.js - Bộ giải xếp rập cắt vải (IT Hackathon 2026, vòng loại)
 * Cách dùng:  node solver.js input.json output.json [so_giay_toi_da]
 * Mặc định tối đa 90 giây (đề cho phép 2 phút mỗi bộ). Cần Node.js 16 trở lên, không cần cài thêm gói nào.
 * Thuật toán giống hệt index.html: xoay theo cạnh, ghép và xếp chồng mảnh bù nhau nhiều tầng, MaxRects, để mảnh nhỏ lấp vào khe trống bằng hình học thật, thử thêm bộ,
 * rồi tự kiểm tra lại bằng hình học vector (khe >= 1 mm) trước khi ghi output.
 */
"use strict";
const fs = require("fs");
const document = { hidden: false };
const round9 = (v) => Math.round(v * 1e9) / 1e9;
const EPS = 1e-6;       // dung sai checker
    const MIN_GAP = 1;      // khe cắt tối thiểu theo đề (mm)
    const PROX = 6;         // chỉ đo chính xác các cặp mảnh gần nhau trong vòng PROX mm
    const SVG_NS = "http://www.w3.org/2000/svg";
    const PALETTE = ["#6f86ff", "#ffc15a", "#3ddc97", "#ff7ab6", "#6fd4ff", "#b69cff", "#c6f05a", "#ff9a6b", "#9fb4ff", "#5eead4"];
    const KIND_LABEL = {
      gap: "Khe cắt dưới 1 mm", outside: "Ra ngoài tấm vải", shape: "Sai hình dạng hoặc thiếu đỉnh",
      set: "Bộ thiếu hoặc dư mảnh", id: "Tên mảnh lạ"
    };

    /* =====================================================================
       Bộ giải: xếp theo kệ (giữ nguyên thuật toán cũ)
       ===================================================================== */
    function polyArea(v) {
      let s = 0;
      for (let i = 0; i < v.length; i++) {
        const a = v[i], b = v[(i + 1) % v.length];
        s += a[0] * b[1] - b[0] * a[1];
      }
      return Math.abs(s) / 2;
    }

    function normalizePiece(p, L, W, margin) {
      const pid = String(p.id);
      const qty = parseInt(p.quantity !== undefined ? p.quantity : 1, 10);
      if (Array.isArray(p.vertices)) {
        const pts = p.vertices.map((pt) => [Number(pt[0]), Number(pt[1])]);
        let minx = Infinity, miny = Infinity;
        for (const pt of pts) { if (pt[0] < minx) minx = pt[0]; if (pt[1] < miny) miny = pt[1]; }
        const norm0 = pts.map((pt) => [pt[0] - minx, pt[1] - miny]);
        let w0 = 0, h0 = 0;
        for (const pt of norm0) { if (pt[0] > w0) w0 = pt[0]; if (pt[1] > h0) h0 = pt[1]; }
        const norm90 = norm0.map((pt) => [h0 - pt[1], pt[0]]);
        const w90 = h0, h90 = w0;
        const maxW = L - 2 * margin, maxH = W - 2 * margin;
        const fit0 = w0 <= maxW && h0 <= maxH;
        const fit90 = w90 <= maxW && h90 <= maxH;
        const use90 = fit90 && (!fit0 || h90 < h0);
        return { id: pid, type: "poly", norm: use90 ? norm90 : norm0, w: use90 ? w90 : w0, h: use90 ? h90 : h0, qty };
      }
      const r = Number(p.radius);
      return { id: pid, type: "circle", r, w: 2 * r, h: 2 * r, qty };
    }

    function packShelves(pieces, L, W, nSets, gap, margin, suffixQty) {
      let x = margin, y = margin, shelfH = 0;
      const out = [];
      for (const info of pieces) {
        const w = info.w, h = info.h;
        if (w > L - 2 * margin || h > W - 2 * margin) return null;
        for (let sid = 1; sid <= nSets; sid++) {
          for (let qIdx = 1; qIdx <= info.qty; qIdx++) {
            if (x + w > L - margin) { x = margin; y += shelfH + gap; shelfH = 0; }
            if (y + h > W - margin) return null;
            const outPid = suffixQty ? (info.id + qIdx) : info.id;
            if (info.type === "poly") {
              const vertices = info.norm.map((pt) => [round9(x + pt[0]), round9(y + pt[1])]);
              out.push({ set_id: sid, piece_id: outPid, vertices });
            } else {
              out.push({ set_id: sid, piece_id: outPid, center: [round9(x + info.r), round9(y + info.r)] });
            }
            x += w + gap;
            if (h > shelfH) shelfH = h;
          }
        }
      }
      return out;
    }

    function solveData(data, gap, margin, suffixQty) {
      const L = Number(data.L), W = Number(data.W);
      const pieces = data.pieces.map((p) => normalizePiece(p, L, W, margin));
      pieces.sort((a, b) => (b.h - a.h) || (b.w - a.w));
      const CAP = 5000;
      let lo = 0, hi = 1;
      while (hi <= CAP && packShelves(pieces, L, W, hi, gap, margin, suffixQty) !== null) { lo = hi; hi *= 2; }
      while (lo + 1 < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (packShelves(pieces, L, W, mid, gap, margin, suffixQty) !== null) lo = mid; else hi = mid;
      }
      const placements = lo > 0 ? packShelves(pieces, L, W, lo, gap, margin, suffixQty) : [];
      return { nSets: lo, placements };
    }

    /* =====================================================================
       Đọc đề bài
       ===================================================================== */
    function buildSpecs(data) {
      if (!data || typeof data !== "object") throw new Error("File không phải đối tượng JSON.");
      const L = Number(data.L), W = Number(data.W);
      if (!(L > 0) || !(W > 0)) throw new Error("Thiếu hoặc sai L, W.");
      if (!Array.isArray(data.pieces) || data.pieces.length === 0) throw new Error("Thiếu danh sách pieces.");
      const specs = new Map();
      let totalPieces = 0, area = 0;
      for (const p of data.pieces) {
        const id = String(p.id);
        const qty = parseInt(p.quantity !== undefined ? p.quantity : 1, 10);
        if (!(qty >= 1)) throw new Error(`Mảnh ${id} có quantity không hợp lệ.`);
        if (Array.isArray(p.vertices)) {
          if (p.vertices.length < 3) throw new Error(`Mảnh ${id} có ít hơn 3 đỉnh.`);
          const vertices = p.vertices.map((pt) => [Number(pt[0]), Number(pt[1])]);
          const a = polyArea(vertices);
          specs.set(id, { id, type: "poly", qty, vertices, area: a });
          area += a * qty;
        } else if (p.radius !== undefined) {
          const r = Number(p.radius);
          if (!(r >= 1)) throw new Error(`Mảnh ${id} có radius không hợp lệ.`);
          const a = Math.PI * r * r;
          specs.set(id, { id, type: "circle", qty, r, area: a });
          area += a * qty;
        } else {
          throw new Error(`Mảnh ${id} cần vertices hoặc radius.`);
        }
        totalPieces += qty;
      }
      return { specs, types: specs.size, totalPieces, setArea: area, L, W };
    }

    /* =====================================================================
       Kiểm tra bằng hình học vector (khe cắt, nằm trong vải, bản khớp cứng, đủ bộ)
       ===================================================================== */
    const _q = { x: 0, y: 0 };
    const _s = { x: 0, y: 0 };

    function ptSeg(px, py, ax, ay, bx, by) {
      const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
      let t = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      _q.x = ax + t * dx; _q.y = ay + t * dy;
      return Math.hypot(px - _q.x, py - _q.y);
    }
    const orient = (ax, ay, bx, by, cx, cy) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);

    function segSeg(ax, ay, bx, by, cx, cy, dx, dy) {
      const o1 = orient(cx, cy, dx, dy, ax, ay), o2 = orient(cx, cy, dx, dy, bx, by);
      const o3 = orient(ax, ay, bx, by, cx, cy), o4 = orient(ax, ay, bx, by, dx, dy);
      if (((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) && ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))) {
        const t = o1 / (o1 - o2);
        _s.x = ax + (bx - ax) * t; _s.y = ay + (by - ay) * t;
        return 0;
      }
      let best = Infinity, d;
      d = ptSeg(ax, ay, cx, cy, dx, dy); if (d < best) { best = d; _s.x = (ax + _q.x) / 2; _s.y = (ay + _q.y) / 2; }
      d = ptSeg(bx, by, cx, cy, dx, dy); if (d < best) { best = d; _s.x = (bx + _q.x) / 2; _s.y = (by + _q.y) / 2; }
      d = ptSeg(cx, cy, ax, ay, bx, by); if (d < best) { best = d; _s.x = (cx + _q.x) / 2; _s.y = (cy + _q.y) / 2; }
      d = ptSeg(dx, dy, ax, ay, bx, by); if (d < best) { best = d; _s.x = (dx + _q.x) / 2; _s.y = (dy + _q.y) / 2; }
      return best;
    }

    function pointInPoly(x, y, pts) {
      let inside = false;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const xi = pts[i][0], yi = pts[i][1], xj = pts[j][0], yj = pts[j][1];
        if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
      }
      return inside;
    }

    function nearEdges(pts, box, m) {
      const res = [], n = pts.length;
      for (let i = 0; i < n; i++) {
        const a = pts[i], b = pts[(i + 1) % n];
        const minx = Math.min(a[0], b[0]), maxx = Math.max(a[0], b[0]);
        const miny = Math.min(a[1], b[1]), maxy = Math.max(a[1], b[1]);
        if (maxx < box.minx - m || minx > box.maxx + m || maxy < box.miny - m || miny > box.maxy + m) continue;
        res.push([a[0], a[1], b[0], b[1], minx, miny, maxx, maxy]);
      }
      return res;
    }

    function polyPolyDist(A, B, m = PROX) {
      const ea = nearEdges(A.pts, B, m), eb = nearEdges(B.pts, A, m);
      let best = Infinity, px = 0, py = 0;
      outer:
      for (const e of ea) {
        for (const f of eb) {
          const gx = Math.max(0, Math.max(e[4], f[4]) - Math.min(e[6], f[6]));
          const gy = Math.max(0, Math.max(e[5], f[5]) - Math.min(e[7], f[7]));
          if (gx * gx + gy * gy >= best * best) continue;
          const d = segSeg(e[0], e[1], e[2], e[3], f[0], f[1], f[2], f[3]);
          if (d < best) { best = d; px = _s.x; py = _s.y; if (best === 0) break outer; }
        }
      }
      if (best > 0) {   // một mảnh nằm trọn trong mảnh kia thì khoảng cách là 0
        if (pointInPoly(A.pts[0][0], A.pts[0][1], B.pts)) return { d: 0, x: A.pts[0][0], y: A.pts[0][1] };
        if (pointInPoly(B.pts[0][0], B.pts[0][1], A.pts)) return { d: 0, x: B.pts[0][0], y: B.pts[0][1] };
      }
      return best === Infinity ? { d: Infinity } : { d: best, x: px, y: py };
    }

    function circlePolyDist(C, P, m = PROX) {
      if (pointInPoly(C.cx, C.cy, P.pts)) return { d: 0, x: C.cx, y: C.cy };
      let best = Infinity, bx = 0, by = 0;
      const n = P.pts.length;
      for (let i = 0; i < n; i++) {
        const a = P.pts[i], b = P.pts[(i + 1) % n];
        if (Math.max(a[0], b[0]) < C.minx - m || Math.min(a[0], b[0]) > C.maxx + m ||
            Math.max(a[1], b[1]) < C.miny - m || Math.min(a[1], b[1]) > C.maxy + m) continue;
        const d = ptSeg(C.cx, C.cy, a[0], a[1], b[0], b[1]);
        if (d < best) { best = d; bx = _q.x; by = _q.y; }
      }
      if (best === Infinity) return { d: Infinity };
      return { d: Math.max(0, best - C.r), x: bx, y: by };
    }

    function pairDist(A, B, m = PROX) {
      if (A.circle && B.circle) {
        const dc = Math.hypot(A.cx - B.cx, A.cy - B.cy);
        return { d: Math.max(0, dc - A.r - B.r), x: (A.cx + B.cx) / 2, y: (A.cy + B.cy) / 2 };
      }
      if (A.circle) return circlePolyDist(A, B, m);
      if (B.circle) return circlePolyDist(B, A, m);
      return polyPolyDist(A, B, m);
    }

    // Tìm phép xoay + dời khớp nhất từ P sang Q (xoay bằng số phức, như checker), trả về bản khớp và độ lệch lớn nhất.
    function fitRigid(P, Q) {
      const n = P.length;
      let pmx = 0, pmy = 0, qmx = 0, qmy = 0;
      for (let i = 0; i < n; i++) { pmx += P[i][0]; pmy += P[i][1]; qmx += Q[i][0]; qmy += Q[i][1]; }
      pmx /= n; pmy /= n; qmx /= n; qmy /= n;
      let sr = 0, si = 0;
      for (let i = 0; i < n; i++) {
        const px = P[i][0] - pmx, py = P[i][1] - pmy, qx = Q[i][0] - qmx, qy = Q[i][1] - qmy;
        sr += px * qx + py * qy; si += px * qy - py * qx;
      }
      const len = Math.hypot(sr, si);
      const c = len ? sr / len : 1, s = len ? si / len : 0;
      const fitted = [];
      let dev = 0;
      for (let i = 0; i < n; i++) {
        const px = P[i][0] - pmx, py = P[i][1] - pmy;
        const fx = qmx + c * px - s * py, fy = qmy + s * px + c * py;
        fitted.push([fx, fy]);
        dev = Math.max(dev, Math.hypot(fx - Q[i][0], fy - Q[i][1]));
      }
      return { fitted, dev };
    }

    function validate(input, specs, placements, gap) {
      const t0 = performance.now();
      const L = Number(input.L), W = Number(input.W);
      const errors = [];
      const counts = { gap: 0, outside: 0, shape: 0, set: 0, id: 0 };
      const badSets = new Set(), allSets = new Set(), perSet = new Map();
      const add = (kind, msg, sets, pos) => {
        counts[kind]++;
        if (errors.length < 500) errors.push({ kind, msg, pos: pos || null });
        for (const s of sets) badSets.add(s);
      };
      const label = (p) => `Bộ ${p.sid}, ${p.pid}`;
      const pcs = [];

      placements.forEach((p, idx) => {
        const sid = p.set_id, pid = String(p.piece_id);
        allSets.add(sid);
        if (!Number.isInteger(sid)) add("shape", `Mảnh #${idx + 1}: set_id "${sid}" không phải số nguyên`, [sid]);
        const spec = specs.get(pid);
        if (!spec) { add("id", `Bộ ${sid}: piece_id "${pid}" không có trong đề`, [sid]); return; }
        if (!perSet.has(sid)) perSet.set(sid, new Map());
        const m = perSet.get(sid);
        m.set(pid, (m.get(pid) || 0) + 1);

        const info = { sid, pid, idx };
        if (spec.type === "poly") {
          const V = p.vertices;
          const okShape = Array.isArray(V) && V.length === spec.vertices.length &&
            V.every((pt) => Array.isArray(pt) && pt.length >= 2 && Number.isFinite(pt[0]) && Number.isFinite(pt[1]));
          if (!okShape) {
            add("shape", `${label(info)}: có ${Array.isArray(V) ? V.length : 0} đỉnh, đề cần ${spec.vertices.length}`, [sid]);
            return;
          }
          const fit = fitRigid(spec.vertices, V);
          if (fit.dev > EPS) {
            add("shape", `${label(info)}: không phải bản xoay và dời của mảnh gốc (lệch ${fit.dev.toPrecision(3)} mm), có thể do lật gương hoặc làm tròn toạ độ`, [sid], V[0]);
            return;
          }
          const pts = fit.fitted;
          let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
          for (const q of pts) { if (q[0] < minx) minx = q[0]; if (q[0] > maxx) maxx = q[0]; if (q[1] < miny) miny = q[1]; if (q[1] > maxy) maxy = q[1]; }
          if (minx < -EPS || miny < -EPS || maxx > L + EPS || maxy > W + EPS) {
            const q = pts.find((v) => v[0] < -EPS || v[1] < -EPS || v[0] > L + EPS || v[1] > W + EPS) || pts[0];
            add("outside", `${label(info)}: vượt ra ngoài tấm vải ${L} × ${W} mm`, [sid], q);
          }
          pcs.push({ ...info, pts, minx, miny, maxx, maxy });
        } else {
          const c = p.center;
          if (!Array.isArray(c) || c.length < 2 || !Number.isFinite(c[0]) || !Number.isFinite(c[1])) {
            add("shape", `${label(info)}: hình tròn thiếu center`, [sid]);
            return;
          }
          const r = spec.r, cx = Number(c[0]), cy = Number(c[1]);
          if (cx - r < -EPS || cy - r < -EPS || cx + r > L + EPS || cy + r > W + EPS) {
            add("outside", `${label(info)}: hình tròn vượt ra ngoài tấm vải`, [sid], [cx, cy]);
          }
          pcs.push({ ...info, circle: true, cx, cy, r, minx: cx - r, miny: cy - r, maxx: cx + r, maxy: cy + r });
        }
      });

      for (const [sid, m] of perSet) {
        for (const spec of specs.values()) {
          const c = m.get(spec.id) || 0;
          if (c !== spec.qty) add("set", `Bộ ${sid}: ${spec.id} có ${c} mảnh, đề cần ${spec.qty}`, [sid]);
        }
      }

      pcs.sort((a, b) => a.minx - b.minx);
      let minDist = Infinity;
      for (let i = 0; i < pcs.length; i++) {
        const A = pcs[i];
        for (let j = i + 1; j < pcs.length; j++) {
          const B = pcs[j];
          if (B.minx > A.maxx + PROX) break;
          if (B.miny > A.maxy + PROX || B.maxy < A.miny - PROX) continue;
          const r = pairDist(A, B);
          if (r.d === Infinity) continue;
          if (r.d < minDist) minDist = r.d;
          if (r.d < gap - EPS) {
            const detail = r.d <= EPS ? "chạm hoặc chồng nhau" : `cách ${r.d.toFixed(4)} mm, thiếu ${(gap - r.d).toFixed(4)} mm`;
            add("gap", `${label(A)} và ${label(B)}: ${detail}`, [A.sid, B.sid], [r.x, r.y]);
          }
        }
      }

      let setArea = 0;
      for (const s of specs.values()) setArea += s.area * s.qty;
      const nSubmitted = allSets.size;
      const nValid = nSubmitted - badSets.size;
      const total = counts.gap + counts.outside + counts.shape + counts.set + counts.id;
      return {
        errors, counts, total, nSubmitted, nValid, minDist,
        setArea, WA: L * W - nValid * setArea, util: (nValid * setArea) / (L * W),
        ms: performance.now() - t0
      };
    }


    /* =====================================================================
       Bộ tối ưu: xoay theo cạnh + ghép đôi mảnh bù nhau + MaxRects
       Mọi bố cục đều được kiểm lại bằng validate() trước khi dùng.
       ===================================================================== */
    const TAU = Math.PI * 2;
    const TRACE = 60;   // tầm dò khoảng cách khi trượt mảnh vào sát nhau (mm)
    const yieldUI = () => new Promise((r) => {
      if (document.hidden) { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0); }
      else setTimeout(r, 0);
    });
    let _lastYield = 0;
    async function maybeYield(onProgress, text) {
      const now = performance.now();
      if (now - _lastYield > 60) {
        if (onProgress && text) onProgress(text);
        await yieldUI();
        _lastYield = performance.now();
      }
    }
    function mulberry32(a) {
      return function () {
        a |= 0; a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    }
    function rotateAll(pts, c, s) {
      const o = new Array(pts.length);
      for (let i = 0; i < pts.length; i++) o[i] = [c * pts[i][0] - s * pts[i][1], s * pts[i][0] + c * pts[i][1]];
      return o;
    }
    function mkPiece(pts) {
      let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
      for (const p of pts) { if (p[0] < minx) minx = p[0]; if (p[0] > maxx) maxx = p[0]; if (p[1] < miny) miny = p[1]; if (p[1] > maxy) maxy = p[1]; }
      return { pts, minx, miny, maxx, maxy };
    }
    function convexHull(P) {
      const pts = P.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      if (pts.length < 3) return pts;
      const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
      const lo = [];
      for (const p of pts) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
      const up = [];
      for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
      lo.pop(); up.pop();
      return lo.concat(up);
    }
    // Hình chữ nhật bao nhỏ nhất (thử mọi cạnh của bao lồi). phi là góc xoay cần áp dụng, minx/miny tính sau khi xoay.
    function minAreaRect(P) {
      const H = convexHull(P);
      let best = null;
      for (let i = 0; i < H.length; i++) {
        const a = H[i], b = H[(i + 1) % H.length];
        const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
        const c = Math.cos(-ang), s = Math.sin(-ang);
        let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
        for (const p of H) {
          const x = c * p[0] - s * p[1], y = s * p[0] + c * p[1];
          if (x < minx) minx = x; if (x > maxx) maxx = x; if (y < miny) miny = y; if (y > maxy) maxy = y;
        }
        const area = (maxx - minx) * (maxy - miny);
        if (!best || area < best.area - 1e-9) best = { phi: -ang, w: maxx - minx, h: maxy - miny, minx, miny, area };
      }
      return best;
    }
    function topEdges(pts, K) {
      const n = pts.length, list = [];
      for (let i = 0; i < n; i++) {
        const a = pts[i], b = pts[(i + 1) % n];
        list.push({ len: Math.hypot(b[0] - a[0], b[1] - a[1]), ang: Math.atan2(b[1] - a[1], b[0] - a[0]) });
      }
      list.sort((x, y) => y.len - x.len);
      const out = [];
      for (const e of list) {
        if (out.every((o) => { let d = Math.abs(o.ang - e.ang) % TAU; d = Math.min(d, TAU - d); return d > 0.05; })) out.push(e);
        if (out.length >= K) break;
      }
      return out;
    }

    function singleItem(spec) {
      if (spec.type === "circle") {
        const d = 2 * spec.r;
        return { w: d, h: d, area: spec.area, uses: new Map([[spec.id, 1]]), members: [{ id: spec.id, circle: true, cx: spec.r, cy: spec.r }] };
      }
      const rect = minAreaRect(spec.vertices), c = Math.cos(rect.phi), s = Math.sin(rect.phi);
      const poly = rotateAll(spec.vertices, c, s).map((q) => [q[0] - rect.minx, q[1] - rect.miny]);
      return {
        w: rect.w, h: rect.h, area: spec.area, uses: new Map([[spec.id, 1]]), polys: [poly],
        members: [{ id: spec.id, theta: rect.phi, tx: -rect.minx, ty: -rect.miny }]
      };
    }

    function groupPts(polys) { const out = []; for (const P of polys) for (const p of P) out.push(p); return out; }
    function topEdgesG(polys, K) {
      const list = [];
      for (const P of polys) {
        for (let i = 0; i < P.length; i++) {
          const a = P[i], b = P[(i + 1) % P.length];
          list.push({ len: Math.hypot(b[0] - a[0], b[1] - a[1]), ang: Math.atan2(b[1] - a[1], b[0] - a[0]) });
        }
      }
      list.sort((x, y) => y.len - x.len);
      const out = [];
      for (const e of list) {
        if (out.every((o) => { let d = Math.abs(o.ang - e.ang) % TAU; d = Math.min(d, TAU - d); return d > 0.05; })) out.push(e);
        if (out.length >= K) break;
      }
      return out;
    }
    function groupDist(PAs, PBs, m) {
      let best = Infinity;
      for (const a of PAs) for (const b of PBs) {
        if (a.maxx < b.minx - m || b.maxx < a.minx - m || a.maxy < b.miny - m || b.maxy < a.miny - m) continue;
        const d = pairDist(a, b, m).d;
        if (d < best) best = d;
      }
      return best;
    }

    // Ghép nhóm B vào sát nhóm A (nhóm = một hoặc nhiều mảnh đã ghép trước đó): cạnh dài của B đặt ngược chiều cạnh dài của A,
    // trượt B vào đến khi cách đúng khe. Khoảng cách dò bằng hình học vector. Trả về tối đa 3 phương án tốt nhất.
    function tryPairG(GA, GB, ctx, deadline, extra) {
      const gap = ctx.gap;
      const PAs = GA.polys.map(mkPiece), Aall = groupPts(GA.polys);
      const eA = topEdgesG(GA.polys, ctx.K), eB = topEdgesG(GB.polys, ctx.K);
      const S = ctx.S, found = new Map();
      // Thử một cách đặt: B xoay th, tiến vào A theo hướng pháp tuyến n (tiếp tuyến t là góc angT), quét S vị trí dọc theo t
      const scan = (angT, th, key) => {
        const tx = Math.cos(angT), ty = Math.sin(angT), nx = ty, ny = -tx;
        let a0 = Infinity, a1 = -Infinity, an0 = Infinity, an1 = -Infinity;
        for (const p of Aall) {
          const pt = p[0] * tx + p[1] * ty, pn = p[0] * nx + p[1] * ny;
          if (pt < a0) a0 = pt; if (pt > a1) a1 = pt; if (pn < an0) an0 = pn; if (pn > an1) an1 = pn;
        }
        const c = Math.cos(th), s = Math.sin(th);
        const Brp = GB.polys.map((P) => rotateAll(P, c, s)), Ball = groupPts(Brp);
        let b0 = Infinity, b1 = -Infinity, bn0 = Infinity, bn1 = -Infinity;
        for (const p of Ball) {
          const pt = p[0] * tx + p[1] * ty, pn = p[0] * nx + p[1] * ny;
          if (pt < b0) b0 = pt; if (pt > b1) b1 = pt; if (pn < bn0) bn0 = pn; if (pn > bn1) bn1 = pn;
        }
        const lo = a0 - b1 + 1, hi = a1 - b0 - 1;
        if (!(hi > lo)) return;
        // Đặt B tại độ lệch sv dọc tiếp tuyến, trượt vào đến khi cách đúng khe; trả về hình chữ nhật bao nhỏ nhất của cụm
        const probe = (sv) => {
          let u = an1 - bn0 + gap + 1;
          const uMin = u - (an1 - an0) - (bn1 - bn0) - gap - 2;
          let okU = null, slack = Infinity;
          for (let it = 0; it < 60; it++) {
            const ox = sv * tx + u * nx, oy = sv * ty + u * ny;
            const PBs = Brp.map((P) => mkPiece(P.map((p) => [p[0] + ox, p[1] + oy])));
            const d = groupDist(PAs, PBs, TRACE);
            let step;
            if (d >= TRACE) step = TRACE - gap - 0.5;
            else if (d < gap) break;
            else { okU = u; slack = d - gap; step = d - gap; if (step < 1e-3) break; }
            u -= step;
            if (u < uMin) break;
          }
          if (okU === null || slack > 1) return null;
          const ox = sv * tx + okU * nx, oy = sv * ty + okU * ny;
          const rect = minAreaRect(Aall.concat(Ball.map((p) => [p[0] + ox, p[1] + oy])));
          const lw = Math.min(rect.w, rect.h), lh = Math.max(rect.w, rect.h);
          if (lw > Math.min(ctx.Lm, ctx.Wm) + 1e-9 || lh > Math.max(ctx.Lm, ctx.Wm) + 1e-9) return null;
          return { rect, th, t: [ox, oy], sv };
        };
        const offs = [];
        for (let k = 0; k < S; k++) offs.push(lo + (hi - lo) * (k / (S - 1)));
        for (const v of [a0 - b0, a1 - b1, (a0 + a1) / 2 - (b0 + b1) / 2]) if (v > lo && v < hi) offs.push(v);   // các vị trí thẳng hàng
        let bestHere = null;
        for (const sv of offs) {
          const r = probe(sv);
          if (r && (!bestHere || r.rect.area < bestHere.rect.area)) bestHere = r;
        }
        if (bestHere) {   // tinh chỉnh quanh vị trí tốt nhất
          let stepSv = (hi - lo) / (S - 1) / 2;
          for (let round = 0; round < 2; round++) {
            const centre = bestHere.sv;
            for (const d of [-1, 1, -0.5, 0.5]) {
              const sv = centre + d * stepSv;
              if (sv <= lo || sv >= hi) continue;
              const r = probe(sv);
              if (r && r.rect.area < bestHere.rect.area) bestHere = r;
            }
            stepSv /= 3;
          }
          const prev = found.get(key);
          if (!prev || bestHere.rect.area < prev.rect.area) found.set(key, bestHere);
        }
      };
      // (1) căn theo cạnh dài: cạnh của B đặt ngược chiều cạnh của A
      for (let ia = 0; ia < eA.length; ia++) {
        for (let ib = 0; ib < eB.length; ib++) {
          if (performance.now() > deadline) break;
          scan(eA[ia].ang, eA[ia].ang + Math.PI - eB[ib].ang, ia * 16 + ib);
        }
      }
      // (2) chồng cùng chiều hoặc xoay 180°/90° theo nhiều hướng tiến vào: bắt được kiểu xếp chồng dải cong, cạnh là đường gãy nhiều đoạn ngắn
      if (ctx.extraDirs && extra) {
        const ths = [0, Math.PI, Math.PI / 2, -Math.PI / 2];
        for (let ti = 0; ti < ths.length; ti++) {
          for (let di = 0; di < ctx.extraDirs; di++) {
            if (performance.now() > deadline) break;
            scan((di * TAU) / ctx.extraDirs, ths[ti], 1000 + ti * 100 + di);
          }
        }
      }
      return [...found.values()].sort((x, y) => x.rect.area - y.rect.area).slice(0, 3);
    }

    // Xếp chồng k bản cùng chiều của nhóm G theo vectơ v (dịch chuyển thuần túy, không xoay): dải cong chồng khít hơn ghép cặp
    function makeStack(G, v, k) {
      const polys = [], mem = [];
      for (let i = 0; i < k; i++) {
        polys.push(...G.polys.map((P) => P.map((q) => [q[0] + v[0] * i, q[1] + v[1] * i])));
        for (const m of G.members) mem.push({ id: m.id, theta: m.theta, tx: m.tx + v[0] * i, ty: m.ty + v[1] * i });
      }
      const rect = minAreaRect(groupPts(polys));
      const cp = Math.cos(rect.phi), sp = Math.sin(rect.phi);
      const xf = (q) => [cp * q[0] - sp * q[1] - rect.minx, sp * q[0] + cp * q[1] - rect.miny];
      const uses = new Map();
      for (const [id, c] of G.uses) uses.set(id, c * k);
      return {
        w: rect.w, h: rect.h, area: G.area * k, uses, polys: polys.map((P) => P.map(xf)),
        members: mem.map((m) => ({ id: m.id, theta: m.theta + rect.phi, tx: cp * m.tx - sp * m.ty - rect.minx, ty: sp * m.tx + cp * m.ty - rect.miny }))
      };
    }
    function stackCandidates(G, ctx, deadline) {
      const gap = ctx.gap, PAs = G.polys.map(mkPiece), Aall = groupPts(G.polys);
      const DIRS = 48, S = 14, vecs = [];
      for (let di = 0; di < DIRS; di++) {
        if (performance.now() > deadline) break;
        const ang = (di * TAU) / DIRS, nx = Math.cos(ang), ny = Math.sin(ang), tx = -ny, ty = nx;
        let a0 = Infinity, a1 = -Infinity, an0 = Infinity, an1 = -Infinity;
        for (const p of Aall) {
          const pt = p[0] * tx + p[1] * ty, pn = p[0] * nx + p[1] * ny;
          if (pt < a0) a0 = pt; if (pt > a1) a1 = pt; if (pn < an0) an0 = pn; if (pn > an1) an1 = pn;
        }
        const lo = a0 - a1 + 1, hi = a1 - a0 - 1;
        if (!(hi > lo)) continue;
        const offs = [0];
        for (let k = 0; k < S; k++) offs.push(lo + (hi - lo) * (k / (S - 1)));
        for (const sv of offs) {
          let u = an1 - an0 + gap + 1;
          const uMin = u - 2 * (an1 - an0) - gap - 2;
          let okU = null, slack = Infinity;
          for (let it = 0; it < 60; it++) {
            const ox = sv * tx + u * nx, oy = sv * ty + u * ny;
            const PBs = G.polys.map((P) => mkPiece(P.map((q) => [q[0] + ox, q[1] + oy])));
            const d = groupDist(PAs, PBs, TRACE);
            let step;
            if (d >= TRACE) step = TRACE - gap - 0.5;
            else if (d < gap) break;
            else { okU = u; slack = d - gap; step = d - gap; if (step < 1e-3) break; }
            u -= step;
            if (u < uMin) break;
          }
          if (okU !== null && slack <= 1) vecs.push([sv * tx + okU * nx, sv * ty + okU * ny]);
        }
      }
      const out = [], limW = Math.min(ctx.Lm, ctx.Wm) + 1e-9, limL = Math.max(ctx.Lm, ctx.Wm) + 1e-9;
      const fits = (it) => Math.min(it.w, it.h) <= limW && Math.max(it.w, it.h) <= limL;
      const scored = [];
      for (const v of vecs) {
        const pts = [];
        for (let i = 0; i < 4; i++) for (const q of Aall) pts.push([q[0] + v[0] * i, q[1] + v[1] * i]);
        const r = minAreaRect(pts);
        scored.push({ v, area: r.area });
      }
      scored.sort((a, b) => a.area - b.area);
      const picked = [];
      for (const c of scored) {
        if (picked.length >= 3) break;
        if (picked.every((q) => Math.hypot(q.v[0] - c.v[0], q.v[1] - c.v[1]) > 3)) picked.push(c);
      }
      for (const c of picked) {
        // kiểm tra khe giữa bản i và bản i+2, i+3 (bản liền kề đã đúng khe nhờ cách tìm v)
        const copy = (i) => G.polys.map((P) => mkPiece(P.map((q) => [q[0] + c.v[0] * i, q[1] + c.v[1] * i])));
        const c0 = copy(0);
        if (groupDist(c0, copy(2), gap + 0.5) < gap || groupDist(c0, copy(3), gap + 0.5) < gap) continue;
        for (const k of [3, 4, 5, 6, 8]) {
          const it = makeStack(G, c.v, k);
          if (fits(it) && it.w * it.h < 0.995 * k * G.w * G.h) out.push(it);
        }
      }
      return out;
    }

    function composeGroups(GA, GB, best) {
      const { rect, th, t } = best, cp = Math.cos(rect.phi), sp = Math.sin(rect.phi), ct = Math.cos(th), st = Math.sin(th);
      const xf = (p) => [cp * p[0] - sp * p[1] - rect.minx, sp * p[0] + cp * p[1] - rect.miny];
      const polys = GA.polys.map((P) => P.map(xf)).concat(GB.polys.map((P) => rotateAll(P, ct, st).map((q) => xf([q[0] + t[0], q[1] + t[1]]))));
      const members = GA.members.map((m) => ({ id: m.id, theta: m.theta + rect.phi, tx: cp * m.tx - sp * m.ty - rect.minx, ty: sp * m.tx + cp * m.ty - rect.miny }));
      for (const m of GB.members) {
        const x1 = ct * m.tx - st * m.ty + t[0], y1 = st * m.tx + ct * m.ty + t[1];
        members.push({ id: m.id, theta: m.theta + th + rect.phi, tx: cp * x1 - sp * y1 - rect.minx, ty: sp * x1 + cp * y1 - rect.miny });
      }
      const uses = new Map(GA.uses);
      for (const [id, c] of GB.uses) uses.set(id, (uses.get(id) || 0) + c);
      return { w: rect.w, h: rect.h, area: GA.area + GB.area, uses, polys, members };
    }

    function prune(created, keep) {
      const inside = (a, b) => a.x >= b.x - 1e-9 && a.y >= b.y - 1e-9 && a.x + a.w <= b.x + b.w + 1e-9 && a.y + a.h <= b.y + b.h + 1e-9;
      const out = [];
      for (let i = 0; i < created.length; i++) {
        const a = created[i];
        if (a.w < 1e-6 || a.h < 1e-6) continue;
        let drop = false;
        for (const b of keep) if (inside(a, b)) { drop = true; break; }
        if (!drop) for (let j = 0; j < created.length; j++) {
          if (j === i) continue;
          const b = created[j];
          if (inside(a, b) && (!inside(b, a) || j < i)) { drop = true; break; }
        }
        if (!drop) out.push(a);
      }
      return out;
    }

    // MaxRects: heur 0 = vừa khít cạnh ngắn, 1 = góc dưới trái, 2 = vừa khít diện tích
    function maxRectsPack(items, binW, binH, gap, heur, allowSkip) {
      let free = [{ x: 0, y: 0, w: binW, h: binH }];
      const out = [], leftover = [];
      for (const it of items) {
        const iw = it.w + gap, ih = it.h + gap;
        let best = null, b1 = Infinity, b2 = Infinity;
        for (const f of free) {
          for (let r = 0; r < 2; r++) {
            if (r === 1 && Math.abs(iw - ih) < 1e-9) break;
            const w = r ? ih : iw, h = r ? iw : ih;
            if (w > f.w + 1e-9 || h > f.h + 1e-9) continue;
            const lw = f.w - w, lh = f.h - h;
            let s1, s2;
            if (heur === 0) { s1 = Math.min(lw, lh); s2 = Math.max(lw, lh); }
            else if (heur === 1) { s1 = f.y + h; s2 = f.x; }
            else { s1 = f.w * f.h - w * h; s2 = Math.min(lw, lh); }
            if (s1 < b1 - 1e-9 || (Math.abs(s1 - b1) <= 1e-9 && s2 < b2)) { b1 = s1; b2 = s2; best = { x: f.x, y: f.y, w, h, r }; }
          }
        }
        if (!best) { if (!allowSkip) return null; leftover.push(it); continue; }
        out.push({ item: it, x: best.x, y: best.y, rot: best.r });
        const keep = [], created = [];
        for (const f of free) {
          if (best.x >= f.x + f.w || best.x + best.w <= f.x || best.y >= f.y + f.h || best.y + best.h <= f.y) { keep.push(f); continue; }
          if (best.x > f.x) created.push({ x: f.x, y: f.y, w: best.x - f.x, h: f.h });
          if (best.x + best.w < f.x + f.w) created.push({ x: best.x + best.w, y: f.y, w: f.x + f.w - best.x - best.w, h: f.h });
          if (best.y > f.y) created.push({ x: f.x, y: f.y, w: f.w, h: best.y - f.y });
          if (best.y + best.h < f.y + f.h) created.push({ x: f.x, y: best.y + best.h, w: f.w, h: f.y + f.h - best.y - best.h });
        }
        free = keep.concat(prune(created, keep));
      }
      return allowSkip ? { placed: out, leftover } : out;
    }

    function buildItems(n, ctx, useComp, rng, skipSmall) {
      const T = new Map();
      for (const s of ctx.specs.values()) T.set(s.id, skipSmall && ctx.small.has(s.id) ? 0 : n * s.qty);
      const items = [];
      if (useComp) {
        let list = ctx.comps;
        if (rng) list = ctx.comps.map((c) => ({ c, k: c.ratio * (1 + (rng() - 0.5) * 0.6) })).sort((a, b) => b.k - a.k).map((x) => x.c);
        for (const c of list) {
          if (rng && rng() < 0.15) continue;
          if (skipSmall && [...c.uses.keys()].some((id) => ctx.small.has(id))) continue;
          let k = Infinity;
          for (const [id, cnt] of c.uses) k = Math.min(k, Math.floor(T.get(id) / cnt));
          if (rng && k > 1 && rng() < 0.3) k = Math.max(1, Math.floor(k * (0.4 + 0.6 * rng())));
          if (!(k > 0)) continue;
          for (let i = 0; i < k; i++) items.push(c);
          for (const [id, cnt] of c.uses) T.set(id, T.get(id) - k * cnt);
        }
      }
      for (const s of ctx.specs.values()) {
        const k = T.get(s.id), it = ctx.singles.get(s.id);
        for (let i = 0; i < k; i++) items.push(it);
      }
      return items;
    }

    function sortedItems(n, ctx, cfg, rng, skipSmall) {
      const items = buildItems(n, ctx, cfg.useComp, cfg.rand ? rng : null, skipSmall);
      const keyf = cfg.order === 0 ? (it) => it.w * it.h : cfg.order === 1 ? (it) => Math.max(it.w, it.h) : (it) => it.w + it.h;
      const keyed = items.map((it) => ({ it, k: keyf(it) * (cfg.rand ? 1 + (rng() - 0.5) * (cfg.noise || 0.3) : 1) }));
      keyed.sort((a, b) => b.k - a.k);
      return keyed.map((x) => x.it);
    }

    function tryLayout(n, ctx, cfg, rng) {
      const placed = maxRectsPack(sortedItems(n, ctx, cfg, rng), ctx.binW, ctx.binH, ctx.gap, cfg.heur);
      return placed ? { placed, extra: [] } : null;
    }

    // Đổi các khối đã xếp thành toạ độ đỉnh thật của từng mảnh (chưa gán set_id)
    function materialize(ctx, placed) {
      const recs = new Map();
      for (const spec of ctx.specs.values()) recs.set(spec.id, []);
      for (const pl of placed) {
        const it = pl.item, X = ctx.margin + pl.x, Y = ctx.margin + pl.y;
        for (const m of it.members) {
          const spec = ctx.specs.get(m.id);
          if (m.circle) {
            let cx = m.cx, cy = m.cy;
            if (pl.rot) { const t = cx; cx = -cy + X + it.h; cy = t + Y; } else { cx += X; cy += Y; }
            recs.get(m.id).push({ center: [round9(cx), round9(cy)], kx: cx, ky: cy });
            continue;
          }
          let theta, tx, ty;
          if (pl.rot) { theta = m.theta + Math.PI / 2; tx = -m.ty + X + it.h; ty = m.tx + Y; }
          else { theta = m.theta; tx = m.tx + X; ty = m.ty + Y; }
          const c = Math.cos(theta), s = Math.sin(theta);
          const verts = spec.vertices.map((p) => [round9(c * p[0] - s * p[1] + tx), round9(s * p[0] + c * p[1] + ty)]);
          let kx = 0, ky = 0;
          for (const v of verts) { kx += v[0]; ky += v[1]; }
          recs.get(m.id).push({ vertices: verts, kx: kx / verts.length, ky: ky / verts.length });
        }
      }
      return recs;
    }

    function assemble(ctx, layout) {
      const recs = layoutRecs(ctx, layout);
      const out = [];
      for (const spec of ctx.specs.values()) {
        const arr = recs.get(spec.id).sort((a, b) => a.kx - b.kx || a.ky - b.ky);
        arr.forEach((r, k) => {
          const o = { set_id: Math.floor(k / spec.qty) + 1, piece_id: spec.id };
          if (r.vertices) o.vertices = r.vertices; else o.center = r.center;
          out.push(o);
        });
      }
      out.sort((a, b) => a.set_id - b.set_id);
      return out;
    }

    /* ---------- Lấp chỗ trống bằng hình học thật ----------
       Sau khi MaxRects xếp xong, các mảnh không còn chỗ trong hình chữ nhật sẽ được thử đặt vào các khoảng trống
       giữa các mảnh (chỗ lõm, khe thon). Ảnh raster chỉ dùng để gợi ý vị trí xuất phát; mỗi vị trí đều được
       kiểm lại bằng khoảng cách vector chính xác với mọi mảnh lân cận (khe >= gap) trước khi nhận. */
    function pieceGeo(rec, spec) {
      if (rec.vertices) return mkPiece(rec.vertices);
      const r = spec.r, cx = rec.center[0], cy = rec.center[1];
      return { circle: true, cx, cy, r, minx: cx - r, miny: cy - r, maxx: cx + r, maxy: cy + r };
    }
    function gridRange(st, g, pad) {
      return [Math.max(0, Math.floor((g.minx - pad) / st.CELL)), Math.min(st.gw - 1, Math.floor((g.maxx + pad) / st.CELL)),
              Math.max(0, Math.floor((g.miny - pad) / st.CELL)), Math.min(st.gh - 1, Math.floor((g.maxy + pad) / st.CELL))];
    }
    function gridAdd(st, g, i) {
      const [x0, x1, y0, y1] = gridRange(st, g, 0);
      for (let cy = y0; cy <= y1; cy++) for (let cx = x0; cx <= x1; cx++) st.grid[cy * st.gw + cx].push(i);
    }
    function neighborsOf(st, g, pad) {
      if (st.stamp.length < st.geo.length + 8) st.stamp = new Int32Array(st.geo.length * 2 + 64);
      const mark = ++st.stampN, out = [];
      const [x0, x1, y0, y1] = gridRange(st, g, pad);
      for (let cy = y0; cy <= y1; cy++) for (let cx = x0; cx <= x1; cx++) {
        for (const i of st.grid[cy * st.gw + cx]) if (st.stamp[i] !== mark) { st.stamp[i] = mark; out.push(i); }
      }
      return out;
    }
    function markPiece(st, g) {
      const { res, nx, ny, occ } = st;
      if (g.circle) {
        const i0 = Math.max(0, Math.floor((g.cx - g.r) / res)), i1 = Math.min(nx - 1, Math.floor((g.cx + g.r) / res));
        const j0 = Math.max(0, Math.floor((g.cy - g.r) / res)), j1 = Math.min(ny - 1, Math.floor((g.cy + g.r) / res));
        for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
          if (Math.hypot((i + 0.5) * res - g.cx, (j + 0.5) * res - g.cy) <= g.r + res * 0.5) occ[j * nx + i] = 1;
        }
        return;
      }
      const P = g.pts, n = P.length;
      const j0 = Math.max(0, Math.floor(g.miny / res)), j1 = Math.min(ny - 1, Math.floor(g.maxy / res));
      for (let j = j0; j <= j1; j++) {
        const yc = (j + 0.5) * res, xs = [];
        for (let k = 0; k < n; k++) {
          const a = P[k], b = P[(k + 1) % n];
          if ((a[1] > yc) !== (b[1] > yc)) xs.push(a[0] + ((yc - a[1]) * (b[0] - a[0])) / (b[1] - a[1]));
        }
        xs.sort((u, v) => u - v);
        for (let q = 0; q + 1 < xs.length; q += 2) {
          const i0 = Math.max(0, Math.ceil(xs[q] / res - 0.5)), i1 = Math.min(nx - 1, Math.floor(xs[q + 1] / res - 0.5));
          for (let i = i0; i <= i1; i++) occ[j * nx + i] = 1;
        }
      }
      for (let k = 0; k < n; k++) {   // đánh dấu cả đường biên để không sót mảnh mỏng
        const a = P[k], b = P[(k + 1) % n], len = Math.hypot(b[0] - a[0], b[1] - a[1]), steps = Math.max(1, Math.ceil(len / (res * 0.5)));
        for (let t = 0; t <= steps; t++) {
          const x = a[0] + ((b[0] - a[0]) * t) / steps, y = a[1] + ((b[1] - a[1]) * t) / steps;
          const i = Math.floor(x / res), j = Math.floor(y / res);
          if (i >= 0 && i < nx && j >= 0 && j < ny) occ[j * nx + i] = 1;
        }
      }
    }
    function computeClear(st) {
      const { nx, ny, occ } = st, INF = 1e9, d = new Float32Array(nx * ny);
      for (let i = 0; i < d.length; i++) d[i] = occ[i] ? 0 : INF;
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const k = j * nx + i; let v = d[k]; if (v === 0) continue;
        if (i > 0) v = Math.min(v, d[k - 1] + 1);
        if (j > 0) { v = Math.min(v, d[k - nx] + 1); if (i > 0) v = Math.min(v, d[k - nx - 1] + 1.4142); if (i < nx - 1) v = Math.min(v, d[k - nx + 1] + 1.4142); }
        d[k] = v;
      }
      for (let j = ny - 1; j >= 0; j--) for (let i = nx - 1; i >= 0; i--) {
        const k = j * nx + i; let v = d[k]; if (v === 0) continue;
        if (i < nx - 1) v = Math.min(v, d[k + 1] + 1);
        if (j < ny - 1) { v = Math.min(v, d[k + nx] + 1); if (i < nx - 1) v = Math.min(v, d[k + nx + 1] + 1.4142); if (i > 0) v = Math.min(v, d[k + nx - 1] + 1.4142); }
        d[k] = v;
      }
      st.clear = d;
    }
    function makeFillState(ctx, recs) {
      const geo = [], items = [];
      for (const [id, arr] of recs) for (const r of arr) { geo.push(pieceGeo(r, ctx.specs.get(id))); items.push({ id, rec: r }); }
      const CELL = 100, res = 6;
      const st = {
        ctx, geo, CELL, gw: Math.ceil(ctx.L / CELL) + 1, gh: Math.ceil(ctx.W / CELL) + 1, res,
        nx: Math.ceil(ctx.L / res), ny: Math.ceil(ctx.W / res), stamp: new Int32Array(0), stampN: 0, extra: [], items, maxSeeds: 2000
      };
      st.grid = Array.from({ length: st.gw * st.gh }, () => []);
      st.occ = new Uint8Array(st.nx * st.ny);
      geo.forEach((g, i) => { gridAdd(st, g, i); markPiece(st, g); });
      computeClear(st);
      return st;
    }
    function orientVariants(spec, ctx) {
      if (ctx.orients.has(spec.id)) return ctx.orients.get(spec.id);
      let list;
      if (spec.type === "circle") list = [{ circle: true }];
      else {
        const base = ctx.singles.get(spec.id).members[0].theta, angs = [];
        const add = (th) => { const t = ((th % TAU) + TAU) % TAU; if (!angs.some((a) => Math.min(Math.abs(a - t), TAU - Math.abs(a - t)) < 0.02)) angs.push(t); };
        for (let k = 0; k < 4; k++) add(base + (k * Math.PI) / 2);
        const e = topEdges(spec.vertices, 1)[0];
        for (let k = 0; k < 4; k++) add(-e.ang + (k * Math.PI) / 2);
        list = angs.map((th) => {
          const pts = rotateAll(spec.vertices, Math.cos(th), Math.sin(th)), b = mkPiece(pts);
          const cx = (b.minx + b.maxx) / 2, cy = (b.miny + b.maxy) / 2;
          return { theta: th, cx, cy, hw: (b.maxx - b.minx) / 2, hh: (b.maxy - b.miny) / 2, rel: pts.map((q) => [q[0] - cx, q[1] - cy]) };
        });
      }
      ctx.orients.set(spec.id, list);
      return list;
    }
    function buildCand(spec, o, sx, sy) {
      if (spec.type === "circle") {
        const r = spec.r, cx = round9(sx), cy = round9(sy);
        return { circle: true, cx, cy, r, minx: cx - r, miny: cy - r, maxx: cx + r, maxy: cy + r };
      }
      return mkPiece(o.rel.map((q) => [round9(q[0] + sx), round9(q[1] + sy)]));
    }
    function feasibleAt(st, g, skip) {
      const ctx = st.ctx, m = ctx.margin, gap = ctx.gap;
      if (g.minx < m || g.miny < m || g.maxx > ctx.L - m || g.maxy > ctx.W - m) return false;
      for (const i of neighborsOf(st, g, gap + 1)) {
        if (i === skip) continue;
        const h = st.geo[i];
        if (h.minx > g.maxx + gap || h.maxx < g.minx - gap || h.miny > g.maxy + gap || h.maxy < g.miny - gap) continue;
        if (pairDist(g, h, gap + 0.5).d < gap) return false;
      }
      return true;
    }
    function insertPiece(st, spec, deadline) {
      const ctx = st.ctx, { nx, ny, res, clear } = st, m = ctx.margin;
      const ors = orientVariants(spec, ctx), single = ctx.singles.get(spec.id);
      const rho = Math.max(2, 0.3 * Math.min(single.w, single.h));
      const seeds = [];
      for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) {
        const x = (i + 0.5) * res, y = (j + 0.5) * res;
        const cl = Math.min(clear[j * nx + i] * res, x - m, ctx.L - m - x, y - m, ctx.W - m - y);
        if (cl >= rho) seeds.push([x, y]);
      }
      if (!seeds.length) return false;
      const stride = Math.max(1, Math.ceil(seeds.length / st.maxSeeds));
      let best = null, found = 0;
      outer:
      for (let si = 0; si < seeds.length; si += stride) {
        if (performance.now() > deadline) break;
        for (const o of ors) {
          const g = buildCand(spec, o, seeds[si][0], seeds[si][1]);
          if (!feasibleAt(st, g)) continue;
          const score = g.maxx + 0.001 * g.maxy;
          if (!best || score < best.score) best = { o, sx: seeds[si][0], sy: seeds[si][1], score };
          if (++found >= ctx.fillCap) break outer;
        }
      }
      if (!best) return false;
      let { o, sx, sy } = best;
      for (let round = 0; round < 3; round++) {   // trượt sát sang trái rồi xuống dưới để dồn chỗ trống
        for (const [dx, dy] of [[-1, 0], [0, -1]]) {
          let step = 32;
          while (step > 0.02) {
            if (feasibleAt(st, buildCand(spec, o, sx + dx * step, sy + dy * step))) { sx += dx * step; sy += dy * step; } else step /= 2;
          }
        }
      }
      const g = buildCand(spec, o, sx, sy);
      if (!feasibleAt(st, g)) return false;
      let rec;
      if (g.circle) rec = { center: [g.cx, g.cy], kx: g.cx, ky: g.cy };
      else {
        let kx = 0, ky = 0;
        for (const q of g.pts) { kx += q[0]; ky += q[1]; }
        rec = { vertices: g.pts, kx: kx / g.pts.length, ky: ky / g.pts.length };
      }
      st.geo.push(g); gridAdd(st, g, st.geo.length - 1); markPiece(st, g); computeClear(st);
      st.extra.push({ id: spec.id, rec });
      st.items.push({ id: spec.id, rec });
      return true;
    }
    function gridRemove(st, g, i) {
      const [x0, x1, y0, y1] = gridRange(st, g, 0);
      for (let cy = y0; cy <= y1; cy++) for (let cx = x0; cx <= x1; cx++) {
        const arr = st.grid[cy * st.gw + cx], k = arr.indexOf(i);
        if (k >= 0) { arr[k] = arr[arr.length - 1]; arr.pop(); }
      }
    }
    function shiftGeo(g, dx, dy) {
      if (g.circle) { const cx = round9(g.cx + dx), cy = round9(g.cy + dy); return { circle: true, cx, cy, r: g.r, minx: cx - g.r, miny: cy - g.r, maxx: cx + g.r, maxy: cy + g.r }; }
      return mkPiece(g.pts.map((q) => [round9(q[0] + dx), round9(q[1] + dy)]));
    }
    // Trượt một mảnh theo hướng (dx, dy) đến khi chạm mảnh khác (cách đúng khe) hoặc mép vải
    function slidePiece(st, i, dx, dy) {
      let g = st.geo[i], total = 0, step = 64;
      while (step > 0.02) {
        const c = shiftGeo(g, dx * step, dy * step);
        if (feasibleAt(st, c, i)) { g = c; total += step; } else step /= 2;
      }
      if (total > 0) {
        gridRemove(st, st.geo[i], i); st.geo[i] = g; gridAdd(st, g, i);
        const rec = st.items[i].rec;
        if (g.circle) { rec.center = [g.cx, g.cy]; rec.kx = g.cx; rec.ky = g.cy; }
        else {
          let kx = 0, ky = 0;
          for (const q of g.pts) { kx += q[0]; ky += q[1]; }
          rec.vertices = g.pts; rec.kx = kx / g.pts.length; rec.ky = ky / g.pts.length;
        }
      }
      return total;
    }
    // Dồn mọi mảnh về góc dưới trái bằng hình học thật: mảnh lọt vào chỗ lõm của nhau, chỗ trống dồn về cuối tấm vải
    function compact(st, deadline, rounds) {
      for (let r = 0; r < rounds; r++) {
        const idx = st.geo.map((_, i) => i).sort((a, b) => st.geo[a].minx - st.geo[b].minx);
        let moved = 0;
        for (const i of idx) {
          if (performance.now() > deadline) return;
          moved += slidePiece(st, i, -1, 0);
          moved += slidePiece(st, i, 0, -1);
        }
        if (moved < 1) break;
      }
    }
    function rebuildRaster(st) { st.occ.fill(0); for (const g of st.geo) markPiece(st, g); computeClear(st); }
    function cloneRec(r) {
      return r.vertices ? { vertices: r.vertices.map((q) => q.slice()), kx: r.kx, ky: r.ky } : { center: r.center.slice(), kx: r.kx, ky: r.ky };
    }
    function recsOf(ctx, snap) {
      const recs = new Map();
      for (const spec of ctx.specs.values()) recs.set(spec.id, []);
      for (const it of snap) recs.get(it.id).push(it.rec);
      return recs;
    }
    function layoutRecs(ctx, layout) {
      if (layout.recs) return layout.recs;
      const recs = materialize(ctx, layout.placed);
      for (const e of layout.extra) recs.get(e.id).push(e.rec);
      return recs;
    }
    // Từ một bố cục n bộ: dồn mảnh về trái rồi thử nhét thêm nguyên một bộ vào chỗ trống phía phải, lặp lại đến khi hết chỗ hoặc hết giờ
    async function growLayout(ctx, layout, n0, deadline, onProgress) {
      const recs0 = new Map();
      for (const [id, arr] of layoutRecs(ctx, layout)) recs0.set(id, arr.map(cloneRec));
      const st = makeFillState(ctx, recs0);
      st.maxSeeds = 4000;
      const snapshot = () => st.items.map((it) => ({ id: it.id, rec: cloneRec(it.rec) }));
      let n = n0;
      await maybeYield(onProgress, `Đang dồn mảnh sát nhau (${n} bộ)…`);
      compact(st, deadline, 4);
      rebuildRaster(st);
      let best = snapshot();
      const need = [...ctx.specs.values()].flatMap((sp) => Array.from({ length: sp.qty }, () => sp)).sort((a, b) => b.area - a.area);
      while (performance.now() < deadline) {
        await maybeYield(onProgress, `Đang thử nhét thêm bộ thứ ${n + 1} vào chỗ trống…`);
        let ok = true;
        for (const sp of need) { if (!insertPiece(st, sp, deadline)) { ok = false; break; } }
        if (!ok) break;
        n++;
        compact(st, deadline, 3);
        rebuildRaster(st);
        best = snapshot();
      }
      return { n, layout: { recs: recsOf(ctx, best) } };
    }

    // Để các mảnh nhỏ ra ngoài: xếp các khối lớn bằng MaxRects, rồi nhét mảnh nhỏ vào khe trống bằng hình học thật
    function tryLayoutDefer(n, ctx, cfg, rng, deadline) {
      const placed = maxRectsPack(sortedItems(n, ctx, cfg, rng, true), ctx.binW, ctx.binH, ctx.gap, cfg.heur);
      if (!placed) { ctx.stats.deferBig++; return null; }
      const st = makeFillState(ctx, materialize(ctx, placed));
      const pieces = [];
      for (const id of ctx.small) { const sp = ctx.specs.get(id); for (let i = 0; i < n * sp.qty; i++) pieces.push(sp); }
      pieces.sort((a, b) => b.area - a.area);
      for (const sp of pieces) {
        if (!insertPiece(st, sp, deadline)) { ctx.stats.deferFail++; return null; }
      }
      ctx.stats.deferOk++;
      return { placed, extra: st.extra };
    }

    function tryLayoutFill(n, ctx, cfg, rng, deadline) {
      const res = maxRectsPack(sortedItems(n, ctx, cfg, rng), ctx.binW, ctx.binH, ctx.gap, cfg.heur, true);
      if (!res.leftover.length) return { placed: res.placed, extra: [] };
      const pieces = [];
      for (const it of res.leftover) for (const [id, cnt] of it.uses) for (let i = 0; i < cnt; i++) pieces.push(ctx.specs.get(id));
      if (pieces.length > ctx.maxLeft) { ctx.stats.tooMany++; return null; }
      pieces.sort((a, b) => b.area - a.area);
      const st = makeFillState(ctx, materialize(ctx, res.placed));
      for (const sp of pieces) { if (!insertPiece(st, sp, deadline)) { ctx.stats.insertFail++; ctx.stats.failBy = ctx.stats.failBy || {}; ctx.stats.failBy[sp.id] = (ctx.stats.failBy[sp.id] || 0) + 1; ctx.stats.leftN = (ctx.stats.leftN || 0) + pieces.length; return null; } ctx.stats.inserted++; }
      return { placed: res.placed, extra: st.extra };
    }

    async function optimize(input, specs, opt) {
      const { gap, margin, budgetMs, onProgress } = opt;
      const L = Number(input.L), W = Number(input.W);
      const t0 = performance.now(), deadline = t0 + budgetMs;
      const base = solveData(input, gap, margin, false);
      let setArea = 0;
      for (const s of specs.values()) setArea += s.area * s.qty;
      const UB = Math.floor((L * W) / setArea + 1e-9);
      const ctx = {
        specs, gap, margin, L, W, Lm: L - 2 * margin, Wm: W - 2 * margin,
        binW: L - 2 * margin + gap, binH: W - 2 * margin + gap, singles: new Map(), comps: [],
        K: budgetMs >= 40000 ? 8 : 4, S: budgetMs >= 40000 ? 14 : 8,
        stats: { attempts: 0, fill: 0, tooMany: 0, insertFail: 0, inserted: 0, deferBig: 0, deferFail: 0, deferOk: 0 }, small: new Set(), orients: new Map(), maxLeft: 60, fillCap: 12, extraDirs: budgetMs >= 40000 ? 24 : 12
      };
      const hardStop = t0 + budgetMs * 1.08;
      const result = (placements, n, note) => ({ placements, nSets: n, baseSets: base.nSets, UB, note, ms: performance.now() - t0 });

      for (const s of specs.values()) {
        const it = singleItem(s);
        const lw = Math.min(it.w, it.h), lh = Math.max(it.w, it.h);
        if (lw > Math.min(ctx.Lm, ctx.Wm) + 1e-9 || lh > Math.max(ctx.Lm, ctx.Wm) + 1e-9) return result(base.placements, base.nSets, "Có mảnh quá lớn so với bao nhỏ nhất, dùng bản xếp nhanh.");
        ctx.singles.set(s.id, it);
      }
      {
        let tot = 0;
        for (const s of specs.values()) tot += ctx.singles.get(s.id).w * ctx.singles.get(s.id).h * s.qty;
        for (const s of specs.values()) { const it = ctx.singles.get(s.id); if (it.w * it.h < 0.012 * tot && s.area * s.qty < 0.05 * setArea) ctx.small.add(s.id); }
        if (ctx.small.size === specs.size) ctx.small.clear();
      }
      if (UB < 1) return result([], 0, "");

      // 2) Ghép đôi: ưu tiên ghép mảnh với chính nó (xoay 180°), rồi các cặp mảnh lớn bù nhau
      const polys = [...specs.values()].filter((s) => s.type === "poly").sort((a, b) => b.area - a.area);
      const tasks = polys.map((s) => [s, s]);
      const cross = [];
      for (let i = 0; i < Math.min(12, polys.length); i++) for (let j = i + 1; j < polys.length; j++) cross.push([polys[i], polys[j]]);
      cross.sort((a, b) => (b[0].area + b[1].area) - (a[0].area + a[1].area));
      tasks.push(...cross);
      const compDeadline = Math.min(t0 + budgetMs * 0.18, t0 + 18000);
      const compDeadline2 = Math.min(t0 + budgetMs * 0.28, t0 + 26000);
      const compDeadline3 = Math.min(t0 + budgetMs * 0.36, t0 + 34000);
      const addComp = (comp) => {
        let baseline = 0;
        for (const [id, c] of comp.uses) baseline += c * ctx.singles.get(id).w * ctx.singles.get(id).h;
        comp.savings = baseline - comp.w * comp.h;
        comp.ratio = comp.savings / baseline;
        if (comp.ratio > 0.02) ctx.comps.push(comp);
      };
      let done = 0;
      for (const [A, B] of tasks) {
        if (performance.now() > compDeadline) break;
        await maybeYield(onProgress, `Đang ghép các mảnh bù nhau (${done}/${tasks.length} cặp)…`);
        done++;
        const GA = ctx.singles.get(A.id), GB = ctx.singles.get(B.id);
        for (const best of tryPairG(GA, GB, ctx, compDeadline, true)) {
          if (best.rect.area < 0.995 * (GA.w * GA.h + GB.w * GB.h)) addComp(composeGroups(GA, GB, best));
        }
      }
      // Xếp chồng nhiều bản cùng chiều (dải cong, cụm 2 mảnh...)
      {
        const stackDeadline = Math.min(t0 + budgetMs * 0.24, t0 + 24000);
        const bestBySig = new Map();
        for (const c of ctx.comps) {
          const sig = [...c.uses].map((x) => x.join(":")).sort().join("+");
          if (!bestBySig.has(sig) || c.savings > bestBySig.get(sig).savings) bestBySig.set(sig, c);
        }
        const bases = polys.slice(0, 3).map((sp) => ctx.singles.get(sp.id))
          .concat([...bestBySig.values()].sort((a, b) => b.savings - a.savings).slice(0, 5));
        let si = 0;
        for (const G of bases) {
          if (performance.now() > stackDeadline) break;
          await maybeYield(onProgress, `Đang thử xếp chồng nhiều bản cùng chiều (${si++}/${bases.length})…`);
          for (const it of stackCandidates(G, ctx, stackDeadline)) addComp(it);
        }
      }
      // Các tầng sau: ghép các cụm tốt nhất với nhau (2 mảnh thành 4, 4 thành 8...)
      let done2 = 0;
      for (let level = 2; level <= 3; level++) {
        // chọn cụm tốt nhất của từng loại tổ hợp mảnh (để không bị cụm của một loại lấn hết), ưu tiên cụm tiết kiệm nhiều diện tích
        const bySig = new Map();
        for (const c of ctx.comps) {
          const sig = [...c.uses].map((x) => x.join(":")).sort().join("+");
          if (!bySig.has(sig)) bySig.set(sig, []);
          bySig.get(sig).push(c);
        }
        const top = [...bySig.values()].flatMap((arr) => arr.sort((a, b) => b.savings - a.savings).slice(0, 2))
          .sort((a, b) => b.savings - a.savings).slice(0, level === 2 ? 8 : 6);
        const pairs2 = [];
        for (let i = 0; i < top.length; i++) for (let j = i; j < top.length; j++) pairs2.push([top[i], top[j]]);
        pairs2.sort((x, y) => (y[0] === y[1]) - (x[0] === x[1]) || (y[0].savings + y[1].savings) - (x[0].savings + x[1].savings));
        const lvlDeadline = level === 2 ? compDeadline2 : compDeadline3;
        for (const [GA, GB] of pairs2) {
          if (performance.now() > lvlDeadline) break;
          await maybeYield(onProgress, `Đang ghép cụm lớn hơn (tầng ${level}, ${done2++} cặp)…`);
          for (const best of tryPairG(GA, GB, ctx, lvlDeadline, true)) {
            if (best.rect.area < 0.995 * (GA.w * GA.h + GB.w * GB.h)) addComp(composeGroups(GA, GB, best));
          }
        }
      }
      ctx.comps.sort((a, b) => b.ratio - a.ratio || b.savings - a.savings);
      if (opt.debugCtx) opt.debugCtx(ctx);
      if (opt.debugStats) opt.debugStats(ctx.stats);

      // 3) MaxRects + tìm nhị phân số bộ, rồi thử n+1 bằng xáo trộn ngẫu nhiên đến hết thời gian
      const configs = [];
      for (const useComp of ctx.comps.length ? [true, false] : [false])
        for (const order of [0, 1, 2]) for (const heur of [0, 2, 1]) configs.push({ useComp, order, heur, rand: false });
      const feasible = async (n) => {
        for (const cfg of configs) {
          if (performance.now() > hardStop) return null;
          await maybeYield(onProgress, `Đang tìm số bộ lớn nhất (thử ${n} bộ)…`);
          const placed = tryLayout(n, ctx, cfg, null);
          if (placed) return placed;
        }
        return null;
      };
      let lo = 0, hi = UB + 1, bestPlaced = null;
      while (lo + 1 < hi) {
        const mid = (lo + hi) >> 1;
        const p = await feasible(mid);
        if (p) { lo = mid; bestPlaced = p; } else hi = mid;
      }
      const growSlice = () => Math.min(deadline, performance.now() + Math.max(10000, budgetMs * 0.35));
      if (lo > 0 && bestPlaced) {
        const g = await growLayout(ctx, bestPlaced, lo, growSlice(), onProgress);
        if (g.n >= lo) { lo = g.n; bestPlaced = g.layout; }
      }
      const rng = mulberry32(20261218);
      let attempts = 0, lastGain = performance.now();
      const stall = Math.max(8000, budgetMs * 0.35);   // không tiến thêm trong khoảng này thì dừng, để thời gian chạy ngắn
      while (performance.now() < deadline && lo < UB && performance.now() - lastGain < stall) {
        const n = lo + 1;
        attempts++;
        const cfg = { useComp: ctx.comps.length ? rng() < 0.75 : false, order: (rng() * 3) | 0, heur: (rng() * 3) | 0, rand: true, noise: 0.1 + rng() * 0.5 };
        await maybeYield(onProgress, `Đang thử xếp ${n} bộ (lần ${attempts}), hiện có ${lo} bộ, cận trên ${UB}…`);
        const dice = rng();
        const mode = ctx.small.size && dice < 0.55 ? 2 : dice < 0.85 ? 1 : 0;
        ctx.stats.attempts++; if (mode === 1) ctx.stats.fill++;
        const placed = mode === 2 ? tryLayoutDefer(n, ctx, cfg, rng, deadline) : mode === 1 ? tryLayoutFill(n, ctx, cfg, rng, deadline) : tryLayout(n, ctx, cfg, rng);
        if (placed) {
          lo = n; bestPlaced = placed; attempts = 0; lastGain = performance.now();
          const g = await growLayout(ctx, bestPlaced, lo, growSlice(), onProgress);
          if (g.n >= lo) { lo = g.n; bestPlaced = g.layout; }
          lastGain = performance.now();
        }
      }

      if (lo <= base.nSets) return result(base.placements, base.nSets, "Bản xếp nhanh đã tốt bằng hoặc hơn, giữ bản xếp nhanh.");
      const placements = assemble(ctx, bestPlaced);
      const rep = validate(input, specs, placements, MIN_GAP);
      if (rep.total > 0) return result(base.placements, base.nSets, `Bố cục tối ưu có ${rep.total} vi phạm nên đã quay về bản xếp nhanh.`);
      return result(placements, lo, "");
    }

    
(async () => {
  const [, , inp, outp, secs] = process.argv;
  if (!inp || !outp) { console.error("Cách dùng: node solver.js input.json output.json [so_giay]"); process.exit(1); }
  const input = JSON.parse(fs.readFileSync(inp, "utf8"));
  const info = buildSpecs(input);
  const budgetMs = Math.min(105, Math.max(2, Number(secs) || 90)) * 1000;
  const res = await optimize(input, info.specs, { gap: 1.001, margin: 0.001, budgetMs, onProgress: () => {} });
  const rep = validate(input, info.specs, res.placements, MIN_GAP);
  if (rep.total > 0) { console.error("Cảnh báo: bố cục còn " + rep.total + " vi phạm, ghi output rỗng."); fs.writeFileSync(outp, JSON.stringify({ placements: [] })); process.exit(2); }
  fs.writeFileSync(outp, JSON.stringify({ placements: res.placements }));
  console.log(`n=${rep.nValid} bộ, WA=${rep.WA.toFixed(2)} mm2, dùng vải ${(rep.util * 100).toFixed(2)}%, khe nhỏ nhất ${rep.minDist.toFixed(4)} mm, ${(res.ms / 1000).toFixed(1)} s`);
})();
