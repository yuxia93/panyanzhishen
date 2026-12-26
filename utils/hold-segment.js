/**
 * Pure-client climbing hold segmentation & outline rendering utility for WeChat Mini Program.
 *
 * Works 100% on-device with Canvas 2D (zero server, zero cost, offline capable).
 * Uses Lab color modeling, adaptive wall-plane suppression, Sobel edge barriers,
 * multi-component bridging, pixel-crack contour tracing, and normalized [0..1]
 * coordinates so live preview (at any DPR / zoom) and exported JPG match 1:1.
 */

const SRGB_TO_LINEAR = (() => {
  const lut = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const c = i / 255;
    lut[i] = c > 0.04045 ? Math.pow((c + 0.055) / 1.055, 2.4) : c / 12.92;
  }
  return lut;
})();

function rgbToLab(r, g, b) {
  const R = SRGB_TO_LINEAR[r];
  const G = SRGB_TO_LINEAR[g];
  const B = SRGB_TO_LINEAR[b];

  const X = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047;
  const Y = R * 0.2126 + G * 0.7152 + B * 0.0722;
  const Z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883;

  const fx = X > 0.008856 ? Math.cbrt(X) : 7.787 * X + 0.1379310345;
  const fy = Y > 0.008856 ? Math.cbrt(Y) : 7.787 * Y + 0.1379310345;
  const fz = Z > 0.008856 ? Math.cbrt(Z) : 7.787 * Z + 0.1379310345;

  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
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
 * Find dominant color mode from a list of [L, A, B, y] samples.
 * Works equally well on neutral gray walls, colored blue/green panels, and wood walls.
 */
function findDominantWallCluster(samples, clusterRadius) {
  if (!samples || samples.length < 6) return null;
  const rad = clusterRadius || 13;
  let bestIdx = -1;
  let bestCount = 0;

  // Subsample candidates if very large to keep O(K^2) tiny (<150 samples -> <0.2ms)
  const step = samples.length > 120 ? Math.ceil(samples.length / 100) : 1;
  for (let i = 0; i < samples.length; i += step) {
    const si = samples[i];
    let cnt = 0;
    for (let j = 0; j < samples.length; j++) {
      const sj = samples[j];
      if (labDist(si, sj, 0.8, 1.15, 1.15) <= rad) cnt++;
    }
    if (cnt > bestCount) {
      bestCount = cnt;
      bestIdx = i;
    }
  }

  if (bestIdx < 0 || bestCount < Math.max(5, Math.floor(samples.length * 0.24))) {
    return null;
  }

  const center = samples[bestIdx];
  const inliers = [];
  const ls = [], as = [], bs = [];
  const crs = [], cgs = [], cbs = [];
  for (let j = 0; j < samples.length; j++) {
    const sj = samples[j];
    if (labDist(center, sj, 0.8, 1.15, 1.15) <= rad * 1.15) {
      inliers.push(sj);
      ls.push(sj[0]);
      as.push(sj[1]);
      bs.push(sj[2]);
      if (sj.length >= 7) {
        crs.push(sj[4]);
        cgs.push(sj[5]);
        cbs.push(sj[6]);
      }
    }
  }

  const medLab = [median(ls), median(as), median(bs)];
  const medChrom = crs.length > 0 ? [median(crs), median(cgs), median(cbs)] : [0.333, 0.333, 0.333];

  // Fit vertical luminance slope L(y) = L0 + slopeY * (y - meanY) for ceiling lighting gradients
  let sumY = 0;
  let sumL = 0;
  for (let i = 0; i < inliers.length; i++) {
    sumY += inliers[i][3];
    sumL += inliers[i][0];
  }
  const meanY = sumY / inliers.length;
  const meanL = sumL / inliers.length;
  let num = 0;
  let den = 0;
  for (let i = 0; i < inliers.length; i++) {
    const dy = inliers[i][3] - meanY;
    num += dy * (inliers[i][0] - meanL);
    den += dy * dy;
  }
  // Clamp slope to realistic lighting falloff range
  const slopeY = den > 100 ? Math.max(-0.15, Math.min(0.15, num / den)) : 0;

  const resids = [];
  const chromaResids = [];
  const rgbChromResids = [];
  for (let i = 0; i < inliers.length; i++) {
    const predLab = [medLab[0] + slopeY * (inliers[i][3] - meanY), medLab[1], medLab[2]];
    resids.push(labDist(inliers[i], predLab, 0.72, 1.32, 1.32));
    chromaResids.push(Math.hypot(inliers[i][1] - medLab[1], inliers[i][2] - medLab[2]));
    if (inliers[i].length >= 7) {
      rgbChromResids.push(Math.hypot(
        inliers[i][4] - medChrom[0],
        inliers[i][5] - medChrom[1],
        inliers[i][6] - medChrom[2]
      ));
    }
  }
  const mad = median(resids);
  const chromaMad = median(chromaResids);
  const rgbChromMad = rgbChromResids.length > 0 ? median(rgbChromResids) : 0.012;

  return {
    lab: medLab,
    chrom: medChrom,
    rgbChromMad,
    meanY,
    slopeY,
    mad,
    chromaMad,
    ratio: inliers.length / samples.length,
    labAtY(y) {
      return [medLab[0] + slopeY * (y - meanY), medLab[1], medLab[2]];
    }
  };
}

const GLOBAL_WALL_CACHE = typeof WeakMap === 'function' ? new WeakMap() : null;

function sampleRgbLabChrom(data, idx, y) {
  const r = data[idx];
  const g = data[idx + 1];
  const b = data[idx + 2];
  const s = (r + g + b) || 1;
  const lab = rgbToLab(r, g, b);
  return [lab[0], lab[1], lab[2], y, r / s, g / s, b / s];
}

function estimateGlobalWall(data, width, height) {
  if (GLOBAL_WALL_CACHE && data && typeof data === 'object') {
    const cached = GLOBAL_WALL_CACHE.get(data);
    if (cached && cached.w === width && cached.h === height) {
      return cached.wall;
    }
  }
  const samples = [];
  const mx = Math.max(1, Math.min(12, Math.floor(width * 0.03)));
  const my = Math.max(1, Math.min(12, Math.floor(height * 0.03)));
  const stepX = Math.max(2, Math.floor(width / 28));
  const stepY = Math.max(2, Math.floor(height / 28));

  for (let x = mx; x < width - mx; x += stepX) {
    for (const y of [my, height - 1 - my]) {
      samples.push(sampleRgbLabChrom(data, (y * width + x) * 4, y));
    }
  }
  for (let y = my; y < height - my; y += stepY) {
    for (const x of [mx, width - 1 - mx]) {
      samples.push(sampleRgbLabChrom(data, (y * width + x) * 4, y));
    }
  }
  const wall = findDominantWallCluster(samples, 13);
  if (GLOBAL_WALL_CACHE && data && typeof data === 'object') {
    GLOBAL_WALL_CACHE.set(data, { w: width, h: height, wall });
  }
  return wall;
}

/**
 * Run Lab + Sobel + Wall-plane region growing inside a given crop box [x0..x1, y0..y1].
 */
function growInCrop(data, width, height, pPx, nPx, box, tolerance, globalWall) {
  const { x0, y0, x1, y1 } = box;
  const cw = x1 - x0 + 1;
  const ch = y1 - y0 + 1;
  const n = cw * ch;

  const L = new Float32Array(n);
  const A = new Float32Array(n);
  const B = new Float32Array(n);
  const labReady = new Uint8Array(n);
  const gray = new Float32Array(n);
  const grayReady = new Uint8Array(n);

  const ensureLab = (lx, ly) => {
    const i = ly * cw + lx;
    if (!labReady[i]) {
      const pIdx = ((y0 + ly) * width + (x0 + lx)) * 4;
      const r = data[pIdx];
      const g = data[pIdx + 1];
      const b = data[pIdx + 2];
      if (!grayReady[i]) {
        gray[i] = 0.299 * r + 0.587 * g + 0.114 * b;
        grayReady[i] = 1;
      }
      const R = SRGB_TO_LINEAR[r];
      const G = SRGB_TO_LINEAR[g];
      const Bv = SRGB_TO_LINEAR[b];
      const X = (R * 0.4124 + G * 0.3576 + Bv * 0.1805) / 0.95047;
      const Y = R * 0.2126 + G * 0.7152 + Bv * 0.0722;
      const Z = (R * 0.0193 + G * 0.1192 + Bv * 0.9505) / 1.08883;
      const fx = X > 0.008856 ? Math.cbrt(X) : 7.787 * X + 0.1379310345;
      const fy = Y > 0.008856 ? Math.cbrt(Y) : 7.787 * Y + 0.1379310345;
      const fz = Z > 0.008856 ? Math.cbrt(Z) : 7.787 * Z + 0.1379310345;
      L[i] = 116 * fy - 16;
      A[i] = 500 * (fx - fy);
      B[i] = 200 * (fy - fz);
      labReady[i] = 1;
    }
    return i;
  };

  // Multi-channel edge magnitude + contact-occlusion dark crease (valley) lookup
  const edge = new Float32Array(n);
  const edgeReady = new Uint8Array(n);
  const valley = new Float32Array(n);
  const valleyReady = new Uint8Array(n);

  const gAt = (x, y) => {
    const cx = x < 0 ? 0 : (x >= cw ? cw - 1 : x);
    const cy = y < 0 ? 0 : (y >= ch ? ch - 1 : y);
    const gi = cy * cw + cx;
    if (!grayReady[gi]) {
      const pIdx = ((y0 + cy) * width + (x0 + cx)) * 4;
      gray[gi] = 0.299 * data[pIdx] + 0.587 * data[pIdx + 1] + 0.114 * data[pIdx + 2];
      grayReady[gi] = 1;
    }
    return gray[gi];
  };

  const bChAt = (x, y) => {
    const cx = x < 0 ? 0 : (x >= cw ? cw - 1 : x);
    const cy = y < 0 ? 0 : (y >= ch ? ch - 1 : y);
    return data[((y0 + cy) * width + (x0 + cx)) * 4 + 2];
  };

  const rChAt = (x, y) => {
    const cx = x < 0 ? 0 : (x >= cw ? cw - 1 : x);
    const cy = y < 0 ? 0 : (y >= ch ? ch - 1 : y);
    return data[((y0 + cy) * width + (x0 + cx)) * 4];
  };

  const getEdge = (x, y) => {
    const i = y * cw + x;
    if (!edgeReady[i]) {
      const g00 = gAt(x - 1, y - 1);
      const g10 = gAt(x, y - 1);
      const g20 = gAt(x + 1, y - 1);
      const g01 = gAt(x - 1, y);
      const g21 = gAt(x + 1, y);
      const g02 = gAt(x - 1, y + 1);
      const g12 = gAt(x, y + 1);
      const g22 = gAt(x + 1, y + 1);
      const gx = -g00 + g20 - 2 * g01 + 2 * g21 - g02 + g22;
      const gy = -g00 - 2 * g10 - g20 + g02 + 2 * g12 + g22;
      const gMag = Math.sqrt(gx * gx + gy * gy);

      // Add chromatic channel gradient so iso-luminant hold-to-shadow edges are detected!
      const rx = 2 * (rChAt(x + 1, y) - rChAt(x - 1, y));
      const ry = 2 * (rChAt(x, y + 1) - rChAt(x, y - 1));
      const bx = 2 * (bChAt(x + 1, y) - bChAt(x - 1, y));
      const by = 2 * (bChAt(x, y + 1) - bChAt(x, y - 1));
      const cMag = Math.max(Math.hypot(rx, ry), Math.hypot(bx, by)) * 1.45;

      edge[i] = Math.max(gMag, cMag);
      edgeReady[i] = 1;
    }
    return edge[i];
  };

  // Contact-occlusion dark valley detector (1-3px dark seam where bolted hold rim meets flat wall)
  const getValley = (x, y) => {
    const i = y * cw + x;
    if (!valleyReady[i]) {
      const gc = gAt(x, y);
      const vH = Math.min(gAt(x - 2, y), gAt(x + 2, y)) - gc;
      const vV = Math.min(gAt(x, y - 2), gAt(x, y + 2)) - gc;
      const vD1 = Math.min(gAt(x - 2, y - 2), gAt(x + 2, y + 2)) - gc;
      const vD2 = Math.min(gAt(x - 2, y + 2), gAt(x + 2, y - 2)) - gc;
      valley[i] = Math.max(0, vH, vV, vD1, vD2);
      valleyReady[i] = 1;
    }
    return valley[i];
  };

  // Estimate local wall model from all 4 borders of crop (including normalized RGB chromaticity)
  const borderSamples = [];
  const bStepX = Math.max(2, Math.floor(cw / 40));
  const bStepY = Math.max(2, Math.floor(ch / 40));
  for (let x = 0; x < cw; x += bStepX) {
    for (const by of [0, ch - 1]) {
      const idx = ensureLab(x, by);
      const pIdx = ((y0 + by) * width + (x0 + x)) * 4;
      const s = (data[pIdx] + data[pIdx + 1] + data[pIdx + 2]) || 1;
      borderSamples.push([L[idx], A[idx], B[idx], y0 + by, data[pIdx] / s, data[pIdx + 1] / s, data[pIdx + 2] / s]);
    }
  }
  for (let y = 1; y < ch - 1; y += bStepY) {
    for (const bx of [0, cw - 1]) {
      const idx = ensureLab(bx, y);
      const pIdx = ((y0 + y) * width + (x0 + bx)) * 4;
      const s = (data[pIdx] + data[pIdx + 1] + data[pIdx + 2]) || 1;
      borderSamples.push([L[idx], A[idx], B[idx], y0 + y, data[pIdx] / s, data[pIdx + 1] / s, data[pIdx + 2] / s]);
    }
  }

  let wallModel = findDominantWallCluster(borderSamples, 12);
  // If crop is completely inside a huge climbing volume, borderSamples match the volume, not the wall!
  // Fall back to globalWall when local border disagrees strongly with globalWall and matches clicked pixel.
  if (globalWall) {
    const p0x = Math.max(0, Math.min(cw - 1, pPx[0][0] - x0));
    const p0y = Math.max(0, Math.min(ch - 1, pPx[0][1] - y0));
    const p0Idx = ensureLab(p0x, p0y);
    const p0Lab = [L[p0Idx], A[p0Idx], B[p0Idx]];
    const dTapGlobal = labDist(p0Lab, globalWall.labAtY(pPx[0][1]), 0.72, 1.32, 1.32);
    if (!wallModel) {
      wallModel = globalWall;
    } else {
      const dLocalGlobal = labDist(wallModel.lab, globalWall.lab, 0.72, 1.32, 1.32);
      const dTapLocal = labDist(p0Lab, wallModel.labAtY(pPx[0][1]), 0.72, 1.32, 1.32);
      if (dLocalGlobal > 16 && dTapGlobal > 16 && dTapLocal < tolerance) {
        wallModel = globalWall;
      }
    }
  }

  // Adaptive center-seeking seed sampling (protects small footholds & slightly off-center taps)
  const seeds = [];
  const seedCoords = [];
  const seedWallDists = [];

  for (const [px, py] of pPx) {
    const lx = Math.max(0, Math.min(cw - 1, px - x0));
    const ly = Math.max(0, Math.min(ch - 1, py - y0));
    let cxS = lx;
    let cyS = ly;
    const initIdx = ensureLab(lx, ly);
    const initLab = [L[initIdx], A[initIdx], B[initIdx]];

    if (wallModel) {
      const wHere = wallModel.labAtY(y0 + ly);
      let bestDWall = labDist(initLab, wHere, 0.72, 1.32, 1.32);
      const minDistinct = Math.max(3.6, wallModel.mad * 2.2);
      // If tap landed on a soft/blurred edge rim of a small hold, step 1-3px inward away from wall color
      if (bestDWall > minDistinct && getEdge(lx, ly) > 16) {
        for (let step = 0; step < 3; step++) {
          let nextX = cxS;
          let nextY = cyS;
          const curIdx = ensureLab(cxS, cyS);
          const curLab = [L[curIdx], A[curIdx], B[curIdx]];
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dy === 0) continue;
              const nx = cxS + dx;
              const ny = cyS + dy;
              if (nx < 0 || nx >= cw || ny < 0 || ny >= ch) continue;
              const nIdx = ensureLab(nx, ny);
              const nLab = [L[nIdx], A[nIdx], B[nIdx]];
              if (labDist(nLab, curLab, 0.75, 1.15, 1.15) > tolerance * 0.9) continue;
              const dw = labDist(nLab, wallModel.labAtY(y0 + ny), 0.72, 1.32, 1.32);
              if (dw > bestDWall + 1.2) {
                bestDWall = dw;
                nextX = nx;
                nextY = ny;
              }
            }
          }
          if (nextX === cxS && nextY === cyS) break;
          cxS = nextX;
          cyS = nextY;
        }
      }
    }

    const coreIdx = ensureLab(cxS, cyS);
    const coreLab = [L[coreIdx], A[coreIdx], B[coreIdx]];
    const coreWallD = wallModel
      ? labDist(coreLab, wallModel.labAtY(y0 + cyS), 0.72, 1.32, 1.32)
      : 999;

    // Sample compact 5-pixel cross around core, filtering out dissimilar background pixels
    const ls = [coreLab[0]];
    const as = [coreLab[1]];
    const bs = [coreLab[2]];
    const crossOffsets = [[-1, 0], [1, 0], [0, -1], [0, 1]];
    for (const [dx, dy] of crossOffsets) {
      const xx = cxS + dx;
      const yy = cyS + dy;
      if (xx < 0 || xx >= cw || yy < 0 || yy >= ch) continue;
      const idx = ensureLab(xx, yy);
      const nLab = [L[idx], A[idx], B[idx]];
      if (labDist(nLab, coreLab, 0.75, 1.2, 1.2) <= 13) {
        if (!wallModel || labDist(nLab, wallModel.labAtY(y0 + yy), 0.72, 1.32, 1.32) >= coreWallD * 0.6) {
          ls.push(nLab[0]);
          as.push(nLab[1]);
          bs.push(nLab[2]);
        }
      }
    }

    const sLab = [median(ls), median(as), median(bs)];
    const sWallD = wallModel
      ? labDist(sLab, wallModel.labAtY(y0 + cyS), 0.72, 1.32, 1.32)
      : 999;

    seeds.push(sLab);
    seedCoords.push([lx, ly, cxS, cyS]);
    seedWallDists.push(sWallD);
  }

  // Reject clear empty-wall tap early if every seed is indistinguishable from wall & sits on flat texture
  if (wallModel) {
    const emptyWallThresh = Math.max(3.6, wallModel.mad * 2.4);
    let allOnFlatWall = true;
    for (let s = 0; s < seeds.length; s++) {
      const [lx, ly, cxS, cyS] = seedCoords[s];
      let maxLocalEdge = getEdge(lx, ly);
      for (let dy = -3; dy <= 3; dy++) {
        for (let dx = -3; dx <= 3; dx++) {
          const xx = Math.max(0, Math.min(cw - 1, cxS + dx));
          const yy = Math.max(0, Math.min(ch - 1, cyS + dy));
          const eVal = getEdge(xx, yy);
          if (eVal > maxLocalEdge) maxLocalEdge = eVal;
        }
      }
      if (seedWallDists[s] > emptyWallThresh || maxLocalEdge > 48) {
        allOnFlatWall = false;
        break;
      }
    }
    if (allOnFlatWall) {
      return { mask: new Uint8Array(n), cw, ch, maskCount: 0, touchLeft: false, touchRight: false, touchTop: false, touchBottom: false, rejectedWall: true };
    }
  }

  // Precompute each seed's Lab chroma vector & illumination-invariant RGB chromaticity relative to wall
  const wChrom = (wallModel && wallModel.chrom) ? wallModel.chrom : [0.333, 0.333, 0.333];
  const wRgbChromMad = (wallModel && typeof wallModel.rgbChromMad === 'number') ? wallModel.rgbChromMad : 0.012;
  const seedChromaVecs = seeds.map((sLab, idx) => {
    const [, , cxS, cyS] = seedCoords[idx];
    const pIdx = ((y0 + cyS) * width + (x0 + cxS)) * 4;
    const r = data[pIdx], g = data[pIdx + 1], b = data[pIdx + 2];
    const sum = (r + g + b) || 1;
    const cr = r / sum, cg = g / sum, cb = b / sum;
    const chromWallDist = wallModel ? Math.hypot(cr - wChrom[0], cg - wChrom[1], cb - wChrom[2]) : 0;
    const absAbMag = Math.hypot(sLab[1], sLab[2]);
    if (!wallModel) {
      return { va: 0, vb: 0, mag: 0, cr, cg, cb, chromWallDist: 0, absAbMag };
    }
    const wHere = wallModel.labAtY(y0 + cyS);
    const va = sLab[1] - wHere[1];
    const vb = sLab[2] - wHere[2];
    return { va, vb, mag: Math.hypot(va, vb), cr, cg, cb, chromWallDist, absAbMag };
  });

  // Negative exclusion zone (scaled gently with image resolution)
  const negMask = new Uint8Array(n);
  const negR = Math.max(9, Math.round(Math.max(width, height) * 0.013));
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

  // Allow growing all the way to 0 / cw-1 / ch-1 when crop edge is the actual photo edge
  const minGrowX = x0 === 0 ? 0 : 1;
  const maxGrowX = x1 === width - 1 ? cw - 1 : cw - 2;
  const minGrowY = y0 === 0 ? 0 : 1;
  const maxGrowY = y1 === height - 1 ? ch - 1 : ch - 2;

  const mask = new Uint8Array(n);
  const visited = new Uint8Array(n);
  const queue = [];
  let fgMinX = cw - 1;
  let fgMaxX = 0;
  let fgMinY = ch - 1;
  let fgMaxY = 0;

  const enqueueFg = (sx, sy) => {
    const idx = sy * cw + sx;
    if (!mask[idx] && !negMask[idx]) {
      ensureLab(sx, sy);
      visited[idx] = 1;
      mask[idx] = 1;
      queue.push(idx);
      if (sx < fgMinX) fgMinX = sx;
      if (sx > fgMaxX) fgMaxX = sx;
      if (sy < fgMinY) fgMinY = sy;
      if (sy > fgMaxY) fgMaxY = sy;
      return 1;
    }
    return 0;
  };

  for (const [lx, ly, cxS, cyS] of seedCoords) {
    enqueueFg(cxS, cyS);
    enqueueFg(lx, ly);
  }

  const dx4 = [-1, 1, 0, 0];
  const dy4 = [0, 0, -1, 1];
  let qHead = 0;
  let maskCount = queue.length;
  let touchLeft = false;
  let touchRight = false;
  let touchTop = false;
  let touchBottom = false;

  const wallMad = wallModel ? wallModel.mad : 0;
  const wallChromaMad = wallModel && typeof wallModel.chromaMad === 'number' ? wallModel.chromaMad : 1.2;
  const minChalkChroma = Math.max(4.0, wallChromaMad * 2.35);
  const tightWallR = Math.max(1.85, Math.min(6.2, 1.85 + wallMad * 2.0));
  const stdWallR = Math.max(11.5, wallMad * 3.4);
  const wMedL = wallModel ? wallModel.lab[0] : 0;
  const wMedA = wallModel ? wallModel.lab[1] : 0;
  const wMedB = wallModel ? wallModel.lab[2] : 0;
  const wMeanY = wallModel ? wallModel.meanY : 0;
  const wSlopeY = wallModel ? wallModel.slopeY : 0;

  // Scale internal barrier sensitivity smoothly with user's tolerance slider (default 24, max 48)
  const tolFactor = Math.max(0.75, tolerance / 24);
  const maxBridgePx = Math.min(10, Math.max(5, Math.round(Math.max(width, height) / 135)));
  const maxPerpChroma = Math.max(6.2, tolerance * 0.30);
  const wLChalkPos = Math.max(0.18, 0.27 - (tolFactor - 1) * 0.06);

  // Zero-allocation reusable evaluation result struct
  const evOut = { pL: 0, pA: 0, pB: 0, wL: 0, dSeed: 0, dSeedRaw: 0, bestS: 0, isChalkOrLit: false };

  const evalPixelInto = (pxL, pyL, out) => {
    const idx = ensureLab(pxL, pyL);
    const pL = L[idx];
    const pA = A[idx];
    const pB = B[idx];
    const wL = wallModel ? (wMedL + wSlopeY * (y0 + pyL - wMeanY)) : 0;

    let dSeed = 1e9;
    let dSeedRaw = 1e9;
    let bestS = 0;
    let isChalkOrLit = false;

    for (let s = 0; s < seeds.length; s++) {
      const sLab = seeds[s];
      const dl0 = (pL - sLab[0]) * 0.72;
      const da0 = (pA - sLab[1]) * 1.32;
      const db0 = (pB - sLab[2]) * 1.32;
      const rawDs = Math.sqrt(dl0 * dl0 + da0 * da0 + db0 * db0);
      if (rawDs < dSeedRaw) dSeedRaw = rawDs;

      let effDs = rawDs;
      let sChalk = false;

      const sc = seedChromaVecs[s];
      if (wallModel && pL > sLab[0] - 5) {
        if (sc.mag >= 8.2) {
          // Case A: Hold has distinct Lab chroma from wall -> hue-projection chalk & top-light compensation
          const vaP = pA - wMedA;
          const vbP = pB - wMedB;
          const pMag = Math.hypot(vaP, vbP);
          if (pMag >= minChalkChroma) {
            const dot = vaP * sc.va + vbP * sc.vb;
            const cosHue = dot / (pMag * sc.mag);
            if (cosHue >= 0.58) {
              const projRatio = dot / (sc.mag * sc.mag);
              const sinHue = Math.sqrt(Math.max(0, 1 - cosHue * cosHue));
              const perpChroma = pMag * sinHue;
              if (projRatio >= 0.26 && projRatio <= 1.55 && perpChroma <= maxPerpChroma) {
                const dL = pL - sLab[0];
                const wLAsym = dL >= 0 ? wLChalkPos : 0.68;
                const radialDiff = Math.abs(pMag * cosHue - sc.mag);
                const wRadial = projRatio <= 1.05 ? 0.56 : 1.15;
                const chalkDs = Math.hypot(dL * wLAsym, radialDiff * wRadial, perpChroma * 1.38);
                if (chalkDs < effDs) {
                  effDs = chalkDs;
                  sChalk = true;
                }
              }
            }
          }
        } else if (sc.absAbMag >= 11 && pL > sLab[0] + 3) {
          // Case B: Warm/same-hue hold on warm wood/colored wall (e.g. yellow hold on tan wood wall):
          // Allow smooth upward-lit continuation across intermediate ridge (distinctly more saturated than wall)
          // and sunlit top face (distinctly brighter than wall) inside the hold's hue cone, stopping at outer rim edges!
          const pAbMag = Math.hypot(pA, pB);
          const wAbMag = Math.hypot(wMedA, wMedB);
          const isDistinctFromWall =
            pL > wL + Math.max(8.5, wallMad * 2.6) ||
            pAbMag > wAbMag + Math.max(7.8, wallChromaMad * 2.8);
          if (isDistinctFromWall && pAbMag >= 7.5) {
            const cosAbsHue = (pA * sLab[1] + pB * sLab[2]) / (pAbMag * sc.absAbMag);
            if (cosAbsHue >= 0.76 && getEdge(pxL, pyL) < 56 * Math.min(1.35, tolFactor) && getValley(pxL, pyL) < 5.8) {
              const dL = pL - sLab[0];
              const da = (pA - sLab[1]) * 0.85;
              const db = (pB - sLab[2]) * 0.65;
              const sameHueLitDs = Math.hypot(dL * 0.24, da, db);
              if (sameHueLitDs < effDs) {
                effDs = sameHueLitDs;
                sChalk = true;
              }
            }
          }
        }
      }

      if (effDs < dSeed) {
        dSeed = effDs;
        bestS = s;
        isChalkOrLit = sChalk;
      }
    }

    out.pL = pL;
    out.pA = pA;
    out.pB = pB;
    out.wL = wL;
    out.dSeed = dSeed;
    out.dSeedRaw = dSeedRaw;
    out.bestS = bestS;
    out.isChalkOrLit = isChalkOrLit;
    return out;
  };

  const probeOut = { pL: 0, pA: 0, pB: 0, wL: 0, dSeed: 0, dSeedRaw: 0, bestS: 0, isChalkOrLit: false };

  while (qHead < queue.length) {
    const curr = queue[qHead++];
    const cxL = curr % cw;
    const cyL = (curr - cxL) / cw;

    if (cxL < fgMinX) fgMinX = cxL;
    if (cxL > fgMaxX) fgMaxX = cxL;
    if (cyL < fgMinY) fgMinY = cyL;
    if (cyL > fgMaxY) fgMaxY = cyL;

    if (cxL <= 1 && x0 > 0) touchLeft = true;
    if (cxL >= cw - 2 && x1 < width - 1) touchRight = true;
    if (cyL <= 1 && y0 > 0) touchTop = true;
    if (cyL >= ch - 2 && y1 < height - 1) touchBottom = true;

    const prevL = L[curr];
    const prevA = A[curr];
    const prevB = B[curr];
    let currDSeedCheck = -1;

    for (let d = 0; d < 4; d++) {
      const stepX = dx4[d];
      const stepY = dy4[d];
      const nxL = cxL + stepX;
      const nyL = cyL + stepY;
      if (nxL < minGrowX || nxL > maxGrowX || nyL < minGrowY || nyL > maxGrowY) continue;
      const next = nyL * cw + nxL;
      if (visited[next] || negMask[next]) continue;

      evalPixelInto(nxL, nyL, evOut);
      const { pL, pA, pB, wL, dSeed, dSeedRaw, bestS, isChalkOrLit } = evOut;
      const sWall = seedWallDists[bestS];

      const sdl = (pL - prevL) * (isChalkOrLit ? 0.26 : 0.75);
      const sda = (pA - prevA) * (isChalkOrLit ? 1.05 : 1.15);
      const sdb = (pB - prevB) * (isChalkOrLit ? 1.05 : 1.15);
      const dStep = Math.sqrt(sdl * sdl + sda * sda + sdb * sdb);

      let closerToWall = false;
      let effTol = tolerance;
      let effStepTol = Math.max(5.5, tolerance * 0.72);
      let effEdgeThresh = 88 * Math.max(0.9, Math.min(1.85, tolFactor));
      let onBlurRampToHalf = false;
      let nextDWall = 999;

      if (wallModel) {
        const wdl = (pL - wL) * 0.72;
        const wda = (pA - wMedA) * 1.32;
        const wdb = (pB - wMedB) * 1.32;
        nextDWall = Math.sqrt(wdl * wdl + wda * wda + wdb * wdb);

        // Illumination-invariant Cast-Shadow Rejection:
        // A cast shadow on the wall scales Wall_RGB by k in (0.24..0.95), keeping normalized (R/S, G/S, B/S)
        // identical to the lit wall! If seed has distinct chromaticity from wall (chromWallDist >= 0.068,
        // protecting black holds on gray walls), recognize cast-shadow pixels as wall immediately!
        const bestSc = seedChromaVecs[bestS];
        if (!isChalkOrLit && bestSc.chromWallDist >= 0.068 && pL < wL - 4.0 && pL >= wL * 0.23) {
          const pIdx = ((y0 + nyL) * width + (x0 + nxL)) * 4;
          const r = data[pIdx], g = data[pIdx + 1], b = data[pIdx + 2];
          const sum = r + g + b;
          if (sum >= 42) {
            const cr = r / sum, cg = g / sum, cb = b / sum;
            const dChromWall = Math.hypot(cr - wChrom[0], cg - wChrom[1], cb - wChrom[2]);
            const dChromSeed = Math.hypot(cr - bestSc.cr, cg - bestSc.cg, cb - bestSc.cb);
            const shadowChromFloor = Math.max(0.055, wRgbChromMad * 3.4);
            if (dChromWall <= shadowChromFloor && dChromWall < dChromSeed * 0.82) {
              closerToWall = true;
            } else {
              const shadowEqWallDist = dChromWall * 150;
              if (shadowEqWallDist < nextDWall && dChromWall < dChromSeed * 0.9) {
                nextDWall = shadowEqWallDist;
              }
            }
          }
        }

        if (sWall >= 17) {
          const wallRatio = Math.max(0.74, 0.92 - Math.max(0, tolFactor - 1) * 0.14);
          if (isChalkOrLit) {
            const cdl = (pL - wL) * 0.28;
            const cda = (pA - wMedA) * 1.42;
            const cdb = (pB - wMedB) * 1.42;
            const dWallChromaHeavy = Math.sqrt(cdl * cdl + cda * cda + cdb * cdb);
            if (dWallChromaHeavy < dSeed * 0.72 && dWallChromaHeavy < stdWallR * 0.75 && pL <= wL + 6) {
              closerToWall = true;
            }
            effEdgeThresh *= 2.6;
            effStepTol = Math.max(effStepTol, tolerance * 0.95);
          } else if (nextDWall < dSeedRaw * wallRatio && nextDWall < Math.max(stdWallR, sWall * 0.52)) {
            closerToWall = true;
          }

          if (!closerToWall && dSeedRaw + nextDWall <= sWall * 1.15 && nextDWall >= dSeedRaw * 0.96) {
            onBlurRampToHalf = true;
            effTol = Math.max(effTol, sWall * 0.53);
            effStepTol = Math.max(effStepTol, sWall * 0.38);
          }
        } else {
          if (nextDWall < tightWallR && nextDWall < dSeed * 0.78) {
            closerToWall = true;
          }
          effTol = Math.min(tolerance, Math.max(7.2, sWall * 1.25 * Math.min(1.35, tolFactor)));
          effStepTol = Math.max(5.5, effTol * 0.72);
          effEdgeThresh = 38 * Math.min(1.5, tolFactor);
        }
      }

      // Combine multi-channel edge + dark contact-occlusion valley barrier (when stepping into a dark contact seam)
      const vCrease = (!onBlurRampToHalf && pL < prevL - 1.8) ? getValley(nxL, nyL) : 0;
      const effectiveEdgeVal = getEdge(nxL, nyL) + (vCrease > 5.5 ? vCrease * 3.4 : 0);
      const hardEdge =
        !onBlurRampToHalf &&
        (dStep > (effEdgeThresh < 55 ? 3.2 : 7.2 * Math.min(1.45, tolFactor)) || vCrease > 7.5) &&
        effectiveEdgeVal > effEdgeThresh;

      if (!closerToWall && !hardEdge && dSeed <= effTol && dStep <= effStepTol) {
        visited[next] = 1;
        mask[next] = 1;
        maskCount++;
        queue.push(next);
      } else {
        visited[next] = 1;

        // Short-range ray probe across thin non-wall obstacles (e.g. climbing rope, bolt screw, shoe mark).
        if (wallModel && nextDWall > Math.max(tightWallR * 2.2, stdWallR * 0.82)) {
          if (currDSeedCheck < 0) {
            currDSeedCheck = evalPixelInto(cxL, cyL, probeOut).dSeed;
          }
          if (currDSeedCheck <= tolerance * 0.72) {
            const strictFarTol = Math.min(tolerance * 0.68, 19.5);
            for (let k = 2; k <= maxBridgePx; k++) {
              const pxK = cxL + stepX * k;
              const pyK = cyL + stepY * k;
              if (pxK < minGrowX || pxK > maxGrowX || pyK < minGrowY || pyK > maxGrowY) break;
              const idxK = pyK * cw + pxK;
              if (negMask[idxK]) break;

              evalPixelInto(pxK, pyK, probeOut);
              const wdlK = (probeOut.pL - probeOut.wL) * 0.72;
              const wdaK = (probeOut.pA - wMedA) * 1.32;
              const wdbK = (probeOut.pB - wMedB) * 1.32;
              const dwK = Math.sqrt(wdlK * wdlK + wdaK * wdaK + wdbK * wdbK);

              if (dwK <= Math.max(tightWallR * 1.8, stdWallR * 0.75) && probeOut.dSeed > strictFarTol) {
                break;
              }

              if (probeOut.dSeed <= strictFarTol && dwK > Math.max(tightWallR * 1.9, probeOut.dSeed * 1.05)) {
                maskCount += enqueueFg(pxK, pyK);
                for (let b = 1; b < k; b++) {
                  maskCount += enqueueFg(cxL + stepX * b, cyL + stepY * b);
                }
                break;
              }
            }
          }
        }
      }
    }
  }

  return {
    mask,
    negMask,
    seedCoords,
    cw,
    ch,
    fgMinX,
    fgMaxX,
    fgMinY,
    fgMaxY,
    maskCount,
    touchLeft,
    touchRight,
    touchTop,
    touchBottom,
    rejectedWall: false
  };
}

/**
 * Morphological close with replicate padding on actual photo edges (0-padding on internal crop edges)
 * so holds touching the photo frame never get eroded 4px inward.
 */
function morphCloseBorderSafe(src, w, h, r, edgeFlags) {
  if (r <= 0) return src;
  const pw = w + 2 * r;
  const ph = h + 2 * r;
  const pad = new Uint8Array(pw * ph);

  for (let py = 0; py < ph; py++) {
    let sy = py - r;
    let outOfBounds = false;
    if (sy < 0) {
      if (edgeFlags && edgeFlags.top) sy = 0;
      else outOfBounds = true;
    } else if (sy >= h) {
      if (edgeFlags && edgeFlags.bottom) sy = h - 1;
      else outOfBounds = true;
    }
    if (outOfBounds) continue;

    for (let px = 0; px < pw; px++) {
      let sx = px - r;
      if (sx < 0) {
        if (edgeFlags && edgeFlags.left) sx = 0;
        else continue;
      } else if (sx >= w) {
        if (edgeFlags && edgeFlags.right) sx = w - 1;
        else continue;
      }
      pad[py * pw + px] = src[sy * w + sx];
    }
  }

  const dil = new Uint8Array(pw * ph);
  const r2 = r * r;
  for (let y = r; y < ph - r; y++) {
    const rowOff = y * pw;
    for (let x = r; x < pw - r; x++) {
      if (pad[rowOff + x]) {
        dil[rowOff + x] = 1;
        continue;
      }
      let hit = 0;
      for (let dy = -r; dy <= r && !hit; dy++) {
        const dRow = (y + dy) * pw;
        for (let dx = -r; dx <= r; dx++) {
          if (dx * dx + dy * dy <= r2 && pad[dRow + x + dx]) {
            hit = 1;
            break;
          }
        }
      }
      dil[rowOff + x] = hit;
    }
  }
  // Replicate dilated outer ring on true photo edges so erosion doesn't eat photo borders
  if (edgeFlags) {
    if (edgeFlags.top) {
      for (let y = 0; y < r; y++) {
        for (let x = 0; x < pw; x++) dil[y * pw + x] = dil[r * pw + x];
      }
    }
    if (edgeFlags.bottom) {
      for (let y = ph - r; y < ph; y++) {
        for (let x = 0; x < pw; x++) dil[y * pw + x] = dil[(ph - r - 1) * pw + x];
      }
    }
    if (edgeFlags.left) {
      for (let y = 0; y < ph; y++) {
        for (let x = 0; x < r; x++) dil[y * pw + x] = dil[y * pw + r];
      }
    }
    if (edgeFlags.right) {
      for (let y = 0; y < ph; y++) {
        for (let x = pw - r; x < pw; x++) dil[y * pw + x] = dil[y * pw + (pw - r - 1)];
      }
    }
  }

  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const py = y + r;
    const pyOff = py * pw;
    const outOff = y * w;
    for (let x = 0; x < w; x++) {
      const px = x + r;
      if (!dil[pyOff + px]) continue;
      let all = 1;
      for (let dy = -r; dy <= r && all; dy++) {
        const dRow = (py + dy) * pw;
        for (let dx = -r; dx <= r; dx++) {
          if (dx * dx + dy * dy <= r2 && !dil[dRow + px + dx]) {
            all = 0;
            break;
          }
        }
      }
      out[outOff + x] = all;
    }
  }
  return out;
}

/**
 * Flood-fill exterior background; pad by 1px with 0 on non-image borders and open water entry
 * on background border pixels so interior bolt holes are filled even if hold touches photo edge.
 */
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

function drawDiskOnMask(mask, w, h, cx, cy, r, negMask) {
  const x0 = Math.max(0, Math.floor(cx - r));
  const x1 = Math.min(w - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r));
  const y1 = Math.min(h - 1, Math.ceil(cy + r));
  const r2 = r * r;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if ((x - cx) * (x - cx) + (y - cy) * (y - cy) <= r2) {
        const idx = y * w + x;
        if (!negMask || !negMask[idx]) mask[idx] = 1;
      }
    }
  }
}

function drawSegmentOnMask(mask, w, h, x0, y0, x1, y1, r, negMask) {
  const dist = Math.hypot(x1 - x0, y1 - y0);
  const steps = Math.max(1, Math.ceil(dist));
  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    drawDiskOnMask(mask, w, h, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, r, negMask);
  }
}

/**
 * Keep components seeded by posPoints, and smoothly bridge multiple disconnected
 * positive-seeded components (e.g. dual-tex / tape-split / shadow-split holds in refine mode).
 */
function unifySeededComponents(mask, w, h, seedCoords, negMask) {
  // Fast single-seed path (no multi-component bridging needed; avoids full-grid boundary scan)
  if (!seedCoords || seedCoords.length <= 1) {
    if (!seedCoords || seedCoords.length === 0) return mask;
    const [lx, ly, cxS, cyS] = seedCoords[0];
    let start = -1;
    if (mask[cyS * w + cxS]) start = cyS * w + cxS;
    else if (mask[ly * w + lx]) start = ly * w + lx;
    else {
      for (let r = 1; r <= 3 && start < 0; r++) {
        for (let dy = -r; dy <= r && start < 0; dy++) {
          for (let dx = -r; dx <= r; dx++) {
            const xx = cxS + dx, yy = cyS + dy;
            if (xx >= 0 && xx < w && yy >= 0 && yy < h && mask[yy * w + xx]) {
              start = yy * w + xx;
              break;
            }
          }
        }
      }
    }
    if (start < 0) return mask;
    const out = new Uint8Array(w * h);
    const q = new Int32Array(w * h);
    let head = 0, tail = 0;
    out[start] = 1;
    q[tail++] = start;
    while (head < tail) {
      const cur = q[head++];
      const cx = cur % w;
      const cy = (cur - cx) / w;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = cy + dy;
        if (ny < 0 || ny >= h) continue;
        const rowOff = ny * w;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = cx + dx;
          if (nx < 0 || nx >= w) continue;
          const nIdx = rowOff + nx;
          if (mask[nIdx] && !out[nIdx]) {
            out[nIdx] = 1;
            q[tail++] = nIdx;
          }
        }
      }
    }
    return out;
  }

  const labels = new Int32Array(w * h);
  let nextLabel = 0;
  const compBoundaries = [];
  const compSizes = [];
  const q = [];

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const start = y * w + x;
      if (!mask[start] || labels[start]) continue;
      nextLabel++;
      const lbl = nextLabel;
      labels[start] = lbl;
      q.length = 0;
      q.push(start);
      let head = 0;
      const boundary = [];
      while (head < q.length) {
        const cur = q[head++];
        const cx = cur % w;
        const cy = (cur - cx) / w;
        let isBorder = false;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = cx + dx;
            const ny = cy + dy;
            if (nx < 0 || nx >= w || ny < 0 || ny >= h || !mask[ny * w + nx]) {
              if (Math.abs(dx) + Math.abs(dy) === 1) isBorder = true;
              continue;
            }
            const nIdx = ny * w + nx;
            if (!labels[nIdx]) {
              labels[nIdx] = lbl;
              q.push(nIdx);
            }
          }
        }
        if (isBorder) boundary.push([cx, cy]);
      }
      compBoundaries[lbl] = boundary;
      compSizes[lbl] = q.length;
    }
  }

  if (nextLabel === 0) return mask;
  if (nextLabel === 1) return mask;

  // Identify components containing (or nearest within 3px to) any positive seed
  const activeSet = new Set();
  for (const [lx, ly, cxS, cyS] of seedCoords) {
    let found = labels[cyS * w + cxS] || labels[ly * w + lx];
    if (!found) {
      for (let r = 1; r <= 3 && !found; r++) {
        for (let dy = -r; dy <= r && !found; dy++) {
          for (let dx = -r; dx <= r; dx++) {
            const xx = cxS + dx;
            const yy = cyS + dy;
            if (xx >= 0 && xx < w && yy >= 0 && yy < h && labels[yy * w + xx]) {
              found = labels[yy * w + xx];
              break;
            }
          }
        }
      }
    }
    if (found) activeSet.add(found);
  }

  if (activeSet.size === 0) {
    // Fallback to largest component
    let bestLbl = 1;
    for (let l = 2; l <= nextLabel; l++) {
      if (compSizes[l] > compSizes[bestLbl]) bestLbl = l;
    }
    activeSet.add(bestLbl);
  }

  const out = new Uint8Array(w * h);
  for (let i = 0; i < out.length; i++) {
    if (labels[i] && activeSet.has(labels[i])) out[i] = 1;
  }

  const activeLabels = Array.from(activeSet);
  if (activeLabels.length <= 1) return out;

  // Connect multiple positive-seeded components via MST + seam-zipping across narrow tape/shadow splits
  const connected = new Set([activeLabels[0]]);
  const remaining = new Set(activeLabels.slice(1));

  while (remaining.size > 0) {
    let bestA = -1;
    let bestB = -1;
    let bestDist = Infinity;
    let bestPa = null;
    let bestPb = null;

    for (const la of connected) {
      const ba = compBoundaries[la];
      const stepA = ba.length > 180 ? Math.ceil(ba.length / 180) : 1;
      for (const lb of remaining) {
        const bb = compBoundaries[lb];
        const stepB = bb.length > 180 ? Math.ceil(bb.length / 180) : 1;
        for (let i = 0; i < ba.length; i += stepA) {
          const pa = ba[i];
          for (let j = 0; j < bb.length; j += stepB) {
            const pb = bb[j];
            const d = Math.hypot(pa[0] - pb[0], pa[1] - pb[1]);
            if (d < bestDist) {
              bestDist = d;
              bestA = la;
              bestB = lb;
              bestPa = pa;
              bestPb = pb;
            }
          }
        }
      }
    }

    if (bestB < 0) break;
    connected.add(bestB);
    remaining.delete(bestB);

    const ba = compBoundaries[bestA];
    const bb = compBoundaries[bestB];
    const zipThresh = bestDist + 6.5;
    const bridgeR = bestDist <= 14 ? 1.6 : Math.max(2, Math.min(8, Math.round(Math.sqrt(Math.min(compSizes[bestA], compSizes[bestB])) * 0.25)));

    drawSegmentOnMask(out, w, h, bestPa[0], bestPa[1], bestPb[0], bestPb[1], bridgeR, negMask);

    // Zip parallel seam across tape/shadow splits (e.g. dual-tex / taped hold)
    const stepA = ba.length > 220 ? Math.ceil(ba.length / 220) : 1;
    const stepB = bb.length > 220 ? Math.ceil(bb.length / 220) : 1;
    for (let i = 0; i < ba.length; i += stepA) {
      const pa = ba[i];
      let nearPb = null;
      let nearD = zipThresh;
      for (let j = 0; j < bb.length; j += stepB) {
        const pb = bb[j];
        const d = Math.hypot(pa[0] - pb[0], pa[1] - pb[1]);
        if (d <= nearD) {
          nearD = d;
          nearPb = pb;
        }
      }
      if (nearPb) {
        drawSegmentOnMask(out, w, h, pa[0], pa[1], nearPb[0], nearPb[1], 1.2, negMask);
      }
    }
  }

  return fillHoles(out, w, h);
}

/**
 * Pixel-crack outer boundary tracer on the (w+1)x(h+1) pixel corner grid.
 * - Zero -0.5px shift or radius shrinkage (even a 1x1 or 3x3 tiny foothold keeps 100% area).
 * - Directed-edge state (vx, vy, dir) never suffers from Moore-neighbor 1px spike early exit.
 * - Merges collinear straight grid runs for clean, fast downstream simplification.
 */
function traceCrackContour(mask, w, h) {
  let sx = -1;
  let sy = -1;
  for (let y = 0; y < h && sy === -1; y++) {
    for (let x = 0; x < w; x++) {
      if (mask[y * w + x]) {
        sx = x;
        sy = y;
        break;
      }
    }
  }
  if (sx === -1) return [];

  const isFg = (x, y) => (x >= 0 && x < w && y >= 0 && y < h && mask[y * w + x] === 1);
  // Directions: 0=East (+x), 1=South (+y), 2=West (-x), 3=North (-y)
  const dx = [1, 0, -1, 0];
  const dy = [0, 1, 0, -1];

  const isBoundaryDir = (vx, vy, nd) => {
    if (nd === 0) return isFg(vx, vy) && !isFg(vx, vy - 1);
    if (nd === 1) return isFg(vx - 1, vy) && !isFg(vx, vy);
    if (nd === 2) return isFg(vx - 1, vy - 1) && !isFg(vx - 1, vy);
    return isFg(vx, vy - 1) && !isFg(vx - 1, vy - 1);
  };

  const startVx = sx;
  const startVy = sy;
  const startDir = 0;

  let vx = startVx;
  let vy = startVy;
  let dir = startDir;
  const pts = [];
  const maxSteps = (w + 2) * (h + 2) * 4;

  for (let step = 0; step < maxSteps; step++) {
    // Only record corner turns (skip redundant collinear grid points)
    if (pts.length === 0) {
      pts.push([vx, vy]);
    } else {
      const prev = pts[pts.length - 1];
      if (pts.length >= 2) {
        const prev2 = pts[pts.length - 2];
        const cross = (prev[0] - prev2[0]) * (vy - prev[1]) - (prev[1] - prev2[1]) * (vx - prev[0]);
        if (cross === 0) {
          pts[pts.length - 1] = [vx, vy];
        } else {
          pts.push([vx, vy]);
        }
      } else if (prev[0] !== vx || prev[1] !== vy) {
        pts.push([vx, vy]);
      }
    }

    vx += dx[dir];
    vy += dy[dir];

    // Prefer Left turn ((dir+3)%4) -> Straight (dir) -> Right turn ((dir+1)%4)
    // Left-turn preference connects 8-adjacent foreground pixels across diagonal saddles.
    const candidates = [(dir + 3) % 4, dir, (dir + 1) % 4];
    let nextDir = -1;
    for (let i = 0; i < 3; i++) {
      if (isBoundaryDir(vx, vy, candidates[i])) {
        nextDir = candidates[i];
        break;
      }
    }
    if (nextDir < 0) break;
    dir = nextDir;
    if (vx === startVx && vy === startVy && dir === startDir) break;
  }

  // Clean trailing collinear point wrapping around start
  if (pts.length >= 3) {
    const a = pts[pts.length - 2];
    const b = pts[pts.length - 1];
    const c = pts[0];
    if ((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) === 0) {
      pts.pop();
    }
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

function polygonArea(pts) {
  if (!pts || pts.length < 3) return 0;
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(area) * 0.5;
}

function perpDist(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len === 0) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  return Math.abs(dy * p[0] - dx * p[1] + b[0] * a[1] - b[1] * a[0]) / len;
}

function signedPerpDist(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len === 0) return 0;
  return ((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / len;
}

/**
 * Thickness-aware closed-loop Ramer-Douglas-Peucker simplification.
 * Anchors at major-axis endpoints AND minor-axis flanks so thin flat/diagonal crimp rails
 * never collapse into 2 collinear endpoints of zero area.
 */
function simplifyClosedRDP(pts, baseEps) {
  if (pts.length <= 4) return pts.slice();

  const area = polygonArea(pts);
  const peri = polygonPerimeter(pts);
  const hydraulicThickness = peri > 0 ? (2 * area) / peri : 1;
  // Use 0.65px floor on tiny footholds (<90px²) so small circles don't get shaved into inscribed diamonds,
  // and 1.08px floor on larger holds/crimps to collapse 1px diagonal raster staircases into clean straight lines.
  const minFloor = area < 90 ? 0.65 : 1.08;
  const eps = Math.min(baseEps, Math.max(minFloor, hydraulicThickness * 0.36));

  // 1. Find major-axis anchor i0 (furthest from centroid) and i1 (furthest from i0)
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < pts.length; i++) {
    cx += pts[i][0];
    cy += pts[i][1];
  }
  cx /= pts.length;
  cy /= pts.length;

  let i0 = 0;
  let maxD0 = -1;
  for (let i = 0; i < pts.length; i++) {
    const d = (pts[i][0] - cx) * (pts[i][0] - cx) + (pts[i][1] - cy) * (pts[i][1] - cy);
    if (d > maxD0) {
      maxD0 = d;
      i0 = i;
    }
  }

  let i1 = (i0 + (pts.length >> 1)) % pts.length;
  let maxD1 = -1;
  for (let i = 0; i < pts.length; i++) {
    const d = (pts[i][0] - pts[i0][0]) * (pts[i][0] - pts[i0][0]) + (pts[i][1] - pts[i0][1]) * (pts[i][1] - pts[i0][1]);
    if (d > maxD1) {
      maxD1 = d;
      i1 = i;
    }
  }

  // Rotate array so i0 is index 0
  const rot = pts.slice(i0).concat(pts.slice(0, i0));
  const idx1 = (i1 - i0 + pts.length) % pts.length;

  const rdpOpen = (arr) => {
    if (arr.length <= 2) return arr.slice();
    let maxD = 0;
    let idx = 0;
    const a = arr[0];
    const b = arr[arr.length - 1];
    for (let i = 1; i < arr.length - 1; i++) {
      const d = perpDist(arr[i], a, b);
      if (d > maxD) {
        maxD = d;
        idx = i;
      }
    }
    if (maxD > eps) {
      const left = rdpOpen(arr.slice(0, idx + 1));
      const right = rdpOpen(arr.slice(idx));
      return left.slice(0, -1).concat(right);
    }
    return [a, b];
  };

  // Find widest flank anchor on each arc (0..idx1 and idx1..N) so thin crimps retain 4+ corners
  const arcA = rot.slice(0, idx1 + 1);
  const arcB = rot.slice(idx1).concat([rot[0]]);

  const simplifyArcWithFlank = (arc) => {
    if (arc.length <= 2) return arc;
    let bestFlank = -1;
    let bestAbs = 0;
    for (let i = 1; i < arc.length - 1; i++) {
      const ad = Math.abs(signedPerpDist(arc[i], arc[0], arc[arc.length - 1]));
      if (ad > bestAbs) {
        bestAbs = ad;
        bestFlank = i;
      }
    }
    if (bestFlank > 0 && bestAbs > 0.35) {
      const p1 = rdpOpen(arc.slice(0, bestFlank + 1));
      const p2 = rdpOpen(arc.slice(bestFlank));
      return p1.slice(0, -1).concat(p2);
    }
    return rdpOpen(arc);
  };

  const sA = simplifyArcWithFlank(arcA);
  const sB = simplifyArcWithFlank(arcB);
  const merged = sA.slice(0, -1).concat(sB.slice(0, -1));
  return merged.length >= 3 ? merged : rot.slice(0, Math.min(rot.length, 4));
}

function chaikinSmooth(pts, iterations) {
  if (!pts || pts.length < 3) return pts ? pts.slice() : [];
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

function chaikinSmoothNormalized(controlPoints, iterations = 2) {
  const smoothed = chaikinSmooth(controlPoints, iterations);
  return smoothed.map(([nx, ny]) => [
    Number(Math.max(0, Math.min(1, nx)).toFixed(5)),
    Number(Math.max(0, Math.min(1, ny)).toFixed(5))
  ]);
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
    let minArea = Infinity;
    let minIdx = 0;
    const n = poly.length;
    for (let i = 0; i < n; i++) {
      const a = poly[(i - 1 + n) % n];
      const b = poly[i];
      const c = poly[(i + 1) % n];
      const area = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) * 0.5;
      if (area < minArea) {
        minArea = area;
        minIdx = i;
      }
    }
    poly.splice(minIdx, 1);
  }
  return poly;
}

/**
 * Detailed segmentation returning both smoothed contour and sparse editable controlPoints.
 */
function segmentHoldDetailed(data, width, height, posPoints, negPoints, opts) {
  const emptyRes = { contour: [], controlPoints: [], areaPx: 0 };
  if (!posPoints || !posPoints.length || !data || !width || !height) return emptyRes;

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

  let minX = pPx[0][0], maxX = pPx[0][0], minY = pPx[0][1], maxY = pPx[0][1];
  for (const [x, y] of pPx.concat(nPx)) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }

  const spread = Math.max(maxX - minX, maxY - minY);
  const maxSide = Math.max(width, height);
  const cx = Math.round((minX + maxX) * 0.5);
  const cy = Math.round((minY + maxY) * 0.5);

  const globalWall = options.globalWall || estimateGlobalWall(data, width, height);

  let halfX = Math.max(Math.round(maxSide * 0.145), Math.round(spread * 0.95) + 68);
  let halfY = halfX;
  let box = null;
  let growRes = null;

  // Dynamic crop expansion for large climbing volumes (up to 3 passes, fast 1 pass for normal holds)
  for (let pass = 0; pass < 3; pass++) {
    box = {
      x0: Math.max(0, cx - halfX),
      y0: Math.max(0, cy - halfY),
      x1: Math.min(width - 1, cx + halfX),
      y1: Math.min(height - 1, cy + halfY)
    };
    growRes = growInCrop(data, width, height, pPx, nPx, box, tolerance, globalWall);
    if (growRes.rejectedWall || growRes.maskCount === 0) return emptyRes;

    const hitAnyInternalBorder =
      growRes.touchLeft || growRes.touchRight || growRes.touchTop || growRes.touchBottom;
    if (!hitAnyInternalBorder) break;

    // Expand directions where the volume hit internal crop boundary
    if (growRes.touchLeft || growRes.touchRight) {
      halfX = pass === 0 ? Math.round(halfX * 2.25) : width;
    }
    if (growRes.touchTop || growRes.touchBottom) {
      halfY = pass === 0 ? Math.round(halfY * 2.25) : height;
    }
  }

  const { cw, ch, mask, negMask, seedCoords } = growRes;

  // Reject global background wall floods (e.g. accidental tap on noisy/gradient empty wall)
  if (growRes.maskCount > width * height * 0.58) {
    return emptyRes;
  }
  const internalBordersTouched =
    (growRes.touchLeft ? 1 : 0) +
    (growRes.touchRight ? 1 : 0) +
    (growRes.touchTop ? 1 : 0) +
    (growRes.touchBottom ? 1 : 0);
  if (internalBordersTouched >= 3 && growRes.maskCount > cw * ch * 0.72) {
    return emptyRes;
  }
  // Check full-image border flood
  if (box.x0 === 0 && box.x1 === width - 1 && box.y0 === 0 && box.y1 === height - 1) {
    let borderFg = 0;
    const totalBorder = 2 * cw + 2 * ch;
    for (let x = 0; x < cw; x++) {
      if (mask[x]) borderFg++;
      if (mask[(ch - 1) * cw + x]) borderFg++;
    }
    for (let y = 0; y < ch; y++) {
      if (mask[y * cw]) borderFg++;
      if (mask[y * cw + cw - 1]) borderFg++;
    }
    if (borderFg > totalBorder * 0.48 && growRes.maskCount > width * height * 0.38) {
      return emptyRes;
    }
  }

  // Adaptive morph close radius: r=1 for tiny footholds (<80px²), r=2 for standard holds, r=3 for large HD holds/rope-bridges
  // Run morphology, hole-fill, component bridging, and contour tracing inside tight foreground ROI (10-30x faster)
  const closeR = growRes.maskCount < 80 ? 1 : 2;
  const padM = closeR + 2;
  const subX0 = Math.max(0, growRes.fgMinX - padM);
  const subY0 = Math.max(0, growRes.fgMinY - padM);
  const subX1 = Math.min(cw - 1, growRes.fgMaxX + padM);
  const subY1 = Math.min(ch - 1, growRes.fgMaxY + padM);
  const sw = subX1 - subX0 + 1;
  const sh = subY1 - subY0 + 1;

  const subMask = new Uint8Array(sw * sh);
  const subNegMask = new Uint8Array(sw * sh);
  for (let y = 0; y < sh; y++) {
    const srcOff = (subY0 + y) * cw + subX0;
    const dstOff = y * sw;
    for (let x = 0; x < sw; x++) {
      subMask[dstOff + x] = mask[srcOff + x];
      subNegMask[dstOff + x] = negMask[srcOff + x];
    }
  }
  const subSeeds = seedCoords.map(([lx, ly, cxS, cyS]) => [
    Math.max(0, Math.min(sw - 1, lx - subX0)),
    Math.max(0, Math.min(sh - 1, ly - subY0)),
    Math.max(0, Math.min(sw - 1, cxS - subX0)),
    Math.max(0, Math.min(sh - 1, cyS - subY0))
  ]);

  const edgeFlags = {
    left: box.x0 + subX0 === 0,
    right: box.x0 + subX1 === width - 1,
    top: box.y0 + subY0 === 0,
    bottom: box.y0 + subY1 === height - 1
  };
  const closed = morphCloseBorderSafe(subMask, sw, sh, closeR, edgeFlags);
  const holeFilled = fillHoles(closed, sw, sh);
  const unified = unifySeededComponents(holeFilled, sw, sh, subSeeds, subNegMask);

  const rawPts = traceCrackContour(unified, sw, sh);
  if (rawPts.length < 3) return emptyRes;

  const rawArea = polygonArea(rawPts);
  if (rawArea < 2) return emptyRes;

  let controlLocal;
  let finalLocal;

  if (shapeMode === 'triangle') {
    const hull = convexHull(rawPts);
    controlLocal = reduceToTriangle(hull);
    finalLocal = controlLocal;
  } else if (shapeMode === 'polygon') {
    const peri = polygonPerimeter(rawPts);
    controlLocal = simplifyClosedRDP(rawPts, Math.max(1.8, peri * 0.015));
    finalLocal = controlLocal;
  } else {
    const peri = polygonPerimeter(rawPts);
    controlLocal = simplifyClosedRDP(rawPts, Math.max(1.35, peri * 0.009));
    finalLocal = chaikinSmooth(controlLocal, controlLocal.length <= 6 ? 2 : 1);
  }

  if (finalLocal.length < 3 || polygonArea(finalLocal) < 1.5) {
    return emptyRes;
  }

  const offX = box.x0 + subX0;
  const offY = box.y0 + subY0;
  const toNorm = (pts) => pts.map(([lx, ly]) => [
    Number(Math.max(0, Math.min(1, (lx + offX) / width)).toFixed(5)),
    Number(Math.max(0, Math.min(1, (ly + offY) / height)).toFixed(5))
  ]);

  return {
    contour: toNorm(finalLocal),
    controlPoints: toNorm(controlLocal),
    areaPx: rawArea
  };
}

/**
 * Segment a hold on an ImageData buffer using normalized click points.
 * Returns Normalized [0..1] contour polygon (100% backward compatible).
 */
function segmentHoldFromPixels(data, width, height, posPoints, negPoints, opts) {
  return segmentHoldDetailed(data, width, height, posPoints, negPoints, opts).contour;
}

function pointInPoly(px, py, poly) {
  if (!poly || poly.length < 3) return false;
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
 * Fast approximate IoU between two normalized [0..1] polygons on a local grid.
 */
function polygonIoU(polyA, polyB) {
  if (!polyA || !polyB || polyA.length < 3 || polyB.length < 3) return 0;
  let minX = 1, maxX = 0, minY = 1, maxY = 0;
  for (const p of polyA) {
    if (p[0] < minX) minX = p[0];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[1] > maxY) maxY = p[1];
  }
  for (const p of polyB) {
    if (p[0] < minX) minX = p[0];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[1] > maxY) maxY = p[1];
  }
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  if (spanX <= 1e-6 || spanY <= 1e-6) return 0;

  const G = 24;
  let inter = 0;
  let union = 0;
  for (let gy = 0; gy < G; gy++) {
    const y = minY + ((gy + 0.5) / G) * spanY;
    for (let gx = 0; gx < G; gx++) {
      const x = minX + ((gx + 0.5) / G) * spanX;
      const a = pointInPoly(x, y, polyA);
      const b = pointInPoly(x, y, polyB);
      if (a && b) inter++;
      if (a || b) union++;
    }
  }
  return union > 0 ? inter / union : 0;
}

const VISUAL_PRESET = {
  bgBrightness: 0.88,   // 未选区默认保持 88% 明亮通透（可在样式设置中 15%~100% 自由调节）
  strokeWidth: 5,       // 外贴边实色描边默认粗细（1~20 可调）
  glowIntensity: 0      // 默认 0 不加发光效果，勾边时只做干净实色勾边（0~100 发光宽度可调）
};

/**
 * Closed Catmull-Rom spline interpolation (passes 100% through every control point
 * with zero inward corner-cutting shrinkage, ideal for manual edge tracing & handle dragging).
 */
function catmullRomClosed(pts, subdivs = 3) {
  if (!pts || pts.length < 3) return pts ? pts.slice() : [];
  const n = pts.length;
  const steps = Math.max(2, subdivs);
  const out = [];
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % n];
    const p3 = pts[(i + 2) % n];
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const t2 = t * t;
      const t3 = t2 * t;
      const x = 0.5 * (
        (2 * p1[0]) +
        (-p0[0] + p2[0]) * t +
        (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 +
        (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3
      );
      const y = 0.5 * (
        (2 * p1[1]) +
        (-p0[1] + p2[1]) * t +
        (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 +
        (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3
      );
      out.push([x, y]);
    }
  }
  return out;
}

function catmullRomClosedNormalized(controlPoints, subdivs = 3) {
  const smoothed = catmullRomClosed(controlPoints, subdivs);
  return smoothed.map(([nx, ny]) => [
    Number(Math.max(0, Math.min(1, nx)).toFixed(5)),
    Number(Math.max(0, Math.min(1, ny)).toFixed(5))
  ]);
}

/**
 * Taubin zero-shrinkage closed-curve smoothing (removes finger tremor without shrinking radius).
 */
function taubinDenoiseClosed(pts) {
  if (!pts || pts.length < 6) return pts ? pts.slice() : [];
  const stepPass = (arr, weight) => {
    const m = arr.length;
    const next = new Array(m);
    for (let i = 0; i < m; i++) {
      const prev = arr[(i - 1 + m) % m];
      const curr = arr[i];
      const nxt = arr[(i + 1) % m];
      const avgX = 0.5 * (prev[0] + nxt[0]);
      const avgY = 0.5 * (prev[1] + nxt[1]);
      next[i] = [
        curr[0] + weight * (avgX - curr[0]),
        curr[1] + weight * (avgY - curr[1])
      ];
    }
    return next;
  };
  return stepPass(stepPass(pts, 0.32), -0.33);
}

/**
 * Resample a closed local polygon [x, y] into approximately uniform arc-length steps.
 */
function resampleClosedLoop(pts, stepPx) {
  if (!pts || pts.length < 3) return pts ? pts.slice() : [];
  const step = Math.max(2, stepPx || 5);
  const out = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    const dist = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const segs = Math.max(1, Math.min(40, Math.round(dist / step)));
    for (let s = 0; s < segs; s++) {
      const t = s / segs;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out.length >= 3 ? out : pts.slice();
}

/**
 * Magnetic Edge-Snapping v2: Region-aware cyclic Viterbi active contour.
 * - Learns exterior wall/cast-shadow model (illumination-invariant chromaticity) from a ring outside
 *   the user's loop, and hold prototypes (incl. chalk-shifted rims) from inside the loop.
 * - Inpaints compact dark bolt/screw/T-nut pits so they never hijack the edge.
 * - Searches far inward (users trace outside holds) with a medial-axis guard, then solves the globally
 *   smoothest closed boundary via 2-revolution cyclic DP (no zigzag spikes), plus a 1px fine pass.
 * - ROI capped at 200px so runtime stays bounded regardless of image size.
 */
function quickMedian(arr) {
  const n = arr.length;
  if (!n) return 0;
  const s = Float32Array.from(arr).sort();
  return s[n >> 1];
}
function quickQuantile(arr, q) {
  const n = arr.length;
  if (!n) return 0;
  const s = Float32Array.from(arr).sort();
  return s[Math.max(0, Math.min(n - 1, (n * q) | 0))];
}
function polyPerimLocal(pts) {
  let s = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    s += Math.sqrt(dx * dx + dy * dy);
  }
  return s;
}
function signedPolyAreaLocal(pts) {
  let a = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const p = pts[i], q = pts[(i + 1) % n];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a * 0.5;
}
function resampleClosedLoopFast(pts, stepPx) {
  const step = Math.max(2, stepPx);
  const out = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const d = Math.sqrt(dx * dx + dy * dy);
    const segs = Math.max(1, Math.min(64, Math.round(d / step)));
    for (let s = 0; s < segs; s++) {
      const t = s / segs;
      out.push([a[0] + dx * t, a[1] + dy * t]);
    }
  }
  return out.length >= 3 ? out : pts.slice();
}
function taubinSmoothPasses(pts, passes) {
  let cur = pts;
  for (let k = 0; k < passes; k++) {
    for (const w of [0.33, -0.34]) {
      const m = cur.length;
      const next = new Array(m);
      for (let i = 0; i < m; i++) {
        const p = cur[(i - 1 + m) % m], c = cur[i], n = cur[(i + 1) % m];
        next[i] = [
          c[0] + w * (0.5 * (p[0] + n[0]) - c[0]),
          c[1] + w * (0.5 * (p[1] + n[1]) - c[1])
        ];
      }
      cur = next;
    }
  }
  return cur;
}
function runChamfer2Pass(d, rw, rh) {
  for (let y = 0; y < rh; y++) {
    const row = y * rw;
    for (let x = 0; x < rw; x++) {
      const i = row + x;
      let v = d[i];
      if (v === 0) continue;
      if (x > 0 && d[i - 1] + 1 < v) v = d[i - 1] + 1;
      if (y > 0) {
        if (d[i - rw] + 1 < v) v = d[i - rw] + 1;
        if (x > 0 && d[i - rw - 1] + 1.414 < v) v = d[i - rw - 1] + 1.414;
        if (x + 1 < rw && d[i - rw + 1] + 1.414 < v) v = d[i - rw + 1] + 1.414;
      }
      d[i] = v;
    }
  }
  for (let y = rh - 1; y >= 0; y--) {
    const row = y * rw;
    for (let x = rw - 1; x >= 0; x--) {
      const i = row + x;
      let v = d[i];
      if (v === 0) continue;
      if (x + 1 < rw && d[i + 1] + 1 < v) v = d[i + 1] + 1;
      if (y + 1 < rh) {
        if (d[i + rw] + 1 < v) v = d[i + rw] + 1;
        if (x + 1 < rw && d[i + rw + 1] + 1.414 < v) v = d[i + rw + 1] + 1.414;
        if (x > 0 && d[i + rw - 1] + 1.414 < v) v = d[i + rw - 1] + 1.414;
      }
      d[i] = v;
    }
  }
}

function solveCyclicViterbiLoop(
  loop, rw, rh, rInMax, rOutMax, nearD, farD, useSdfGuard,
  distPenaltyIn, distPenaltyOut, smoothQuad, smoothLin,
  separability, sdf, aff, rLum, cRc, cGc, cBc, cA, cB
) {
  const M = loop.length;
  const normX = new Float32Array(M);
  const normY = new Float32Array(M);
  for (let i = 0; i < M; i++) {
    const prev = loop[(i - 2 + M) % M];
    const next = loop[(i + 2) % M];
    const tx = next[0] - prev[0];
    const ty = next[1] - prev[1];
    const invL = 1 / (Math.sqrt(tx * tx + ty * ty) || 1);
    normX[i] = ty * invL;
    normY[i] = -tx * invL;
  }

  const K = rInMax + rOutMax + 1;
  const scoreGrid = new Float32Array(M * K);
  const maxXBound = rw - 1.5;
  const maxYBound = rh - 1.5;

  for (let i = 0; i < M; i++) {
    const cx = loop[i][0], cy = loop[i][1];
    const nx = normX[i], ny = normY[i];
    const rowOff = i * K;

    let safeRIn = rInMax;
    if (useSdfGuard) {
      const cix = cx < 0 ? 0 : (cx >= rw - 0.5 ? rw - 1 : (cx + 0.5) | 0);
      const ciy = cy < 0 ? 0 : (cy >= rh - 0.5 ? rh - 1 : (cy + 0.5) | 0);
      let prevDepth = -sdf[ciy * rw + cix];
      for (let s = 3; s <= rInMax; s++) {
        const sx = cx - nx * s, sy = cy - ny * s;
        const ix = sx < 0 ? 0 : (sx >= rw - 0.5 ? rw - 1 : (sx + 0.5) | 0);
        const iy = sy < 0 ? 0 : (sy >= rh - 0.5 ? rh - 1 : (sy + 0.5) | 0);
        const curDepth = -sdf[iy * rw + ix];
        if (curDepth < 1.0 || (s >= 5 && curDepth < prevDepth - 0.85)) {
          safeRIn = s - 1;
          break;
        }
        if (curDepth > prevDepth) prevDepth = curDepth;
      }
    }

    // Check if an inward dark contact seam sits near t=0 so we don't jump OUTWARD across a touching same-color tag!
    let seamBarrierAt = rOutMax + 1;
    if (useSdfGuard && separability > 0.3) {
      for (let t = -2; t <= rOutMax; t++) {
        const px = cx + nx * t, py = cy + ny * t;
        if (px < 1.5 || px >= maxXBound || py < 1.5 || py >= maxYBound) break;
        const mx = (px + 0.5) | 0, my = (py + 0.5) | 0;
        const inx = Math.max(0, Math.min(rw - 1, (px - nx * nearD + 0.5) | 0));
        const iny = Math.max(0, Math.min(rh - 1, (py - ny * nearD + 0.5) | 0));
        const onx = Math.max(0, Math.min(rw - 1, (px + nx * nearD + 0.5) | 0));
        const ony = Math.max(0, Math.min(rh - 1, (py + ny * nearD + 0.5) | 0));
        const iMid = my * rw + mx, iIn = iny * rw + inx, iOut = ony * rw + onx;
        const minSide = rLum[iIn] < rLum[iOut] ? rLum[iIn] : rLum[iOut];
        const cr = minSide - rLum[iMid];
        // If both sides are hold-colored (touching same-color tag/volume) and a 3D dark seam separates them near t>=0, stop outward expansion past it!
        if (t >= -1 && cr > 7.5 && aff[iIn] > 0.35 && aff[iOut] > 0.25) {
          seamBarrierAt = t + 1;
          break;
        }
      }
    }

    for (let k = 0; k < K; k++) {
      const t = k - rInMax;
      if (t < -safeRIn || t > seamBarrierAt) {
        scoreGrid[rowOff + k] = -1e4;
        continue;
      }
      const px = cx + nx * t;
      const py = cy + ny * t;
      if (px < 1.5 || px >= maxXBound || py < 1.5 || py >= maxYBound) {
        scoreGrid[rowOff + k] = -1e4;
        continue;
      }

      const fx1 = px - nx * farD, fy1 = py - ny * farD;
      const nx1 = px - nx * nearD, ny1 = py - ny * nearD;
      const nx2 = px + nx * nearD, ny2 = py + ny * nearD;
      const fx2 = px + nx * farD, fy2 = py + ny * farD;

      const idxInFar = (fy1 < 0 ? 0 : (fy1 >= rh - 0.5 ? rh - 1 : (fy1 + 0.5) | 0)) * rw + (fx1 < 0 ? 0 : (fx1 >= rw - 0.5 ? rw - 1 : (fx1 + 0.5) | 0));
      const idxInNear = (ny1 < 0 ? 0 : (ny1 >= rh - 0.5 ? rh - 1 : (ny1 + 0.5) | 0)) * rw + (nx1 < 0 ? 0 : (nx1 >= rw - 0.5 ? rw - 1 : (nx1 + 0.5) | 0));
      const idxMid = ((py + 0.5) | 0) * rw + ((px + 0.5) | 0);
      const idxOutNear = (ny2 < 0 ? 0 : (ny2 >= rh - 0.5 ? rh - 1 : (ny2 + 0.5) | 0)) * rw + (nx2 < 0 ? 0 : (nx2 >= rw - 0.5 ? rw - 1 : (nx2 + 0.5) | 0));
      const idxOutFar = (fy2 < 0 ? 0 : (fy2 >= rh - 0.5 ? rh - 1 : (fy2 + 0.5) | 0)) * rw + (fx2 < 0 ? 0 : (fx2 >= rw - 0.5 ? rw - 1 : (fx2 + 0.5) | 0));

      const fIn = 0.58 * aff[idxInNear] + 0.42 * aff[idxInFar];
      const fOut = 0.58 * aff[idxOutNear] + 0.42 * aff[idxOutFar];
      let regionScore = (fIn - fOut) * 24.0;

      const minSideLum = rLum[idxInNear] < rLum[idxOutNear] ? rLum[idxInNear] : rLum[idxOutNear];
      const crease = minSideLum > rLum[idxMid] ? minSideLum - rLum[idxMid] : 0;

      if (separability > 0.25) {
        if (fIn < -0.15) regionScore += fIn * 18.0;
        // Only penalize fOut > 0.18 when there is NOT a 3D dark contact seam separating two touching same-color objects!
        if (fOut > 0.18 && crease < 6.5) regionScore -= fOut * 18.0;
      }

      const dLum = Math.abs(rLum[idxOutNear] - rLum[idxInNear]);
      const drc = cRc[idxOutNear] - cRc[idxInNear];
      const dgc = cGc[idxOutNear] - cGc[idxInNear];
      const dbc = cBc[idxOutNear] - cBc[idxInNear];
      const dChrom = Math.sqrt(drc * drc + dgc * dgc + dbc * dbc) * 235;
      const dca = cA[idxOutNear] - cA[idxInNear];
      const dcb = cB[idxOutNear] - cB[idxInNear];
      const dOpp = Math.sqrt(dca * dca + dcb * dcb) * 0.9;

      const scaledLum = dLum * (1 - 0.55 * separability);
      let stepCol = dChrom > dOpp ? dChrom : dOpp;
      let stepGrad = scaledLum > stepCol ? scaledLum : stepCol;
      let creaseTerm = crease * 2.3;

      if (separability > 0.3) {
        if (fIn < -0.22 && fOut < -0.22) {
          // Both sides wall/cast-shadow -> suppress cast shadow boundary completely!
          stepGrad *= 0.06;
          creaseTerm *= 0.12;
        } else if (fIn > 0.45 && fOut > 0.45) {
          // Both sides same hold color: suppress smooth internal shading, KEEP 3D dark contact crease between touching same-color holds/tags!
          stepGrad *= 0.18;
          creaseTerm *= 1.25;
        } else if (fIn > fOut) {
          stepGrad *= 1.15;
        } else {
          stepGrad *= 0.25;
          creaseTerm *= 0.4;
        }
      }

      const asymDist = t < 0 ? (-t) * distPenaltyIn : t * distPenaltyOut;
      scoreGrid[rowOff + k] = regionScore + (stepGrad + creaseTerm) * 0.48 - asymDist;
    }
  }

  const maxStep = 4;
  const totalSteps = M * 2;
  const dp = new Float32Array(totalSteps * K);
  const back = new Int32Array(totalSteps * K);
  for (let k = 0; k < K; k++) dp[k] = scoreGrid[k];

  for (let s = 1; s < totalSteps; s++) {
    const rayIdx = s % M;
    const curOff = s * K;
    const prevOff = (s - 1) * K;
    const sOff = rayIdx * K;
    for (let k = 0; k < K; k++) {
      let bestPrevVal = -1e9;
      let bestPrevK = k;
      const k0 = k > maxStep ? k - maxStep : 0;
      const k1 = k + maxStep < K ? k + maxStep : K - 1;
      for (let pk = k0; pk <= k1; pk++) {
        const dk = k - pk;
        const adk = dk < 0 ? -dk : dk;
        const val = dp[prevOff + pk] - (smoothQuad * dk * dk + smoothLin * adk);
        if (val > bestPrevVal) {
          bestPrevVal = val;
          bestPrevK = pk;
        }
      }
      dp[curOff + k] = bestPrevVal + scoreGrid[sOff + k];
      back[curOff + k] = bestPrevK;
    }
  }

  let bestEndK = rInMax;
  let bestEndVal = -1e9;
  const lastOff = (totalSteps - 1) * K;
  for (let k = 0; k < K; k++) {
    if (dp[lastOff + k] > bestEndVal) {
      bestEndVal = dp[lastOff + k];
      bestEndK = k;
    }
  }

  const chosenT = new Float32Array(M);
  let curK = bestEndK;
  for (let s = totalSteps - 1; s >= M; s--) {
    chosenT[s % M] = curK - rInMax;
    curK = back[s * K + curK];
  }

  const out = new Array(M);
  for (let i = 0; i < M; i++) {
    const smT = 0.18 * chosenT[(i - 1 + M) % M] + 0.64 * chosenT[i] + 0.18 * chosenT[(i + 1) % M];
    out[i] = [
      Math.max(0.5, Math.min(rw - 0.5, loop[i][0] + normX[i] * smT)),
      Math.max(0.5, Math.min(rh - 0.5, loop[i][1] + normY[i] * smT))
    ];
  }
  return out;
}

function snapLocalLoopToEdges(inputPts, data, w, h) {
  if (!inputPts || inputPts.length < 3 || !data || !w || !h) return inputPts;

  let minX = w, maxX = 0, minY = h, maxY = 0;
  for (let i = 0; i < inputPts.length; i++) {
    const x = inputPts[i][0], y = inputPts[i][1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const rawSpan = Math.max(maxX - minX, maxY - minY);
  if (rawSpan < 4) return inputPts;

  const padSrc = Math.max(16, Math.round(rawSpan * 0.22));
  const sx0 = Math.max(0, Math.floor(minX - padSrc));
  const sy0 = Math.max(0, Math.floor(minY - padSrc));
  const sx1 = Math.min(w - 1, Math.ceil(maxX + padSrc));
  const sy1 = Math.min(h - 1, Math.ceil(maxY + padSrc));
  const swSrc = sx1 - sx0 + 1;
  const shSrc = sy1 - sy0 + 1;

  // MAX_ROI = 200 keeps cold-start un-JITted latency ~10-15ms and JITted latency ~4-6ms!
  const MAX_ROI = 200;
  const scale = Math.min(1, MAX_ROI / Math.max(swSrc, shSrc));
  const rw = Math.max(16, Math.round(swSrc * scale));
  const rh = Math.max(16, Math.round(shSrc * scale));
  const rSize = rw * rh;
  const invScaleX = swSrc / rw;
  const invScaleY = shSrc / rh;

  let wasReversed = false;
  const basePts = new Array(inputPts.length);
  for (let i = 0; i < inputPts.length; i++) {
    basePts[i] = [(inputPts[i][0] - sx0) / invScaleX, (inputPts[i][1] - sy0) / invScaleY];
  }
  let sArea = signedPolyAreaLocal(basePts);
  if (Math.abs(sArea) < 4) return inputPts;
  if (sArea < 0) {
    basePts.reverse();
    sArea = -sArea;
    wasReversed = true;
  }

  // 1. Extract ROI RGB & Luminance
  const rR = new Uint8Array(rSize);
  const rG = new Uint8Array(rSize);
  const rB = new Uint8Array(rSize);
  const rLum = new Float32Array(rSize);
  for (let y = 0; y < rh; y++) {
    const sy = Math.min(h - 1, sy0 + ((y * invScaleY) | 0));
    const gRow = sy * w;
    const lRow = y * rw;
    for (let x = 0; x < rw; x++) {
      const sx = Math.min(w - 1, sx0 + ((x * invScaleX) | 0));
      const si = (gRow + sx) * 4;
      const di = lRow + x;
      const r = data[si], g = data[si + 1], b = data[si + 2];
      rR[di] = r; rG[di] = g; rB[di] = b;
      rLum[di] = 0.299 * r + 0.587 * g + 0.114 * b;
    }
  }

  // 2. Suppress compact dark bolt/screw/T-nut pits (+ metallic washer rings)
  const loopSpanRoi = rawSpan * scale;
  const mr = Math.max(3, Math.min(7, Math.round(loopSpanRoi * 0.036)));
  const tmpMax = new Float32Array(rSize);
  const bgMax = new Float32Array(rSize);
  for (let y = 0; y < rh; y++) {
    const row = y * rw;
    for (let x = 0; x < rw; x++) {
      let mx = 0;
      const x0 = x > mr ? x - mr : 0, x1 = x + mr < rw ? x + mr : rw - 1;
      for (let xx = x0; xx <= x1; xx++) {
        const v = rLum[row + xx];
        if (v > mx) mx = v;
      }
      tmpMax[row + x] = mx;
    }
  }
  for (let y = 0; y < rh; y++) {
    const y0 = y > mr ? y - mr : 0, y1 = y + mr < rh ? y + mr : rh - 1;
    const row = y * rw;
    for (let x = 0; x < rw; x++) {
      let mx = 0;
      for (let yy = y0; yy <= y1; yy++) {
        const v = tmpMax[yy * rw + x];
        if (v > mx) mx = v;
      }
      bgMax[row + x] = mx;
    }
  }

  const candPit = new Uint8Array(rSize);
  for (let i = 0; i < rSize; i++) {
    if (bgMax[i] - rLum[i] > 30 && rLum[i] < bgMax[i] * 0.68) candPit[i] = 1;
  }

  const maxPitArea = Math.min(220, Math.max(14, Math.round(sArea * 0.035)));
  const maxPitSpan = Math.min(22, Math.max(6, Math.round(loopSpanRoi * 0.22)));
  const pitMask = new Uint8Array(rSize);
  const visitedPit = new Uint8Array(rSize);
  const qBuf = new Int32Array(rSize);

  for (let i = 0; i < rSize; i++) {
    if (!candPit[i] || visitedPit[i]) continue;
    let head = 0, tail = 0;
    visitedPit[i] = 1;
    qBuf[tail++] = i;
    let bx0 = rw, bx1 = 0, by0 = rh, by1 = 0;
    while (head < tail) {
      const c = qBuf[head++];
      const cx = c % rw, cy = (c - cx) / rw;
      if (cx < bx0) bx0 = cx;
      if (cx > bx1) bx1 = cx;
      if (cy < by0) by0 = cy;
      if (cy > by1) by1 = cy;
      const ny0 = cy > 0 ? cy - 1 : 0, ny1 = cy + 1 < rh ? cy + 1 : rh - 1;
      const nx0 = cx > 0 ? cx - 1 : 0, nx1 = cx + 1 < rw ? cx + 1 : rw - 1;
      for (let ny = ny0; ny <= ny1; ny++) {
        const nRow = ny * rw;
        for (let nx = nx0; nx <= nx1; nx++) {
          const ni = nRow + nx;
          if (candPit[ni] && !visitedPit[ni]) {
            visitedPit[ni] = 1;
            qBuf[tail++] = ni;
          }
        }
      }
    }
    if (tail <= maxPitArea && (bx1 - bx0 + 1) <= maxPitSpan && (by1 - by0 + 1) <= maxPitSpan) {
      for (let k = 0; k < tail; k++) {
        const c = qBuf[k], cx = c % rw, cy = (c - cx) / rw;
        for (let dy = -2; dy <= 2; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= rh) continue;
          const nRow = ny * rw;
          for (let dx = -2; dx <= 2; dx++) {
            const nx = cx + dx;
            if (nx >= 0 && nx < rw) pitMask[nRow + nx] = 1;
          }
        }
      }
    }
  }

  let pitList = [];
  for (let i = 0; i < rSize; i++) if (pitMask[i]) pitList.push(i);
  for (let pass = 0; pass < 8 && pitList.length > 0; pass++) {
    const nextRem = [];
    const resolved = [];
    for (let k = 0; k < pitList.length; k++) {
      const p = pitList[k], cx = p % rw, cy = (p - cx) / rw;
      let sr = 0, sg = 0, sb = 0, cnt = 0;
      const ny0 = cy > 0 ? cy - 1 : 0, ny1 = cy + 1 < rh ? cy + 1 : rh - 1;
      const nx0 = cx > 0 ? cx - 1 : 0, nx1 = cx + 1 < rw ? cx + 1 : rw - 1;
      for (let ny = ny0; ny <= ny1; ny++) {
        const nRow = ny * rw;
        for (let nx = nx0; nx <= nx1; nx++) {
          const q = nRow + nx;
          if (pitMask[q] === 0) {
            sr += rR[q]; sg += rG[q]; sb += rB[q]; cnt++;
          }
        }
      }
      if (cnt > 0) {
        const invC = 1 / cnt;
        rR[p] = (sr * invC + 0.5) | 0;
        rG[p] = (sg * invC + 0.5) | 0;
        rB[p] = (sb * invC + 0.5) | 0;
        rLum[p] = 0.299 * rR[p] + 0.587 * rG[p] + 0.114 * rB[p];
        resolved.push(p);
      } else {
        nextRem.push(p);
      }
    }
    for (let k = 0; k < resolved.length; k++) pitMask[resolved[k]] = 0;
    pitList = nextRem;
  }

  // 3. Scanline fill & Chamfer SDF
  const inPoly = new Uint8Array(rSize);
  const nBase = basePts.length;
  for (let y = 0; y < rh; y++) {
    const py = y + 0.5;
    const nodes = [];
    for (let i = 0, j = nBase - 1; i < nBase; j = i++) {
      const yi = basePts[i][1], yj = basePts[j][1];
      if ((yi < py && yj >= py) || (yj < py && yi >= py)) {
        const xi = basePts[i][0], xj = basePts[j][0];
        nodes.push(xi + ((py - yi) / (yj - yi)) * (xj - xi));
      }
    }
    nodes.sort((a, b) => a - b);
    const row = y * rw;
    for (let k = 0; k + 1 < nodes.length; k += 2) {
      const xStart = Math.max(0, Math.ceil(nodes[k] - 0.5));
      const xEnd = Math.min(rw - 1, Math.floor(nodes[k + 1] - 0.5));
      for (let x = xStart; x <= xEnd; x++) inPoly[row + x] = 1;
    }
  }

  const INF = 1e6;
  const distIn = new Float32Array(rSize);
  const distOut = new Float32Array(rSize);
  for (let y = 0; y < rh; y++) {
    const row = y * rw;
    for (let x = 0; x < rw; x++) {
      const i = row + x;
      const cur = inPoly[i];
      const isBorder =
        (x > 0 && inPoly[i - 1] !== cur) ||
        (y > 0 && inPoly[i - rw] !== cur) ||
        (x + 1 < rw && inPoly[i + 1] !== cur) ||
        (y + 1 < rh && inPoly[i + rw] !== cur);
      if (isBorder) {
        distIn[i] = cur ? 0.5 : INF;
        distOut[i] = cur ? INF : 0.5;
      } else {
        distIn[i] = cur ? INF : 0;
        distOut[i] = cur ? 0 : INF;
      }
    }
  }
  runChamfer2Pass(distIn, rw, rh);
  runChamfer2Pass(distOut, rw, rh);

  const sdf = new Float32Array(rSize);
  let minSdf = 0;
  for (let i = 0; i < rSize; i++) {
    const s = inPoly[i] ? -distIn[i] : distOut[i];
    sdf[i] = s;
    if (s < minSdf) minSdf = s;
  }

  // 4. Chromaticity + Opponent Color + Affinity Map (pure arithmetic, zero Math.tanh!)
  const cRc = new Float32Array(rSize);
  const cGc = new Float32Array(rSize);
  const cBc = new Float32Array(rSize);
  const cA = new Float32Array(rSize);
  const cB = new Float32Array(rSize);
  for (let i = 0; i < rSize; i++) {
    const r = rR[i], g = rG[i], b = rB[i];
    const invS = 1 / (r + g + b + 42);
    cRc[i] = (r + 14) * invS;
    cGc[i] = (g + 14) * invS;
    cBc[i] = (b + 14) * invS;
    cA[i] = (r - g) * 0.5;
    cB[i] = (0.5 * (r + g) - b) * 0.65;
  }

  const extBandMax = Math.max(12, Math.min(20, Math.round(loopSpanRoi * 0.14)));
  const extLum = [], extRc = [], extGc = [], extBc = [], extCA = [], extCB = [];
  for (let i = 0; i < rSize; i += 3) {
    const s = sdf[i];
    if (s >= 4 && s <= extBandMax) {
      extLum.push(rLum[i]);
      extRc.push(cRc[i]); extGc.push(cGc[i]); extBc.push(cBc[i]);
      extCA.push(cA[i]); extCB.push(cB[i]);
    }
  }
  const wLum = quickQuantile(extLum, 0.68) || 120;
  const wRc = quickMedian(extRc) || 0.333;
  const wGc = quickMedian(extGc) || 0.333;
  const wBc = quickMedian(extBc) || 0.333;
  const wCA = quickMedian(extCA);
  const wCB = quickMedian(extCB);

  const dWallArr = new Float32Array(rSize);
  const extNoise = [];
  for (let i = 0; i < rSize; i++) {
    const drc = cRc[i] - wRc, dgc = cGc[i] - wGc, dbc = cBc[i] - wBc;
    const dChrom = Math.sqrt(drc * drc + dgc * dgc + dbc * dbc) * 240;
    const dca = cA[i] - wCA, dcb = cB[i] - wCB;
    const dOpp = Math.sqrt(dca * dca + dcb * dcb) * 0.85;
    const lum = rLum[i];
    let dLum = 0;
    if (lum > wLum + 10) dLum = (lum - wLum - 10) * 0.78;
    else if (lum < wLum * 0.22) dLum = (wLum * 0.22 - lum) * 0.85;
    else dLum = Math.abs(lum - wLum) * (dChrom < 11 ? 0.10 : 0.42);
    const cMax = dChrom > dOpp * 0.7 ? dChrom : dOpp * 0.7;
    const dw = Math.sqrt(cMax * cMax + dLum * dLum);
    dWallArr[i] = dw;
    if ((i & 3) === 0 && sdf[i] >= 5 && sdf[i] <= extBandMax) extNoise.push(dw);
  }
  const wallSpread = Math.max(4.5, quickQuantile(extNoise, 0.80));

  const insideIndices = [];
  const insideDWall = [];
  const coreDepth = Math.max(-13, Math.min(-2.0, minSdf * 0.28));
  for (let i = 0; i < rSize; i++) {
    if (sdf[i] <= -1.5) {
      insideIndices.push(i);
      if (sdf[i] <= coreDepth) insideDWall.push(dWallArr[i]);
    }
  }
  const holdDistinctQ75 = quickQuantile(insideDWall, 0.75);
  const separability = Math.max(0, Math.min(1, (holdDistinctQ75 - wallSpread * 1.35) / (wallSpread * 1.8)));

  const aff = new Float32Array(rSize);
  if (separability > 0.08 && insideIndices.length > 10) {
    const fgThresh = Math.max(wallSpread * 1.25, holdDistinctQ75 * 0.52);
    const fgPixels = [];
    for (let k = 0; k < insideIndices.length; k++) {
      const idx = insideIndices[k];
      if (dWallArr[idx] >= fgThresh || (sdf[idx] <= minSdf * 0.55 && dWallArr[idx] >= wallSpread * 0.95)) {
        fgPixels.push(idx);
      }
    }
    if (fgPixels.length >= 8) {
      fgPixels.sort((a, b) => rLum[a] - rLum[b]);
      const protos = new Array(3);
      const qBounds = [[0.05, 0.35], [0.35, 0.68], [0.68, 0.96]];
      for (let pi = 0; pi < 3; pi++) {
        const s0 = (fgPixels.length * qBounds[pi][0]) | 0;
        const s1 = Math.max(s0 + 1, (fgPixels.length * qBounds[pi][1]) | 0);
        const step = Math.max(1, ((s1 - s0) / 100) | 0);
        const lA = [], rcA = [], gcA = [], bcA = [], caA = [], cbA = [];
        for (let k = s0; k < s1; k += step) {
          const p = fgPixels[k];
          lA.push(rLum[p]); rcA.push(cRc[p]); gcA.push(cGc[p]); bcA.push(cBc[p]); caA.push(cA[p]); cbA.push(cB[p]);
        }
        const rc = quickMedian(rcA), gc = quickMedian(gcA), bc = quickMedian(bcA);
        const vx = 0.342 - rc, vy = 0.342 - gc, vz = 0.316 - bc;
        protos[pi] = {
          lum: quickMedian(lA), rc, gc, bc,
          ca: quickMedian(caA), cb: quickMedian(cbA),
          vx, vy, vz, vLen2: vx * vx + vy * vy + vz * vz
        };
      }
      const invDenom = 1 / Math.max(8, wallSpread * 1.15);

      for (let i = 0; i < rSize; i++) {
        const prc = cRc[i], pgc = cGc[i], pbc = cBc[i];
        const pca = cA[i], pcb = cB[i], plum = rLum[i];
        const canBeChalked = plum > wLum + 3.5;
        let dHold = 1e9;

        for (let p = 0; p < 3; p++) {
          const pr = protos[p];
          const drc = prc - pr.rc, dgc = pgc - pr.gc, dbc = pbc - pr.bc;
          let dc = Math.sqrt(drc * drc + dgc * dgc + dbc * dbc) * 230;

          if (canBeChalked && pr.vLen2 > 1e-5) {
            let mix = (drc * pr.vx + dgc * pr.vy + dbc * pr.vz) / pr.vLen2;
            if (mix > 0) {
              if (mix > 0.74) mix = 0.74;
              const ex = drc - pr.vx * mix, ey = dgc - pr.vy * mix, ez = dbc - pr.vz * mix;
              const dcChalk = Math.sqrt(ex * ex + ey * ey + ez * ez) * 225 + mix * 4.5;
              if (dcChalk < dc) dc = dcChalk;
            }
          }

          const dca = pca - pr.ca, dcb = pcb - pr.cb;
          const do2 = Math.sqrt(dca * dca + dcb * dcb) * (canBeChalked ? 0.38 : 0.75);
          const dl = Math.abs(plum - pr.lum) * (canBeChalked && plum > pr.lum ? 0.14 : 0.28);
          const cMax = dc > do2 ? dc : do2;
          const d = Math.sqrt(cMax * cMax + dl * dl);
          if (d < dHold) dHold = d;
        }

        const x = (dWallArr[i] - dHold) * invDenom;
        // Fast smooth algebraic sigmoid x / sqrt(1 + x^2) in [-1, 1] (zero C++ Math.tanh calls!)
        aff[i] = (x / Math.sqrt(1 + x * x)) * separability;
      }
    }
  }

  const maxInRoi = Math.max(10, Math.min(48, Math.round(loopSpanRoi * 0.28)));
  const maxOutRoi = Math.max(6, Math.min(18, Math.round(loopSpanRoi * 0.095)));

  const peri1 = polyPerimLocal(basePts);
  let loop1 = resampleClosedLoopFast(basePts, Math.max(3.0, Math.min(6.8, peri1 / 74)));
  if (signedPolyAreaLocal(loop1) < 0) loop1.reverse();

  let snapped1 = solveCyclicViterbiLoop(
    loop1, rw, rh, maxInRoi, maxOutRoi, 1.5, 3.6, true,
    separability > 0.35 ? 0.12 : 0.16,
    separability > 0.35 ? 0.22 : 0.28,
    1.15, 0.45,
    separability, sdf, aff, rLum, cRc, cGc, cBc, cA, cB
  );
  snapped1 = taubinSmoothPasses(snapped1, 2);

  const peri2 = polyPerimLocal(snapped1);
  let loop2 = resampleClosedLoopFast(snapped1, Math.max(2.4, Math.min(5.0, peri2 / 90)));
  if (signedPolyAreaLocal(loop2) < 0) loop2.reverse();

  let snapped2 = solveCyclicViterbiLoop(
    loop2, rw, rh, 6, 6, 1.0, 2.3, false,
    0.18, 0.24,
    1.65, 0.65,
    separability, sdf, aff, rLum, cRc, cGc, cBc, cA, cB
  );
  snapped2 = taubinSmoothPasses(snapped2, 1);

  if (wasReversed) snapped2.reverse();

  const finalPts = new Array(snapped2.length);
  for (let i = 0; i < snapped2.length; i++) {
    finalPts[i] = [
      Math.max(0, Math.min(w, sx0 + snapped2[i][0] * invScaleX)),
      Math.max(0, Math.min(h, sy0 + snapped2[i][1] * invScaleY))
    ];
  }
  return finalPts;
}


/**
 * Convert manual user stroke (1-finger freehand lasso OR multi-tap polygon points)
 * into clean normalized { contour, controlPoints } matching the active shapeMode.
 * Supports optional magnetic edge-snapping via snapOpts = { enabled, data, width, height, radiusPx }.
 */
function buildManualHoldContour(rawNormPoints, shapeMode, refW, refH, isFreehand, snapOpts) {
  const emptyRes = { contour: [], controlPoints: [] };
  if (!Array.isArray(rawNormPoints) || rawNormPoints.length < 3) return emptyRes;

  const hasSnap = Boolean(
    snapOpts &&
    snapOpts.enabled !== false &&
    snapOpts.data &&
    snapOpts.width > 0 &&
    snapOpts.height > 0
  );
  const w = hasSnap ? snapOpts.width : (refW > 0 ? refW : 780);
  const h = hasSnap ? snapOpts.height : (refH > 0 ? refH : 780);
  const mode = shapeMode || 'smooth';

  // Convert to pixel coordinates & deduplicate ultra-close samples
  const localPts = [];
  for (let i = 0; i < rawNormPoints.length; i++) {
    const p = rawNormPoints[i];
    if (!p || typeof p[0] !== 'number' || typeof p[1] !== 'number') continue;
    const lx = Math.max(0, Math.min(w, p[0] * w));
    const ly = Math.max(0, Math.min(h, p[1] * h));
    if (localPts.length === 0) {
      localPts.push([lx, ly]);
    } else {
      const prev = localPts[localPts.length - 1];
      if (Math.hypot(lx - prev[0], ly - prev[1]) >= (isFreehand ? 1.2 : 0.5)) {
        localPts.push([lx, ly]);
      }
    }
  }

  // Trim redundant closing tail point if it overlaps start point
  while (
    localPts.length > 3 &&
    Math.hypot(
      localPts[localPts.length - 1][0] - localPts[0][0],
      localPts[localPts.length - 1][1] - localPts[0][1]
    ) < (isFreehand ? 3.5 : 1.0)
  ) {
    localPts.pop();
  }

  if (localPts.length < 3 || polygonArea(localPts) < 2.0) {
    return emptyRes;
  }

  let controlLocal;
  let finalLocal;

  if (isFreehand) {
    let working = taubinDenoiseClosed(localPts);
    if (hasSnap) {
      working = snapLocalLoopToEdges(working, snapOpts.data, w, h);
    }
    const peri = polygonPerimeter(working);
    if (mode === 'triangle') {
      controlLocal = reduceToTriangle(convexHull(working));
      finalLocal = controlLocal;
    } else if (mode === 'polygon') {
      controlLocal = simplifyClosedRDP(working, Math.max(1.8, peri * 0.014));
      finalLocal = controlLocal;
    } else {
      controlLocal = simplifyClosedRDP(working, Math.max(1.3, peri * 0.0085));
      finalLocal = catmullRomClosed(controlLocal, 3);
    }
  } else {
    // Multi-tap points: in 'smooth' mode with magnetic snap, subdivide & snap to curved hold rim!
    if (hasSnap && mode === 'smooth') {
      let working = snapLocalLoopToEdges(localPts, snapOpts.data, w, h);
      const peri = polygonPerimeter(working);
      controlLocal = simplifyClosedRDP(working, Math.max(1.4, peri * 0.01));
      finalLocal = catmullRomClosed(controlLocal, 3);
    } else if (mode === 'triangle') {
      controlLocal = localPts.length <= 3 ? localPts.slice() : reduceToTriangle(convexHull(localPts));
      finalLocal = controlLocal;
    } else if (mode === 'polygon') {
      controlLocal = localPts.slice();
      finalLocal = controlLocal;
    } else {
      controlLocal = localPts.slice();
      finalLocal = catmullRomClosed(controlLocal, 4);
    }
  }

  if (!finalLocal || finalLocal.length < 3 || polygonArea(finalLocal) < 1.5) {
    return emptyRes;
  }

  const toNorm = (pts) => pts.map(([lx, ly]) => [
    Number(Math.max(0, Math.min(1, lx / w)).toFixed(5)),
    Number(Math.max(0, Math.min(1, ly / h)).toFixed(5))
  ]);

  return {
    contour: toNorm(finalLocal),
    controlPoints: toNorm(controlLocal)
  };
}

/**
 * Shared 1:1 renderer for both live preview and exported JPG.
 * - Uses outer-aligned rim + tight dual-layer halo so holds pop conspicuously against bright
 *   (86%) natural backgrounds while leaving 100% of the hold's interior rock silhouette uncovered.
 * - Sorts holds back-to-front by descending area so inner holds bolted onto large volumes
 *   keep their un-dimmed fill, outer glow, and crisp outline without being overwritten.
 * - Preserves user's strokeColor even when glowIntensity === 0%.
 * - Scales shadowBlur by pixelScale (dpr * viewScale) so Retina preview matches exported JPG 1:1.
 */
function renderHighlightedScene(ctx, img, width, height, holds, settings, uiOpts) {
  const cfg = settings || {};
  const bgBrightness = typeof cfg.bgBrightness === 'number' ? cfg.bgBrightness : VISUAL_PRESET.bgBrightness;
  const strokeColor = cfg.strokeColor || '#7ef775';
  const strokeWidth = typeof cfg.strokeWidth === 'number' ? cfg.strokeWidth : VISUAL_PRESET.strokeWidth;
  const glowIntensity = typeof cfg.glowIntensity === 'number' ? cfg.glowIntensity : VISUAL_PRESET.glowIntensity;
  const opts = uiOpts || {};
  const pixelScale = typeof opts.pixelScale === 'number' && opts.pixelScale > 0 ? opts.pixelScale : 1;
  const viewScale = typeof opts.viewScale === 'number' && opts.viewScale > 0 ? opts.viewScale : 1;

  // Scale stroke linearly relative to logical image width (reference 1000px) so preview & export match 1:1
  const unit = width / 1000;
  const sw = Math.max(0.25, strokeWidth * unit * 0.85);
  const gi = Math.max(0, glowIntensity);

  ctx.clearRect(0, 0, width, height);

  // 1. Original image + subtle contrast veil (keeps overall wall bright & natural, never gloomy)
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

    // Sort back-to-front by descending area so volumes render behind inner bolted holds
    const validHolds = holds
      .filter((h) => h && h.contour && h.contour.length >= 3)
      .map((h, idx) => ({ hold: h, area: polygonArea(h.contour), idx }))
      .sort((a, b) => (b.area !== a.area ? b.area - a.area : a.idx - b.idx));

    for (const { hold } of validHolds) {
      const isSuppressingGlow =
        opts.suppressSelectedGlow &&
        opts.selectedHold &&
        hold.id === opts.selectedHold.id;
      const holdGi = isSuppressingGlow ? 0 : gi;

      // 2a. Outer-only outline (+ optional outer glow when glowIntensity > 0).
      // Drawn BEFORE per-hold interior clip so 0px of thick paint encroaches into the hold's true shape!
      ctx.save();
      drawPath(hold.contour);
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';

      if (holdGi > 0.01) {
        const glowRadius = (2.4 * unit + sw * 0.85) * (1.1 + 7.4 * holdGi);
        // Outer luminous aura whose spread scales smoothly with 发光宽度 (glowPct)
        ctx.strokeStyle = strokeColor;
        ctx.shadowColor = strokeColor;
        ctx.shadowBlur = Math.min(320, glowRadius * pixelScale);
        ctx.lineWidth = sw * 1.9;
        ctx.globalAlpha = Math.min(1, 0.48 + 0.52 * holdGi);
        ctx.stroke();

        // Tight mid glow transition
        ctx.shadowBlur = Math.min(320, glowRadius * 0.36 * pixelScale);
        ctx.lineWidth = sw * 1.76;
        ctx.globalAlpha = Math.min(1, 0.72 + 0.28 * holdGi);
        ctx.stroke();
      }

      // Solid vivid colored outer band (outer half = 0.88 * sw stays outside; inner half is clipped away next)
      ctx.shadowBlur = 0;
      ctx.strokeStyle = strokeColor;
      ctx.globalAlpha = 1;
      ctx.lineWidth = sw * 1.76;
      ctx.stroke();

      // Subtle bright rim highlight only when glow effect is turned on
      if (holdGi >= 0.12) {
        ctx.strokeStyle = '#f6fff8';
        ctx.globalAlpha = Math.min(0.8, 0.22 + 0.55 * holdGi);
        ctx.lineWidth = sw * 0.64;
        ctx.stroke();
      }
      ctx.restore();

      // 2b. Crisp un-dimmed original hold pixels clipped inside hold.contour (100% preserves hold shape!)
      ctx.save();
      drawPath(hold.contour);
      ctx.clip();
      ctx.drawImage(img, 0, 0, width, height);
      ctx.restore();

      // 2c. Sub-pixel anti-alias edge seal on clip boundary (zero inward shape bloat)
      ctx.save();
      drawPath(hold.contour);
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.shadowBlur = 0;
      ctx.strokeStyle = strokeColor;
      ctx.globalAlpha = 0.96;
      ctx.lineWidth = Math.max(0.35, sw * 0.24);
      ctx.stroke();
      ctx.restore();
    }
  }

  // 3. Optional UI overlays (only drawn on preview, scaled inversely with viewScale so handles stay crisp up to 12x zoom)
  const uiScale = 1 / viewScale;
  if (opts.manualDraft && Array.isArray(opts.manualDraft.points) && opts.manualDraft.points.length > 0) {
    const dPts = opts.manualDraft.points;
    const isFreehand = Boolean(opts.manualDraft.isFreehand);
    const lineW = Math.max(1.8, 6.5 * unit) * uiScale;

    if (dPts.length >= 2) {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(dPts[0][0] * width, dPts[0][1] * height);
      for (let i = 1; i < dPts.length; i++) {
        ctx.lineTo(dPts[i][0] * width, dPts[i][1] * height);
      }
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.65)';
      ctx.lineWidth = lineW * 1.65;
      ctx.stroke();

      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = lineW;
      ctx.stroke();
      ctx.restore();
    }

    // Preview closing chord when >= 3 points exist
    if (dPts.length >= 3) {
      ctx.save();
      if (typeof ctx.setLineDash === 'function') {
        ctx.setLineDash([Math.max(4, 12 * unit) * uiScale, Math.max(3, 9 * unit) * uiScale]);
      }
      ctx.beginPath();
      ctx.moveTo(dPts[dPts.length - 1][0] * width, dPts[dPts.length - 1][1] * height);
      ctx.lineTo(dPts[0][0] * width, dPts[0][1] * height);
      ctx.strokeStyle = strokeColor;
      ctx.globalAlpha = 0.72;
      ctx.lineWidth = lineW * 0.8;
      ctx.stroke();
      ctx.restore();
    }

    // Anchor dots for point-by-point manual polygon mode (highlight start point green when >=3 points to signal tap-to-close)
    if (!isFreehand) {
      const dotR = Math.max(4, 7 * unit) * uiScale;
      const dotLw = Math.max(1.2, 2 * unit) * uiScale;
      for (let i = dPts.length - 1; i >= 0; i--) {
        const [nx, ny] = dPts[i];
        const isClosableStart = i === 0 && dPts.length >= 3;
        ctx.beginPath();
        ctx.arc(nx * width, ny * height, isClosableStart ? dotR * 1.4 : dotR, 0, Math.PI * 2);
        ctx.fillStyle = isClosableStart ? '#22c55e' : '#ffffff';
        ctx.fill();
        ctx.lineWidth = dotLw;
        ctx.strokeStyle = isClosableStart ? '#ffffff' : '#0D9488';
        ctx.stroke();
      }
    }
  } else if (opts.selectedHold && opts.mode === 'refine') {
    const r = Math.max(4.5, 7.5 * unit) * uiScale;
    const lw = Math.max(1.2, 2 * unit) * uiScale;
    for (const [nx, ny] of opts.selectedHold.posPoints || []) {
      ctx.beginPath();
      ctx.arc(nx * width, ny * height, r, 0, Math.PI * 2);
      ctx.fillStyle = '#48f26a';
      ctx.fill();
      ctx.lineWidth = lw;
      ctx.strokeStyle = '#0f2414';
      ctx.stroke();
    }
    for (const [nx, ny] of opts.selectedHold.negPoints || []) {
      ctx.beginPath();
      ctx.arc(nx * width, ny * height, r, 0, Math.PI * 2);
      ctx.fillStyle = '#ff5b5b';
      ctx.fill();
      ctx.lineWidth = lw;
      ctx.strokeStyle = '#2d0c0c';
      ctx.stroke();
    }
  } else if (opts.selectedHold && opts.mode === 'vertex') {
    const vr = Math.max(4.5, 7 * unit) * uiScale;
    const lw = Math.max(1.2, 2 * unit) * uiScale;
    const handles =
      opts.selectedHold.shapeMode === 'smooth' &&
      opts.selectedHold.controlPoints &&
      opts.selectedHold.controlPoints.length >= 3
        ? opts.selectedHold.controlPoints
        : (opts.selectedHold.contour || []);
    for (const [nx, ny] of handles) {
      ctx.beginPath();
      ctx.arc(nx * width, ny * height, vr, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.lineWidth = lw;
      ctx.strokeStyle = '#0D9488';
      ctx.stroke();
    }
  }
}

module.exports = {
  VISUAL_PRESET,
  estimateGlobalWall,
  segmentHoldFromPixels,
  segmentHoldDetailed,
  buildManualHoldContour,
  catmullRomClosedNormalized,
  chaikinSmoothNormalized,
  polygonArea,
  polygonIoU,
  renderHighlightedScene,
  pointInPoly
};
