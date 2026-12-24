/**
 * Browser Computer Vision Pipeline (OpenCV-compatible HSV + Morphology + Watershed).
 * Direct port of fuzztomato/pipeline.py running on Canvas ImageData with zero backend.
 */
(function (global) {
  // Reused offscreen canvases for zero-GC live streaming
  const resizeCanvas = document.createElement("canvas");
  const resizeCtx = resizeCanvas.getContext("2d", { willReadFrequently: true });
  const stageCanvas = document.createElement("canvas");
  const stageCtx = stageCanvas.getContext("2d");

  function getGaussianKernel1D(ksize) {
    const k = ksize | 1;
    if (k <= 1) return Float32Array.of(1);
    if (k === 5) return Float32Array.of(0.0625, 0.25, 0.375, 0.25, 0.0625);
    const sigma = 0.3 * ((k - 1) * 0.5 - 1) + 0.8;
    const half = (k - 1) >> 1;
    const ker = new Float32Array(k);
    let sum = 0;
    for (let i = 0; i < k; i++) {
      const d = i - half;
      const v = Math.exp(-(d * d) / (2 * sigma * sigma));
      ker[i] = v;
      sum += v;
    }
    for (let i = 0; i < k; i++) ker[i] /= sum;
    return ker;
  }

  function gaussianBlurRGB(rgba, W, H, ksize) {
    const N = W * H;
    const out = new Uint8Array(N * 3);
    const k = ksize | 1;
    if (k <= 1) {
      for (let i = 0, p = 0, q = 0; i < N; i++, p += 4, q += 3) {
        out[q] = rgba[p];
        out[q + 1] = rgba[p + 1];
        out[q + 2] = rgba[p + 2];
      }
      return out;
    }

    const ker = getGaussianKernel1D(k);
    const half = (k - 1) >> 1;
    const tmp = new Float32Array(N * 3);

    // Horizontal pass
    for (let y = 0; y < H; y++) {
      const row = y * W;
      for (let x = 0; x < W; x++) {
        let r = 0, g = 0, b = 0;
        for (let j = -half; j <= half; j++) {
          const sx = x + j < 0 ? 0 : x + j >= W ? W - 1 : x + j;
          const p = (row + sx) * 4;
          const w = ker[j + half];
          r += rgba[p] * w;
          g += rgba[p + 1] * w;
          b += rgba[p + 2] * w;
        }
        const q = (row + x) * 3;
        tmp[q] = r;
        tmp[q + 1] = g;
        tmp[q + 2] = b;
      }
    }

    // Vertical pass
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        let r = 0, g = 0, b = 0;
        for (let j = -half; j <= half; j++) {
          const sy = y + j < 0 ? 0 : y + j >= H ? H - 1 : y + j;
          const p = (sy * W + x) * 3;
          const w = ker[j + half];
          r += tmp[p] * w;
          g += tmp[p + 1] * w;
          b += tmp[p + 2] * w;
        }
        const q = (y * W + x) * 3;
        out[q] = Math.round(r);
        out[q + 1] = Math.round(g);
        out[q + 2] = Math.round(b);
      }
    }
    return out;
  }

  function rgbToHsvCV(rgb, W, H) {
    const N = W * H;
    const hArr = new Uint8Array(N);
    const sArr = new Uint8Array(N);
    const vArr = new Uint8Array(N);
    const cArr = new Uint8Array(N);
    for (let i = 0, p = 0; i < N; i++, p += 3) {
      const r = rgb[p], g = rgb[p + 1], b = rgb[p + 2];
      const vmax = r > g ? (r > b ? r : b) : (g > b ? g : b);
      const vmin = r < g ? (r < b ? r : b) : (g < b ? g : b);
      const diff = vmax - vmin;
      vArr[i] = vmax;
      cArr[i] = diff;
      if (vmax === 0 || diff === 0) {
        sArr[i] = 0;
        hArr[i] = 0;
        continue;
      }
      sArr[i] = Math.round((255 * diff) / vmax);
      let h;
      if (vmax === r) h = (60 * (g - b)) / diff;
      else if (vmax === g) h = 120 + (60 * (b - r)) / diff;
      else h = 240 + (60 * (r - g)) / diff;
      if (h < 0) h += 360;
      let hcv = Math.round(h * 0.5);
      if (hcv >= 180) hcv = 0;
      hArr[i] = hcv;
    }
    return { H: hArr, S: sArr, V: vArr, C: cArr };
  }

  function dilateEllipse5(src, W, H) {
    const dst = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) {
      const row = y * W;
      for (let x = 0; x < W; x++) {
        if (!src[row + x]) continue;
        for (let dy = -2; dy <= 2; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= H) continue;
          const rx = dy === -2 || dy === 2 ? 1 : 2;
          const nrow = ny * W;
          const xStart = x - rx < 0 ? 0 : x - rx;
          const xEnd = x + rx >= W ? W - 1 : x + rx;
          for (let nx = xStart; nx <= xEnd; nx++) dst[nrow + nx] = 1;
        }
      }
    }
    return dst;
  }

  function erodeEllipse5(src, W, H) {
    const dst = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) {
      const row = y * W;
      for (let x = 0; x < W; x++) {
        if (!src[row + x]) continue;
        let ok = true;
        for (let dy = -2; dy <= 2 && ok; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= H) continue;
          const rx = dy === -2 || dy === 2 ? 1 : 2;
          const nrow = ny * W;
          const xStart = x - rx < 0 ? 0 : x - rx;
          const xEnd = x + rx >= W ? W - 1 : x + rx;
          for (let nx = xStart; nx <= xEnd; nx++) {
            if (!src[nrow + nx]) {
              ok = false;
              break;
            }
          }
        }
        if (ok) dst[row + x] = 1;
      }
    }
    return dst;
  }

  function fillHoles(fg, W, H) {
    const N = W * H;
    const vis = new Uint8Array(N);
    const stack = new Int32Array(N);
    let top = 0;

    function push(idx) {
      if (!fg[idx] && !vis[idx]) {
        vis[idx] = 1;
        stack[top++] = idx;
      }
    }

    for (let x = 0; x < W; x++) {
      push(x);
      push((H - 1) * W + x);
    }
    for (let y = 1; y < H - 1; y++) {
      push(y * W);
      push(y * W + (W - 1));
    }

    while (top > 0) {
      const p = stack[--top];
      const x = p % W;
      const y = (p - x) / W;
      if (x > 0) push(p - 1);
      if (x + 1 < W) push(p + 1);
      if (y > 0) push(p - W);
      if (y + 1 < H) push(p + W);
    }

    const filled = new Uint8Array(N);
    for (let i = 0; i < N; i++) filled[i] = vis[i] ? 0 : 1;
    return filled;
  }

  function segmentForeground(S, V, C, W, H, cfg) {
    const N = W * H;
    const fg = new Uint8Array(N);
    const sMin = cfg.bg_sat_max;
    const vMin = cfg.bg_val_min;
    const cMin = cfg.min_chroma || 0;
    for (let i = 0; i < N; i++) {
      if (S[i] >= sMin && V[i] >= vMin && C[i] >= cMin) fg[i] = 1;
    }
    // Open first to drop small noise specks without bridging nearby fruits, then close small gaps & fill holes
    const opened = dilateEllipse5(erodeEllipse5(fg, W, H), W, H);
    const closed = erodeEllipse5(dilateEllipse5(opened, W, H), W, H);
    return fillHoles(closed, W, H);
  }

  function connectedComponents8(mask, W, H) {
    const N = W * H;
    const labels = new Int32Array(N);
    const queue = new Int32Array(N);
    let n = 0;

    for (let i = 0; i < N; i++) {
      if (!mask[i] || labels[i]) continue;
      n++;
      labels[i] = n;
      let head = 0, tail = 0;
      queue[tail++] = i;
      while (head < tail) {
        const p = queue[head++];
        const x = p % W;
        const y = (p - x) / W;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= H) continue;
          const nrow = ny * W;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = x + dx;
            if (nx < 0 || nx >= W) continue;
            const np = nrow + nx;
            if (mask[np] && !labels[np]) {
              labels[np] = n;
              queue[tail++] = np;
            }
          }
        }
      }
    }
    return { labels, n };
  }

  // Exact Felzenszwalb-Huttenlocher 1D squared Euclidean distance transform
  function dt1d(f, d, v, z, n) {
    let k = 0;
    v[0] = 0;
    z[0] = -1e12;
    z[1] = 1e12;
    for (let q = 1; q < n; q++) {
      let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) {
        k--;
        s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      }
      k++;
      v[k] = q;
      z[k] = s;
      z[k + 1] = 1e12;
    }
    k = 0;
    for (let q = 0; q < n; q++) {
      while (z[k + 1] < q) k++;
      const dx = q - v[k];
      d[q] = dx * dx + f[v[k]];
    }
  }

  function distanceTransformL2(filled, W, H) {
    const N = W * H;
    const INF = 1e9;
    const grid = new Float32Array(N);
    let hasZero = false;
    for (let i = 0; i < N; i++) {
      if (filled[i]) grid[i] = INF;
      else {
        grid[i] = 0;
        hasZero = true;
      }
    }
    if (!hasZero) {
      grid.fill(1);
      return grid;
    }

    const maxDim = Math.max(W, H);
    const f = new Float64Array(maxDim);
    const d = new Float64Array(maxDim);
    const v = new Int32Array(maxDim);
    const z = new Float64Array(maxDim + 1);

    // Transform columns
    for (let x = 0; x < W; x++) {
      for (let y = 0; y < H; y++) f[y] = grid[y * W + x];
      dt1d(f, d, v, z, H);
      for (let y = 0; y < H; y++) grid[y * W + x] = d[y];
    }

    // Transform rows
    for (let y = 0; y < H; y++) {
      const row = y * W;
      for (let x = 0; x < W; x++) f[x] = grid[row + x];
      dt1d(f, d, v, z, W);
      for (let x = 0; x < W; x++) grid[row + x] = Math.sqrt(d[x]);
    }
    return grid;
  }

  function dominantHueAt(x, y, W, H, ripeAll, unripeAll) {
    let r = 0, u = 0;
    const x0 = Math.max(0, x - 12), x1 = Math.min(W - 1, x + 12);
    const y0 = Math.max(0, y - 12), y1 = Math.min(H - 1, y + 12);
    for (let yy = y0; yy <= y1; yy += 2) {
      const row = yy * W;
      for (let xx = x0; xx <= x1; xx += 2) {
        const idx = row + xx;
        if (ripeAll[idx]) r++;
        if (unripeAll[idx]) u++;
      }
    }
    if (r >= 6 && r > u * 1.4) return "R";
    if (u >= 6 && u > r * 1.4) return "U";
    return "N";
  }

  function splitTouching(filled, W, H, cfg, ripeAll, unripeAll) {
    const { labels: comp, n: ncomp } = connectedComponents8(filled, W, H);
    if (!cfg.split_touching || ncomp === 0) {
      return { labels: comp, n: ncomp };
    }

    const N = W * H;
    const dist = distanceTransformL2(filled, W, H);

    // Find 7x7 local distance maxima (radius >= 7 px) per component
    const compPeaks = Array.from({ length: ncomp + 1 }, () => []);
    for (let y = 0; y < H; y++) {
      const row = y * W;
      for (let x = 0; x < W; x++) {
        const p = row + x;
        const c = comp[p];
        if (!c) continue;
        const dv = dist[p];
        if (dv < 7) continue;

        let isMax = true;
        for (let dy = -3; dy <= 3 && isMax; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= H) continue;
          const nrow = ny * W;
          for (let dx = -3; dx <= 3; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = x + dx;
            if (nx < 0 || nx >= W) continue;
            const nd = dist[nrow + nx];
            if (nd > dv || (nd === dv && nrow + nx < p)) {
              isMax = false;
              break;
            }
          }
        }
        if (isMax) {
          compPeaks[c].push({ x, y, dist: dv, hue: dominantHueAt(x, y, W, H, ripeAll, unripeAll) });
        }
      }
    }

    // Validate distinct tomato peaks via saddle-dip check along straight line between peaks
    const compAccepted = new Array(ncomp + 1);
    const compBaseLabel = new Int32Array(ncomp + 1);
    let totalLabels = 0;
    const frac = cfg.split_peak_frac;

    for (let c = 1; c <= ncomp; c++) {
      const cands = compPeaks[c];
      if (cands.length <= 1) {
        totalLabels++;
        compBaseLabel[c] = totalLabels;
        compAccepted[c] = null;
        continue;
      }
      cands.sort((a, b) => b.dist - a.dist);
      const acc = [cands[0]];
      for (let i = 1; i < cands.length; i++) {
        const p = cands[i];
        let keep = true;
        for (let j = 0; j < acc.length; j++) {
          const q = acc[j];
          const sep = Math.hypot(p.x - q.x, p.y - q.y);
          if (sep < 0.55 * (p.dist + q.dist)) {
            keep = false;
            break;
          }
          // Sample minimum distance along segment p -> q
          let minBridge = Math.min(p.dist, q.dist);
          for (let s = 1; s < 16; s++) {
            const t = s / 16;
            const sx = Math.round(p.x + (q.x - p.x) * t);
            const sy = Math.round(p.y + (q.y - p.y) * t);
            const sd = dist[sy * W + sx];
            if (sd < minBridge) minBridge = sd;
          }
          const diffHue = p.hue !== "N" && q.hue !== "N" && p.hue !== q.hue;
          const threshold = diffHue && sep >= 0.72 * (p.dist + q.dist)
            ? Math.max(frac, 0.94)
            : frac;
          if (minBridge >= threshold * p.dist) {
            keep = false;
            break;
          }
        }
        if (keep) acc.push(p);
      }
      if (acc.length <= 1) {
        totalLabels++;
        compBaseLabel[c] = totalLabels;
        compAccepted[c] = null;
      } else {
        compBaseLabel[c] = totalLabels + 1;
        compAccepted[c] = acc;
        totalLabels += acc.length;
      }
    }

    // Assign pixels using Power Diagram (Laguerre-Voronoi): exact radical axis for unequal touching fruits
    const lab = new Int32Array(N);
    for (let y = 0; y < H; y++) {
      const row = y * W;
      for (let x = 0; x < W; x++) {
        const i = row + x;
        const c = comp[i];
        if (!c) continue;
        const acc = compAccepted[c];
        if (!acc) {
          lab[i] = compBaseLabel[c];
          continue;
        }
        let bestIdx = 0;
        let bestPow = 1e18;
        for (let k = 0; k < acc.length; k++) {
          const pk = acc[k];
          const dx = x - pk.x;
          const dy = y - pk.y;
          const pow = dx * dx + dy * dy - pk.dist * pk.dist;
          if (pow < bestPow) {
            bestPow = pow;
            bestIdx = k;
          }
        }
        lab[i] = compBaseLabel[c] + bestIdx;
      }
    }

    return { labels: lab, n: totalLabels };
  }

  // Andrew's Monotone Chain convex hull over boundary pixel corners -> exact outer polygon area
  function computeSolidity(pts) {
    if (pts.length < 3) return 1;
    pts.sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y));
    const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

    const lower = [];
    for (let i = 0; i < pts.length; i++) {
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], pts[i]) <= 0) {
        lower.pop();
      }
      lower.push(pts[i]);
    }
    const upper = [];
    for (let i = pts.length - 1; i >= 0; i--) {
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], pts[i]) <= 0) {
        upper.pop();
      }
      upper.push(pts[i]);
    }
    lower.pop();
    upper.pop();
    const hull = lower.concat(upper);
    if (hull.length < 3) return 1;

    let area2 = 0;
    for (let i = 0; i < hull.length; i++) {
      const p1 = hull[i];
      const p2 = hull[(i + 1) % hull.length];
      area2 += p1.x * p2.y - p2.x * p1.y;
    }
    return Math.abs(area2) * 0.5;
  }

  function inHueRanges(h, ranges) {
    for (let i = 0; i < ranges.length; i++) {
      if (h >= ranges[i][0] && h <= ranges[i][1]) return true;
    }
    return false;
  }

  // OpenCV COLORMAP_HSV approximation for debug split labels
  function hsvToRgb(hDeg, s, v) {
    const c = v * s;
    const x = c * (1 - Math.abs(((hDeg / 60) % 2) - 1));
    const m = v - c;
    let r = 0, g = 0, b = 0;
    if (hDeg < 60) { r = c; g = x; }
    else if (hDeg < 120) { r = x; g = c; }
    else if (hDeg < 180) { g = c; b = x; }
    else if (hDeg < 240) { g = x; b = c; }
    else if (hDeg < 300) { r = x; b = c; }
    else { r = c; b = x; }
    return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
  }

  function rgbToDataURL(rgb, W, H) {
    stageCanvas.width = W;
    stageCanvas.height = H;
    const img = stageCtx.createImageData(W, H);
    const d = img.data;
    for (let i = 0, p = 0, q = 0; i < W * H; i++, p += 3, q += 4) {
      d[q] = rgb[p];
      d[q + 1] = rgb[p + 1];
      d[q + 2] = rgb[p + 2];
      d[q + 3] = 255;
    }
    stageCtx.putImageData(img, 0, 0);
    return stageCanvas.toDataURL("image/jpeg", 0.85);
  }

  function maskToDataURL(mask, W, H, tint) {
    stageCanvas.width = W;
    stageCanvas.height = H;
    const img = stageCtx.createImageData(W, H);
    const d = img.data;
    const tr = tint ? tint[0] : 255;
    const tg = tint ? tint[1] : 255;
    const tb = tint ? tint[2] : 255;
    for (let i = 0, q = 0; i < W * H; i++, q += 4) {
      if (mask[i]) {
        d[q] = tr;
        d[q + 1] = tg;
        d[q + 2] = tb;
      } else {
        d[q] = 10;
        d[q + 1] = 13;
        d[q + 2] = 17;
      }
      d[q + 3] = 255;
    }
    stageCtx.putImageData(img, 0, 0);
    return stageCanvas.toDataURL("image/png");
  }

  function labelsToDataURL(labels, W, H) {
    stageCanvas.width = W;
    stageCanvas.height = H;
    const img = stageCtx.createImageData(W, H);
    const d = img.data;
    for (let i = 0, q = 0; i < W * H; i++, q += 4) {
      const lbl = labels[i];
      if (lbl > 0) {
        const [r, g, b] = hsvToRgb(((lbl * 67) % 360), 0.82, 0.96);
        d[q] = r;
        d[q + 1] = g;
        d[q + 2] = b;
      } else {
        d[q] = 10;
        d[q + 1] = 13;
        d[q + 2] = 17;
      }
      d[q + 3] = 255;
    }
    stageCtx.putImageData(img, 0, 0);
    return stageCanvas.toDataURL("image/png");
  }

  function annotateToDataURL(rawRGBA, W, H, tomatoes) {
    stageCanvas.width = W;
    stageCanvas.height = H;
    const img = stageCtx.createImageData(W, H);
    img.data.set(rawRGBA);
    stageCtx.putImageData(img, 0, 0);

    const COL = {
      Ripe: "#ef4444",
      Unripe: "#22c55e",
      Uncertain: "#f59e0b",
    };

    stageCtx.lineWidth = 2.5;
    stageCtx.font = "600 13px system-ui, -apple-system, sans-serif";
    for (const t of tomatoes) {
      const [x, y, bw, bh] = t.box;
      const col = COL[t.label];
      stageCtx.strokeStyle = col;
      stageCtx.strokeRect(x, y, bw, bh);

      const text = `#${t.id} ${t.label} ${Math.round(t.score)}`;
      const tw = stageCtx.measureText(text).width;
      const ly = Math.max(y - 22, 4);
      stageCtx.fillStyle = "rgba(10, 13, 17, 0.82)";
      stageCtx.fillRect(x, ly, tw + 12, 19);
      stageCtx.fillStyle = col;
      stageCtx.fillText(text, x + 6, ly + 14);
    }
    return stageCanvas.toDataURL("image/jpeg", 0.88);
  }

  /**
   * Process an HTMLVideoElement, HTMLImageElement, or HTMLCanvasElement.
   */
  function processSource(source, cfgInput = {}, debug = false) {
    const cfg = { ...global.FuzzConfig.DEFAULT_CONFIG, ...cfgInput };
    const t0 = performance.now();

    const srcW = source.videoWidth || source.naturalWidth || source.width;
    const srcH = source.videoHeight || source.naturalHeight || source.height;
    if (!srcW || !srcH) {
      return { tomatoes: [], latency_ms: 0, size: [0, 0], stages: null };
    }

    const scale = srcW > cfg.max_width ? cfg.max_width / srcW : 1;
    const W = Math.max(1, Math.round(srcW * scale));
    const H = Math.max(1, Math.round(srcH * scale));

    resizeCanvas.width = W;
    resizeCanvas.height = H;
    resizeCtx.drawImage(source, 0, 0, W, H);
    const frameData = resizeCtx.getImageData(0, 0, W, H);
    const rgba = frameData.data;

    const blurRGB = gaussianBlurRGB(rgba, W, H, cfg.blur_ksize);
    const { H: hh, S: ss, V: vv, C: cc } = rgbToHsvCV(blurRGB, W, H);
    const filled = segmentForeground(ss, vv, cc, W, H, cfg);

    const N = W * H;
    const ripeAll = new Uint8Array(N);
    const unripeAll = new Uint8Array(N);
    const spec = new Uint8Array(N);
    const cMin = cfg.min_chroma || 0;

    for (let i = 0; i < N; i++) {
      const s = ss[i], v = vv[i], c = cc[i];
      if (s <= cfg.spec_sat_max && v >= cfg.spec_val_min) spec[i] = 1;
      if (s >= cfg.color_sat_min && v >= cfg.color_val_min && c >= cMin) {
        const h = hh[i];
        if (inHueRanges(h, cfg.ripe_hue)) ripeAll[i] = 1;
        if (inHueRanges(h, cfg.unripe_hue)) unripeAll[i] = 1;
      }
    }

    const { labels, n } = splitTouching(filled, W, H, cfg, ripeAll, unripeAll);

    // Aggregate bounding box, area, valid/color counts, and boundary pixels per label in 1 pass
    const areas = new Int32Array(n + 1);
    const minX = new Int32Array(n + 1).fill(W);
    const minY = new Int32Array(n + 1).fill(H);
    const maxX = new Int32Array(n + 1).fill(-1);
    const maxY = new Int32Array(n + 1).fill(-1);
    const validCnt = new Int32Array(n + 1);
    const ripeCnt = new Int32Array(n + 1);
    const unripeCnt = new Int32Array(n + 1);
    const boundaryPts = Array.from({ length: n + 1 }, () => []);

    for (let y = 0; y < H; y++) {
      const row = y * W;
      for (let x = 0; x < W; x++) {
        const i = row + x;
        const lbl = labels[i];
        if (lbl <= 0) continue;

        areas[lbl]++;
        if (x < minX[lbl]) minX[lbl] = x;
        if (x > maxX[lbl]) maxX[lbl] = x;
        if (y < minY[lbl]) minY[lbl] = y;
        if (y > maxY[lbl]) maxY[lbl] = y;

        if (!spec[i]) {
          validCnt[lbl]++;
          if (ripeAll[i]) ripeCnt[lbl]++;
          if (unripeAll[i]) unripeCnt[lbl]++;
        }

        // Collect packed boundary pixel indices for fast zero-GC convex hull check
        const isEdge =
          x === 0 || x === W - 1 || y === 0 || y === H - 1 ||
          labels[i - 1] !== lbl || labels[i + 1] !== lbl ||
          labels[i - W] !== lbl || labels[i + W] !== lbl;
        if (isEdge) {
          boundaryPts[lbl].push(i);
        }
      }
    }

    const minArea = cfg.min_area_frac * N;
    const maxArea = cfg.max_area_frac * N;
    const tomatoes = [];

    for (let lbl = 1; lbl <= n; lbl++) {
      const area = areas[lbl];
      if (area < minArea || area > maxArea) continue;

      const rawIdx = boundaryPts[lbl];
      const corners = [];
      for (let k = 0; k < rawIdx.length; k++) {
        const idx = rawIdx[k];
        const bx = idx % W;
        const by = (idx - bx) / W;
        corners.push({ x: bx, y: by }, { x: bx + 1, y: by }, { x: bx, y: by + 1 }, { x: bx + 1, y: by + 1 });
      }
      const hullArea = computeSolidity(corners);
      const solidity = hullArea > 0 ? area / hullArea : 1;
      if (solidity < cfg.min_solidity) continue;

      const nv = Math.max(validCnt[lbl], 1);
      const ripe = ripeCnt[lbl] / nv;
      const unripe = unripeCnt[lbl] / nv;
      const coverage = ripe + unripe;
      const { score, fuzzy } = global.FuzzLogic.infer(ripe, unripe);

      let label;
      if (coverage < cfg.min_coverage) {
        label = "Uncertain";
      } else {
        label = score >= cfg.ripe_threshold ? "Ripe" : "Unripe";
      }
      if (label === "Uncertain" && cfg.show_uncertain === false) {
        continue;
      }

      const x = minX[lbl];
      const y = minY[lbl];
      const bw = maxX[lbl] - x + 1;
      const bh = maxY[lbl] - y + 1;

      tomatoes.push({
        id: tomatoes.length + 1,
        label,
        score: Math.round(score * 10) / 10,
        confidence: Math.round((Math.abs(score - 50) / 50) * 100) / 100,
        ripe_ratio: Math.round(ripe * 1000) / 1000,
        unripe_ratio: Math.round(unripe * 1000) / 1000,
        coverage: Math.round(coverage * 1000) / 1000,
        solidity: Math.round(solidity * 1000) / 1000,
        box: [x, y, bw, bh],
        area,
        fuzzy,
      });
    }

    // Order left-to-right for stable indexing
    tomatoes.sort((a, b) => a.box[0] - b.box[0]);
    tomatoes.forEach((t, idx) => { t.id = idx + 1; });

    const latencyMs = Math.round((performance.now() - t0) * 10) / 10;
    let stages = null;

    if (debug) {
      const ripeFg = new Uint8Array(N);
      const unripeFg = new Uint8Array(N);
      const specFg = new Uint8Array(N);
      for (let i = 0; i < N; i++) {
        if (filled[i]) {
          ripeFg[i] = ripeAll[i];
          unripeFg[i] = unripeAll[i];
          specFg[i] = spec[i];
        }
      }

      stages = {
        "1_raw": resizeCanvas.toDataURL("image/jpeg", 0.88),
        "2_blurred": rgbToDataURL(blurRGB, W, H),
        "3_foreground_mask": maskToDataURL(filled, W, H, [241, 245, 249]),
        "4_split_labels": labelsToDataURL(labels, W, H),
        "5_ripe_mask": maskToDataURL(ripeFg, W, H, [248, 113, 113]),
        "6_unripe_mask": maskToDataURL(unripeFg, W, H, [74, 222, 128]),
        "7_glare_excluded": maskToDataURL(specFg, W, H, [250, 204, 21]),
        "8_annotated": annotateToDataURL(rgba, W, H, tomatoes),
      };
    }

    return {
      tomatoes,
      latency_ms: latencyMs,
      size: [W, H],
      stages,
    };
  }

  global.FuzzPipeline = {
    processSource,
  };
})(window);
