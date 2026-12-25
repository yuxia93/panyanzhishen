/**
 * Pure-client climbing hold segmentation & outline rendering utility for WeChat Mini Program.
 *
 * Works 100% on-device with Canvas 2D (zero server, zero cost, offline capable).
 * Uses Lab color modeling, Sobel edge barrier, Moore-neighbor contour tracing,
 * and normalized [0..1] coordinates so preview and exported JPG match 1:1.
 */

function rgbToLab(r, g, b) {
  let R = r / 255;
  let G = g / 255;
  let B = b / 255;
  R = R > 0.04045 ? Math.pow((R + 0.055) / 1.055, 2.4) : R / 12.92;
  G = G > 0.04045 ? Math.pow((G + 0.055) / 1.055, 2.4) : G / 12.92;
  B = B > 0.04045 ? Math.pow((B + 0.055) / 1.055, 2.4) : B / 12.92;

  const X = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047;
  const Y = (R * 0.2126 + G * 0.7152 + B * 0.0722) / 1.0;
  const Z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883;

  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(X);
  const fy = f(Y);
  const fz = f(Z);

  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

function rgbSat(r, g, b) {
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  return mx === 0 ? 0 : (mx - mn) / mx;
}

function median(arr) {
  if (!arr.length) return 0;
  const s = arr.slice().sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) * 0.5;
}

function labDist(a, b, wL, wA, wB) {
  const dl = (a[0] - b[0]) * wL;
  const da = (a[1] - b[1]) * wA;
  const db = (a[2] - b[2]) * wB;
  return Math.sqrt(dl * dl + da * da + db * db);
}

/**
 * Segment a hold on an ImageData buffer using normalized click points.
 *
 * @param {Uint8ClampedArray} data RGBA pixel array
 * @param {number} width ImageData width
 * @param {number} height ImageData height
 * @param {Array<[number, number]>} posPoints Normalized [0..1] positive points
 * @param {Array<[number, number]>} negPoints Normalized [0..1] negative points
 * @param {Object} opts { tolerance, shapeMode }
 * @returns {Array<[number, number]>} Normalized [0..1] contour polygon
 */
function segmentHoldFromPixels(data, width, height, posPoints, negPoints, opts) {
  if (!posPoints || !posPoints.length) return [];
  const options = opts || {};
  const shapeMode = options.shapeMode || 'smooth';
  const tolerance = typeof options.tolerance === 'number' ? options.tolerance : 24;

  const pPx = posPoints.map(([nx, ny]) => [
    Math.max(0, Math.min(width - 1, Math.round(nx * width))),
    Math.max(0, Math.min(height - 1, Math.round(ny * height)))
  ]);
  const nPx = (negPoints || []).map(([nx, ny]) => [
    Math.max(0, Math.min(width - 1, Math.round(nx * width))),
    Math.max(0, Math.min(height - 1, Math.round(ny * height)))
  ]);

  // Adaptive local crop window around clicked points
  let minX = pPx[0][0], maxX = pPx[0][0], minY = pPx[0][1], maxY = pPx[0][1];
  for (const [x, y] of pPx.concat(nPx)) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const spread = Math.max(maxX - minX, maxY - minY);
  const half = Math.max(Math.round(Math.max(width, height) * 0.16), Math.round(spread * 0.9) + 70);
  const cx = Math.round((minX + maxX) * 0.5);
  const cy = Math.round((minY + maxY) * 0.5);

  const x0 = Math.max(0, cx - half);
  const y0 = Math.max(0, cy - half);
  const x1 = Math.min(width - 1, cx + half);
  const y1 = Math.min(height - 1, cy + half);
  const cw = x1 - x0 + 1;
  const ch = y1 - y0 + 1;

  // Convert crop to Lab & grayscale luminance
  const n = cw * ch;
  const L = new Float32Array(n);
  const A = new Float32Array(n);
  const B = new Float32Array(n);
  const gray = new Float32Array(n);

  for (let y = 0; y < ch; y++) {
    const sy = y0 + y;
    for (let x = 0; x < cw; x++) {
      const sx = x0 + x;
      const pIdx = (sy * width + sx) * 4;
      const r = data[pIdx];
      const g = data[pIdx + 1];
      const b = data[pIdx + 2];
      const lab = rgbToLab(r, g, b);
      const i = y * cw + x;
      L[i] = lab[0];
      A[i] = lab[1];
      B[i] = lab[2];
      gray[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    }
  }

  // Sobel edge magnitude inside crop (acts as barrier so fill stops sharply at hold edges)
  const edge = new Float32Array(n);
  for (let y = 1; y < ch - 1; y++) {
    for (let x = 1; x < cw - 1; x++) {
      const i = y * cw + x;
      const gx =
        -gray[i - cw - 1] + gray[i - cw + 1] -
        2 * gray[i - 1] + 2 * gray[i + 1] -
        gray[i + cw - 1] + gray[i + cw + 1];
      const gy =
        -gray[i - cw - 1] - 2 * gray[i - cw] - gray[i - cw + 1] +
        gray[i + cw - 1] + 2 * gray[i + cw] + gray[i + cw + 1];
      edge[i] = Math.sqrt(gx * gx + gy * gy);
    }
  }

  // Sample median Lab around each positive seed (5x5 patch)
  const seeds = [];
  for (const [px, py] of pPx) {
    const lx = px - x0;
    const ly = py - y0;
    const ls = [], as = [], bs = [];
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const xx = Math.max(0, Math.min(cw - 1, lx + dx));
        const yy = Math.max(0, Math.min(ch - 1, ly + dy));
        const idx = yy * cw + xx;
        ls.push(L[idx]);
        as.push(A[idx]);
        bs.push(B[idx]);
      }
    }
    seeds.push([median(ls), median(as), median(bs)]);
  }

  // Estimate surrounding neutral wall color from low-saturation border pixels
  const wL = [], wA = [], wB = [];
  for (let x = 0; x < cw; x += 2) {
    const coords = [[x, 0], [x, ch - 1]];
    for (const [bx, by] of coords) {
      const pIdx = ((y0 + by) * width + (x0 + bx)) * 4;
      if (rgbSat(data[pIdx], data[pIdx + 1], data[pIdx + 2]) < 0.18) {
        const idx = by * cw + bx;
        wL.push(L[idx]); wA.push(A[idx]); wB.push(B[idx]);
      }
    }
  }
  const hasWallEst = wL.length >= 8;
  const wallLab = hasWallEst ? [median(wL), median(wA), median(wB)] : [80, 0, 0];

  // Build negative exclusion zone
  const negMask = new Uint8Array(n);
  const negR = 9;
  for (const [nx, ny] of nPx) {
    const lx = nx - x0;
    const ly = ny - y0;
    for (let dy = -negR; dy <= negR; dy++) {
      for (let dx = -negR; dx <= negR; dx++) {
        if (dx * dx + dy * dy <= negR * negR) {
          const xx = lx + dx;
          const yy = ly + dy;
          if (xx >= 0 && xx < cw && yy >= 0 && yy < ch) {
            negMask[yy * cw + xx] = 1;
          }
        }
      }
    }
  }

  // Region growing with Lab color similarity + edge barrier + wall rejection
  const mask = new Uint8Array(n);
  const visited = new Uint8Array(n);
  const queue = [];

  for (const [px, py] of pPx) {
    const lx = Math.max(0, Math.min(cw - 1, px - x0));
    const ly = Math.max(0, Math.min(ch - 1, py - y0));
    const idx = ly * cw + lx;
    if (!visited[idx]) {
      visited[idx] = 1;
      mask[idx] = 1;
      queue.push(idx);
    }
  }

  const dirs = [-1, 1, -cw, cw];
  let qHead = 0;
  const edgeThresh = 92;

  while (qHead < queue.length) {
    const curr = queue[qHead++];
    const cxL = curr % cw;
    const cyL = (curr - cxL) / cw;

    for (let d = 0; d < 4; d++) {
      const next = curr + dirs[d];
      const nxL = next % cw;
      const nyL = (next - nxL) / cw;
      if (nxL < 1 || nxL >= cw - 1 || nyL < 1 || nyL >= ch - 1) continue;
      if (Math.abs(nxL - cxL) + Math.abs(nyL - cyL) !== 1) continue;
      if (visited[next] || negMask[next]) continue;

      const lab = [L[next], A[next], B[next]];
      let dSeed = 1e9;
      for (let s = 0; s < seeds.length; s++) {
        // Weight chroma slightly higher so shading on the same hold stays connected
        const ds = labDist(lab, seeds[s], 0.72, 1.32, 1.32);
        if (ds < dSeed) dSeed = ds;
      }

      // Local step difference (smoothly allows gentle lighting gradient inside hold)
      const prevLab = [L[curr], A[curr], B[curr]];
      const dStep = labDist(lab, prevLab, 0.75, 1.15, 1.15);

      // Wall distance check prevents leaking into the white/gray climbing wall
      let closerToWall = false;
      if (hasWallEst) {
        const dWall = labDist(lab, wallLab, 0.72, 1.32, 1.32);
        if (dWall < dSeed * 0.92 && dWall < 15) {
          closerToWall = true;
        }
      }

      const hardEdge = edge[next] > edgeThresh && dStep > 8;
      if (!closerToWall && !hardEdge && dSeed <= tolerance && dStep <= tolerance * 0.7) {
        visited[next] = 1;
        mask[next] = 1;
        queue.push(next);
      } else {
        visited[next] = 1;
      }
    }
  }

  // Morphological close (radius 2) to seal tiny bolt holes / texture gaps
  const closed = morphClose(mask, cw, ch, 2);

  // Fill interior holes via flood fill from crop border
  const filled = fillHoles(closed, cw, ch);

  // Trace outer boundary contour (Moore-neighbor)
  const rawPts = traceContour(filled, cw, ch);
  if (rawPts.length < 6) return [];

  // Simplify & refine shape
  let finalPts;
  if (shapeMode === 'triangle') {
    const hull = convexHull(rawPts);
    finalPts = reduceToTriangle(hull);
  } else if (shapeMode === 'polygon') {
    const peri = polygonPerimeter(rawPts);
    finalPts = simplifyRDP(rawPts, Math.max(2.0, peri * 0.015));
  } else {
    const peri = polygonPerimeter(rawPts);
    const simp = simplifyRDP(rawPts, Math.max(1.5, peri * 0.008));
    finalPts = chaikinSmooth(simp, 1);
  }

  // Normalize to [0..1] in full image coordinates
  return finalPts.map(([lx, ly]) => [
    Number(((lx + x0) / width).toFixed(5)),
    Number(((ly + y0) / height).toFixed(5))
  ]);
}

function morphDilate(src, w, h, r) {
  const dst = new Uint8Array(w * h);
  for (let y = r; y < h - r; y++) {
    for (let x = r; x < w - r; x++) {
      let hit = 0;
      for (let dy = -r; dy <= r && !hit; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (dx * dx + dy * dy <= r * r && src[(y + dy) * w + (x + dx)]) {
            hit = 1;
            break;
          }
        }
      }
      dst[y * w + x] = hit;
    }
  }
  return dst;
}

function morphErode(src, w, h, r) {
  const dst = new Uint8Array(w * h);
  for (let y = r; y < h - r; y++) {
    for (let x = r; x < w - r; x++) {
      let all = 1;
      for (let dy = -r; dy <= r && all; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (dx * dx + dy * dy <= r * r && !src[(y + dy) * w + (x + dx)]) {
            all = 0;
            break;
          }
        }
      }
      dst[y * w + x] = all;
    }
  }
  return dst;
}

function morphClose(src, w, h, r) {
  return morphErode(morphDilate(src, w, h, r), w, h, r);
}

function fillHoles(src, w, h) {
  const bg = new Uint8Array(w * h);
  const q = [];
  for (let x = 0; x < w; x++) {
    if (!src[x]) { bg[x] = 1; q.push(x); }
    const bot = (h - 1) * w + x;
    if (!src[bot]) { bg[bot] = 1; q.push(bot); }
  }
  for (let y = 1; y < h - 1; y++) {
    const l = y * w;
    const r = y * w + w - 1;
    if (!src[l]) { bg[l] = 1; q.push(l); }
    if (!src[r]) { bg[r] = 1; q.push(r); }
  }
  let head = 0;
  while (head < q.length) {
    const cur = q[head++];
    const x = cur % w;
    const y = (cur - x) / w;
    if (x > 0 && !src[cur - 1] && !bg[cur - 1]) { bg[cur - 1] = 1; q.push(cur - 1); }
    if (x < w - 1 && !src[cur + 1] && !bg[cur + 1]) { bg[cur + 1] = 1; q.push(cur + 1); }
    if (y > 0 && !src[cur - w] && !bg[cur - w]) { bg[cur - w] = 1; q.push(cur - w); }
    if (y < h - 1 && !src[cur + w] && !bg[cur + w]) { bg[cur + w] = 1; q.push(cur + w); }
  }
  const out = new Uint8Array(w * h);
  for (let i = 0; i < out.length; i++) {
    out[i] = bg[i] ? 0 : 1;
  }
  return out;
}

function traceContour(mask, w, h) {
  // Find topmost-leftmost foreground pixel
  let sx = -1, sy = -1;
  for (let y = 1; y < h - 1 && sy === -1; y++) {
    for (let x = 1; x < w - 1; x++) {
      if (mask[y * w + x]) {
        sx = x;
        sy = y;
        break;
      }
    }
  }
  if (sx === -1) return [];

  // 8-neighborhood clockwise starting from West
  const dx = [-1, -1, 0, 1, 1, 1, 0, -1];
  const dy = [0, -1, -1, -1, 0, 1, 1, 1];
  const pts = [];
  let cx = sx, cy = sy;
  // West of topmost-leftmost pixel is guaranteed background
  let cDir = 0;
  const maxSteps = w * h;

  for (let step = 0; step < maxSteps; step++) {
    pts.push([cx, cy]);
    let found = false;
    for (let i = 1; i <= 8; i++) {
      const nd = (cDir + i) % 8;
      const nx = cx + dx[nd];
      const ny = cy + dy[nd];
      if (nx >= 0 && nx < w && ny >= 0 && ny < h && mask[ny * w + nx]) {
        // The immediately preceding direction was background; backtrack from it at the new pixel
        const bgDir = (nd + 7) % 8;
        const bx = cx + dx[bgDir];
        const by = cy + dy[bgDir];
        cx = nx;
        cy = ny;
        const bdx = bx - cx;
        const bdy = by - cy;
        cDir = 0;
        for (let k = 0; k < 8; k++) {
          if (dx[k] === bdx && dy[k] === bdy) { cDir = k; break; }
        }
        found = true;
        break;
      }
    }
    if (!found || (cx === sx && cy === sy)) break;
  }
  return pts;
}

function polygonPerimeter(pts) {
  let p = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    p += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return p;
}

function perpDist(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  return Math.abs(dy * p[0] - dx * p[1] + b[0] * a[1] - b[1] * a[0]) / len;
}

function simplifyRDP(pts, eps) {
  if (pts.length <= 4) return pts.slice();
  const rdp = (arr) => {
    let maxD = 0, idx = 0;
    const a = arr[0], b = arr[arr.length - 1];
    for (let i = 1; i < arr.length - 1; i++) {
      const d = perpDist(arr[i], a, b);
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > eps) {
      const left = rdp(arr.slice(0, idx + 1));
      const right = rdp(arr.slice(idx));
      return left.slice(0, -1).concat(right);
    }
    return [a, b];
  };
  const mid = pts.length >> 1;
  const part1 = rdp(pts.slice(0, mid + 1));
  const part2 = rdp(pts.slice(mid).concat([pts[0]]));
  return part1.slice(0, -1).concat(part2.slice(0, -1));
}

function chaikinSmooth(pts, iterations) {
  let cur = pts;
  for (let it = 0; it < iterations; it++) {
    const next = [];
    const n = cur.length;
    for (let i = 0; i < n; i++) {
      const p0 = cur[i];
      const p1 = cur[(i + 1) % n];
      next.push([0.75 * p0[0] + 0.25 * p1[0], 0.75 * p0[1] + 0.25 * p1[1]]);
      next.push([0.25 * p0[0] + 0.75 * p1[0], 0.25 * p0[1] + 0.75 * p1[1]]);
    }
    cur = next;
  }
  return cur;
}

function convexHull(pts) {
  const s = pts.slice().sort((a, b) => (a[0] === b[0] ? a[1] - b[1] : a[0] - b[0]));
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const p of s) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper = [];
  for (let i = s.length - 1; i >= 0; i--) {
    const p = s[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

function reduceToTriangle(hull) {
  const poly = hull.slice();
  if (poly.length <= 3) return poly;
  while (poly.length > 3) {
    let minArea = Infinity, minIdx = 0;
    const n = poly.length;
    for (let i = 0; i < n; i++) {
      const a = poly[(i - 1 + n) % n];
      const b = poly[i];
      const c = poly[(i + 1) % n];
      const area = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) * 0.5;
      if (area < minArea) { minArea = area; minIdx = i; }
    }
    poly.splice(minIdx, 1);
  }
  return poly;
}

function pointInPoly(px, py, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1];
    const xj = poly[j][0], yj = poly[j][1];
    const hit = ((yi > py) !== (yj > py)) && (px < (xj - xi) * (py - yi) / ((yj - yi) || 1e-9) + xi);
    if (hit) inside = !inside;
  }
  return inside;
}

/**
 * Shared 1:1 renderer for both live preview and exported JPG.
 * Guarantees what the user sees on screen matches the saved photo exactly.
 */
function renderHighlightedScene(ctx, img, width, height, holds, settings, uiOpts) {
  const bgBrightness = typeof settings.bgBrightness === 'number' ? settings.bgBrightness : 0.8;
  const strokeColor = settings.strokeColor || '#7ef775';
  const strokeWidth = typeof settings.strokeWidth === 'number' ? settings.strokeWidth : 6;
  const glowIntensity = typeof settings.glowIntensity === 'number' ? settings.glowIntensity : 0.5;
  const opts = uiOpts || {};

  // Scale stroke relative to canvas width (reference 1000px) so preview & export look 1:1
  const unit = width / 1000;
  const sw = Math.max(1, strokeWidth * unit * 0.85);
  const gi = Math.max(0, glowIntensity);

  ctx.clearRect(0, 0, width, height);

  // 1. Original image + dimmed overlay
  ctx.drawImage(img, 0, 0, width, height);
  const darkAlpha = Math.max(0, Math.min(1, 1 - bgBrightness));
  if (darkAlpha > 0) {
    ctx.fillStyle = `rgba(0,0,0,${darkAlpha})`;
    ctx.fillRect(0, 0, width, height);
  }

  if (holds && holds.length > 0) {
    const drawPath = (pts) => {
      if (!pts || pts.length < 3) return false;
      ctx.beginPath();
      ctx.moveTo(pts[0][0] * width, pts[0][1] * height);
      for (let i = 1; i < pts.length; i++) {
        ctx.lineTo(pts[i][0] * width, pts[i][1] * height);
      }
      ctx.closePath();
      return true;
    };

    // 2. Luminous outer glow + colored outline + bright core line
    for (const h of holds) {
      if (!h.contour || h.contour.length < 3) continue;
      ctx.save();
      drawPath(h.contour);
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';

      if (gi > 0.01) {
        const glowScale = Math.min(sw, 10 * unit) + Math.max(0, sw - 10 * unit) * 0.45;
        ctx.shadowColor = strokeColor;
        ctx.shadowBlur = glowScale * 5.2 * gi;
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = sw * 1.4;
        ctx.globalAlpha = Math.min(1, 0.55 + 0.45 * gi);
        ctx.stroke();

        ctx.shadowBlur = glowScale * 1.8 * gi;
        ctx.lineWidth = sw * 1.05;
        ctx.stroke();
      }

      ctx.shadowBlur = 0;
      ctx.strokeStyle = '#f4fff2';
      ctx.globalAlpha = 0.92;
      ctx.lineWidth = sw * 0.62;
      ctx.stroke();
      ctx.restore();
    }

    // 3. Crisp un-dimmed original hold pixels clipped inside hold contours
    ctx.save();
    ctx.beginPath();
    for (const h of holds) {
      if (!h.contour || h.contour.length < 3) continue;
      ctx.moveTo(h.contour[0][0] * width, h.contour[0][1] * height);
      for (let i = 1; i < h.contour.length; i++) {
        ctx.lineTo(h.contour[i][0] * width, h.contour[i][1] * height);
      }
      ctx.closePath();
    }
    ctx.clip();
    ctx.drawImage(img, 0, 0, width, height);
    ctx.restore();
  }

  // 4. Optional UI overlays (only drawn on preview, never on export)
  if (opts.selectedHold && opts.mode === 'refine') {
    const r = Math.max(5, 8 * unit);
    for (const [nx, ny] of opts.selectedHold.posPoints || []) {
      ctx.beginPath();
      ctx.arc(nx * width, ny * height, r, 0, Math.PI * 2);
      ctx.fillStyle = '#48f26a';
      ctx.fill();
      ctx.lineWidth = Math.max(1.5, 2 * unit);
      ctx.strokeStyle = '#0f2414';
      ctx.stroke();
    }
    for (const [nx, ny] of opts.selectedHold.negPoints || []) {
      ctx.beginPath();
      ctx.arc(nx * width, ny * height, r, 0, Math.PI * 2);
      ctx.fillStyle = '#ff5b5b';
      ctx.fill();
      ctx.lineWidth = Math.max(1.5, 2 * unit);
      ctx.strokeStyle = '#2d0c0c';
      ctx.stroke();
    }
  } else if (opts.selectedHold && opts.mode === 'vertex') {
    const vr = Math.max(5, 7.5 * unit);
    for (const [nx, ny] of opts.selectedHold.contour || []) {
      ctx.beginPath();
      ctx.arc(nx * width, ny * height, vr, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.lineWidth = Math.max(1.5, 2 * unit);
      ctx.strokeStyle = '#0D9488';
      ctx.stroke();
    }
  }
}

module.exports = {
  segmentHoldFromPixels,
  renderHighlightedScene,
  pointInPoly
};
