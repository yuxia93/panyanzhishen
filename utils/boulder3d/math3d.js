/**
 * 零分配高性能 3D 数学与逆运动学 (IK) 工具库
 * 所有矩阵与向量在渲染循环中复用 Float32Array，避免每帧 GC 抖动
 */

function createMat4() {
  const out = new Float32Array(16);
  out[0] = 1;
  out[5] = 1;
  out[10] = 1;
  out[15] = 1;
  return out;
}

function identityMat4(out) {
  out.fill(0);
  out[0] = 1;
  out[5] = 1;
  out[10] = 1;
  out[15] = 1;
  return out;
}

function perspectiveMat4(out, fovyRad, aspect, near, far) {
  const f = 1.0 / Math.tan(fovyRad * 0.5);
  const nf = 1.0 / (near - far);
  out.fill(0);
  out[0] = f / aspect;
  out[5] = f;
  out[10] = (far + near) * nf;
  out[11] = -1;
  out[14] = 2 * far * near * nf;
  return out;
}

function lookAtMat4(out, eyeX, eyeY, eyeZ, centerX, centerY, centerZ, upX, upY, upZ) {
  let z0 = eyeX - centerX;
  let z1 = eyeY - centerY;
  let z2 = eyeZ - centerZ;
  let len = Math.hypot(z0, z1, z2);
  if (len < 1e-6) {
    return identityMat4(out);
  }
  len = 1 / len;
  z0 *= len;
  z1 *= len;
  z2 *= len;

  let x0 = upY * z2 - upZ * z1;
  let x1 = upZ * z0 - upX * z2;
  let x2 = upX * z1 - upY * z0;
  len = Math.hypot(x0, x1, x2);
  if (len < 1e-6) {
    x0 = 1; x1 = 0; x2 = 0;
  } else {
    len = 1 / len;
    x0 *= len; x1 *= len; x2 *= len;
  }

  let y0 = z1 * x2 - z2 * x1;
  let y1 = z2 * x0 - z0 * x2;
  let y2 = z0 * x1 - z1 * x0;
  len = Math.hypot(y0, y1, y2);
  if (len > 1e-6) {
    len = 1 / len;
    y0 *= len; y1 *= len; y2 *= len;
  }

  out[0] = x0; out[1] = y0; out[2] = z0; out[3] = 0;
  out[4] = x1; out[5] = y1; out[6] = z1; out[7] = 0;
  out[8] = x2; out[9] = y2; out[10] = z2; out[11] = 0;
  out[12] = -(x0 * eyeX + x1 * eyeY + x2 * eyeZ);
  out[13] = -(y0 * eyeX + y1 * eyeY + y2 * eyeZ);
  out[14] = -(z0 * eyeX + z1 * eyeY + z2 * eyeZ);
  out[15] = 1;
  return out;
}

function multiplyMat4(out, a, b) {
  const a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
  const a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
  const a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
  const a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];

  let b0 = b[0], b1 = b[1], b2 = b[2], b3 = b[3];
  out[0] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
  out[1] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
  out[2] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
  out[3] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;

  b0 = b[4]; b1 = b[5]; b2 = b[6]; b3 = b[7];
  out[4] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
  out[5] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
  out[6] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
  out[7] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;

  b0 = b[8]; b1 = b[9]; b2 = b[10]; b3 = b[11];
  out[8] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
  out[9] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
  out[10] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
  out[11] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;

  b0 = b[12]; b1 = b[13]; b2 = b[14]; b3 = b[15];
  out[12] = b0 * a00 + b1 * a10 + b2 * a20 + b3 * a30;
  out[13] = b0 * a01 + b1 * a11 + b2 * a21 + b3 * a31;
  out[14] = b0 * a02 + b1 * a12 + b2 * a22 + b3 * a32;
  out[15] = b0 * a03 + b1 * a13 + b2 * a23 + b3 * a33;
  return out;
}

function invertMat4(out, a) {
  const a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
  const a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
  const a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
  const a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];

  const b00 = a00 * a11 - a01 * a10;
  const b01 = a00 * a12 - a02 * a10;
  const b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11;
  const b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30;
  const b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31;
  const b10 = a21 * a33 - a23 * a31;
  const b11 = a22 * a33 - a23 * a32;

  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!det) return null;
  det = 1.0 / det;

  out[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det;
  out[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
  out[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det;
  out[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
  out[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det;
  out[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
  out[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det;
  out[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
  out[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det;
  out[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
  out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det;
  out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
  out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det;
  out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
  out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det;
  out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
  return out;
}

/**
 * 构建贴合岩壁法线与旋转角的支点局部坐标系变换矩阵
 * 支点网格本地 +Z 朝向岩壁外侧(法线方向)，+Y 朝向支点正上方(旋转角 0 时)
 */
function composeHoldMatrix(out, px, py, pz, nx, ny, nz, rollRad, sx, sy, sz) {
  let z0 = nx, z1 = ny, z2 = nz;
  let len = Math.hypot(z0, z1, z2) || 1;
  z0 /= len; z1 /= len; z2 /= len;

  // 参考上方向
  let upX = 0, upY = 1, upZ = 0;
  if (Math.abs(z1) > 0.96) {
    upX = 0; upY = 0; upZ = 1;
  }

  // 基础右向量 X = up × Z
  let bx0 = upY * z2 - upZ * z1;
  let bx1 = upZ * z0 - upX * z2;
  let bx2 = upX * z1 - upY * z0;
  len = Math.hypot(bx0, bx1, bx2) || 1;
  bx0 /= len; bx1 /= len; bx2 /= len;

  // 基础正上向量 Y = Z × X
  const by0 = z1 * bx2 - z2 * bx1;
  const by1 = z2 * bx0 - z0 * bx2;
  const by2 = z0 * bx1 - z1 * bx0;

  // 绕法线 Z 旋转 rollRad
  const c = Math.cos(rollRad);
  const s = Math.sin(rollRad);
  const x0 = bx0 * c + by0 * s;
  const x1 = bx1 * c + by1 * s;
  const x2 = bx2 * c + by2 * s;

  const y0 = -bx0 * s + by0 * c;
  const y1 = -bx1 * s + by1 * c;
  const y2 = -bx2 * s + by2 * c;

  out[0] = x0 * sx; out[1] = x1 * sx; out[2] = x2 * sx; out[3] = 0;
  out[4] = y0 * sy; out[5] = y1 * sy; out[6] = y2 * sy; out[7] = 0;
  out[8] = z0 * sz; out[9] = z1 * sz; out[10] = z2 * sz; out[11] = 0;
  out[12] = px;     out[13] = py;     out[14] = pz;     out[15] = 1;
  return out;
}

/**
 * 构建连接两点 A -> B 的胶囊/圆柱骨骼矩阵（网格本地沿 +Y 从 0 到 1）
 */
function composeBoneMatrix(out, ax, ay, az, bx, by, bz, radiusX, radiusZ) {
  const dx = bx - ax;
  const dy = by - ay;
  const dz = bz - az;
  const boneLen = Math.hypot(dx, dy, dz);
  if (boneLen < 1e-5) {
    return composeTranslationScale(out, ax, ay, az, radiusX, 0.001, radiusZ);
  }
  const y0 = dx / boneLen;
  const y1 = dy / boneLen;
  const y2 = dz / boneLen;

  let refX = 0, refY = 0, refZ = 1;
  if (Math.abs(y2) > 0.94) {
    refX = 1; refY = 0; refZ = 0;
  }

  let x0 = y1 * refZ - y2 * refY;
  let x1 = y2 * refX - y0 * refZ;
  let x2 = y0 * refY - y1 * refX;
  const lx = Math.hypot(x0, x1, x2) || 1;
  x0 /= lx; x1 /= lx; x2 /= lx;

  const z0 = x1 * y2 - x2 * y1;
  const z1 = x2 * y0 - x0 * y2;
  const z2 = x0 * y1 - x1 * y0;

  out[0] = x0 * radiusX; out[1] = x1 * radiusX; out[2] = x2 * radiusX; out[3] = 0;
  out[4] = y0 * boneLen; out[5] = y1 * boneLen; out[6] = y2 * boneLen; out[7] = 0;
  out[8] = z0 * radiusZ; out[9] = z1 * radiusZ; out[10] = z2 * radiusZ; out[11] = 0;
  out[12] = ax;          out[13] = ay;          out[14] = az;          out[15] = 1;
  return out;
}

function composeTranslationScale(out, tx, ty, tz, sx, sy, sz) {
  out.fill(0);
  out[0] = sx;
  out[5] = sy;
  out[10] = sz;
  out[12] = tx;
  out[13] = ty;
  out[14] = tz;
  out[15] = 1;
  return out;
}

function transformPointMat4(outVec3, m, x, y, z) {
  outVec3[0] = m[0] * x + m[4] * y + m[8] * z + m[12];
  outVec3[1] = m[1] * x + m[5] * y + m[9] * z + m[13];
  outVec3[2] = m[2] * x + m[6] * y + m[10] * z + m[14];
  return outVec3;
}

function transformDirMat4(outVec3, m, x, y, z) {
  const rx = m[0] * x + m[4] * y + m[8] * z;
  const ry = m[1] * x + m[5] * y + m[9] * z;
  const rz = m[2] * x + m[6] * y + m[10] * z;
  const l = Math.hypot(rx, ry, rz) || 1;
  outVec3[0] = rx / l;
  outVec3[1] = ry / l;
  outVec3[2] = rz / l;
  return outVec3;
}

/**
 * 屏幕触点反投影为 3D 射线（零分配写入 rayOrigin / rayDir）
 */
function screenToRay(rayOrigin, rayDir, invVP, screenX, screenY, viewW, viewH) {
  const ndcX = (screenX / viewW) * 2 - 1;
  const ndcY = 1 - (screenY / viewH) * 2;

  // near point (z = -1)
  let nx = invVP[0] * ndcX + invVP[4] * ndcY - invVP[8] + invVP[12];
  let ny = invVP[1] * ndcX + invVP[5] * ndcY - invVP[9] + invVP[13];
  let nz = invVP[2] * ndcX + invVP[6] * ndcY - invVP[10] + invVP[14];
  const nw = invVP[3] * ndcX + invVP[7] * ndcY - invVP[11] + invVP[15] || 1;
  nx /= nw; ny /= nw; nz /= nw;

  // far point (z = +1)
  let fx = invVP[0] * ndcX + invVP[4] * ndcY + invVP[8] + invVP[12];
  let fy = invVP[1] * ndcX + invVP[5] * ndcY + invVP[9] + invVP[13];
  let fz = invVP[2] * ndcX + invVP[6] * ndcY + invVP[10] + invVP[14];
  const fw = invVP[3] * ndcX + invVP[7] * ndcY + invVP[11] + invVP[15] || 1;
  fx /= fw; fy /= fw; fz /= fw;

  rayOrigin[0] = nx;
  rayOrigin[1] = ny;
  rayOrigin[2] = nz;

  let dx = fx - nx;
  let dy = fy - ny;
  let dz = fz - nz;
  const len = Math.hypot(dx, dy, dz) || 1;
  rayDir[0] = dx / len;
  rayDir[1] = dy / len;
  rayDir[2] = dz / len;
}

/**
 * 射线与球体相交检测，返回最近正距离 t（未命中返回 -1）
 */
function intersectRaySphere(rayOrigin, rayDir, cx, cy, cz, radius) {
  const ocX = rayOrigin[0] - cx;
  const ocY = rayOrigin[1] - cy;
  const ocZ = rayOrigin[2] - cz;
  const b = ocX * rayDir[0] + ocY * rayDir[1] + ocZ * rayDir[2];
  const c = ocX * ocX + ocY * ocY + ocZ * ocZ - radius * radius;
  const disc = b * b - c;
  if (disc < 0) return -1;
  const t = -b - Math.sqrt(disc);
  return t >= 0 ? t : -1;
}

/**
 * 解析式双骨骼 3D 逆运动学 (Two-Bone Analytical IK)
 * 输入根关节 root(肩/髋)、目标点 target(手/脚)、极向量 poleDir(肘/膝朝向偏好) 与上下节骨长 L1, L2
 * 输出中间关节 midOut(肘/膝) 与实际末端 endOut
 */
function solveTwoBoneIK(midOut, endOut, rootX, rootY, rootZ, targetX, targetY, targetZ, poleX, poleY, poleZ, len1, len2) {
  let dx = targetX - rootX;
  let dy = targetY - rootY;
  let dz = targetZ - rootZ;
  let dist = Math.hypot(dx, dy, dz);
  const maxReach = (len1 + len2) * 0.996;
  const minReach = Math.abs(len1 - len2) + 0.03;

  if (dist < 1e-5) {
    dx = 0; dy = 1; dz = 0; dist = 0.05;
  }

  const dirX = dx / dist;
  const dirY = dy / dist;
  const dirZ = dz / dist;

  const clampedDist = Math.max(minReach, Math.min(maxReach, dist));
  endOut[0] = rootX + dirX * clampedDist;
  endOut[1] = rootY + dirY * clampedDist;
  endOut[2] = rootZ + dirZ * clampedDist;

  // 余弦定理求肩/髋张角
  const cosA = Math.max(-1, Math.min(1, (len1 * len1 + clampedDist * clampedDist - len2 * len2) / (2 * len1 * clampedDist)));
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));

  // 将极向量投影到垂直于 dir 的平面上
  const dot = poleX * dirX + poleY * dirY + poleZ * dirZ;
  let bx = poleX - dot * dirX;
  let by = poleY - dot * dirY;
  let bz = poleZ - dot * dirZ;
  let bLen = Math.hypot(bx, by, bz);
  if (bLen < 1e-4) {
    // 退化兜底
    bx = -dirZ; by = 0; bz = dirX;
    bLen = Math.hypot(bx, by, bz) || 1;
  }
  bx /= bLen; by /= bLen; bz /= bLen;

  midOut[0] = rootX + (dirX * cosA + bx * sinA) * len1;
  midOut[1] = rootY + (dirY * cosA + by * sinA) * len1;
  midOut[2] = rootZ + (dirZ * cosA + bz * sinA) * len1;
}

function projectWorldToScreen(outScreen, vpMat, wx, wy, wz, viewW, viewH) {
  const cx = vpMat[0] * wx + vpMat[4] * wy + vpMat[8] * wz + vpMat[12];
  const cy = vpMat[1] * wx + vpMat[5] * wy + vpMat[9] * wz + vpMat[13];
  const cz = vpMat[2] * wx + vpMat[6] * wy + vpMat[10] * wz + vpMat[14];
  const cw = vpMat[3] * wx + vpMat[7] * wy + vpMat[11] * wz + vpMat[15];
  if (cw <= 0.01) {
    outScreen[2] = -1;
    return outScreen;
  }
  const ndcX = cx / cw;
  const ndcY = cy / cw;
  outScreen[0] = (ndcX * 0.5 + 0.5) * viewW;
  outScreen[1] = (0.5 - ndcY * 0.5) * viewH;
  outScreen[2] = cz / cw;
  return outScreen;
}

module.exports = {
  createMat4,
  identityMat4,
  perspectiveMat4,
  lookAtMat4,
  multiplyMat4,
  invertMat4,
  composeHoldMatrix,
  composeBoneMatrix,
  composeTranslationScale,
  transformPointMat4,
  transformDirMat4,
  screenToRay,
  intersectRaySphere,
  solveTwoBoneIK,
  projectWorldToScreen
};
