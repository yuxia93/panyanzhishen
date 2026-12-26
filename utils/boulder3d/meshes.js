/**
 * 程序化精细 3D 网格生成器
 * - 6 种真实攀岩支点雕塑网格（大窝点 Jug、切边扣点 Crimp、漫坡点 Sloper、捏点 Pinch、指洞点 Pocket、脚点 Foothold）
 *   包含解析曲面法线、内六角螺丝沉孔、Dual-Tex 双质感分区与镁粉磨损权重
 * - 多角度立体抱石岩壁、三角棱体 Volume 与厚抱石海绵垫
 * - 攀岩者人体骨骼胶囊、球体与战术圆环原语
 */

/**
 * 极坐标参数化支点曲面求值器
 * u = r ∈ [0, 1] (从中心到贴墙底座边缘)
 * v = theta ∈ [0, 2π) (极角，π/2 为支点正上方，0 为右侧，π 为左侧，3π/2 为正下方)
 * 返回 [x, y, z, chalk, detailMask]
 */
function evalHoldSurface(type, r, theta) {
  const cosT = Math.cos(theta);
  const sinT = Math.sin(theta);

  // 基础径向包络：r=1 处贴合岩壁 z=0
  const rimFalloff = Math.max(0, 1 - r * r);
  const smoothDome = Math.pow(rimFalloff, 0.62);

  let x = r * cosT;
  let y = r * sinT;
  let z = 0;
  let chalk = 0;
  let detailMask = 0.15; // 默认砂岩磨砂颗粒面

  if (type === 'jug') {
    // 肾形大窝点：上方外凸且带内凹深抠窝，中间偏下带内六角沉孔
    const kidneyWarp = 1 + 0.22 * cosT * cosT - 0.14 * sinT;
    x = r * cosT * 1.24 * kidneyWarp;
    y = r * sinT * 0.92;

    // 主体饱满隆起
    z = 0.78 * Math.pow(Math.max(0, 1 - Math.pow(r, 2.3)), 0.58);

    // 上沿正抓深窝 (y > 0.15, r 介于 0.28~0.76 形成反扣窝口)
    const upperFactor = Math.max(0, sinT);
    const lipRidge = Math.exp(-Math.pow((r - 0.56) / 0.22, 2)) * upperFactor;
    const pocketDip = Math.exp(-Math.pow((r - 0.74) / 0.14, 2)) * Math.pow(upperFactor, 1.6);
    z += 0.28 * lipRidge - 0.24 * pocketDip;
    // 上沿略微向上兜起形成正抓唇口
    y -= 0.11 * pocketDip;

    // 中心螺丝沉孔 (r < 0.17)
    if (r < 0.18) {
      const boltT = 1 - r / 0.18;
      z -= 0.28 * boltT * boltT;
      if (r < 0.12) detailMask = -1.0;
    }

    // 镁粉集中在上沿抓握唇口与两侧副抓位
    chalk = Math.min(1, 0.95 * lipRidge + 0.35 * Math.exp(-Math.pow((r - 0.58) / 0.25, 2)) * Math.abs(cosT));
  } else if (type === 'crimp') {
    // 现代竞赛级 Dual-Tex 切边小扣点：上方平直锐利砂岩扣边，下方镜面斜盾面
    x = r * cosT * 1.32;
    y = r * sinT * 0.76;

    // 梯形断面平台
    const plateau = Math.min(1, (1 - r) * 2.4);
    z = 0.46 * Math.pow(Math.max(0, plateau), 0.72);

    // 上沿形成清晰正扣切边 (Incut Rail)
    const topEdge = Math.max(0, sinT) * Math.exp(-Math.pow((r - 0.58) / 0.22, 2));
    z += 0.16 * topEdge;

    // 下半部为光滑 Dual-Tex 镜面防踩面，仅上沿抓扣区为粗糙砂岩面
    if (sinT < 0.18 && r > 0.16) {
      detailMask = 0.88;
    }

    // 沉孔位于偏下方镜面区
    const bx = x;
    const by = y + 0.14;
    const bDist = Math.hypot(bx, by);
    if (bDist < 0.15) {
      const bt = 1 - bDist / 0.15;
      z -= 0.18 * bt;
      if (bDist < 0.1) detailMask = -1.0;
    }

    chalk = Math.min(1, 0.96 * Math.max(0, sinT - 0.1) * Math.exp(-Math.pow((r - 0.56) / 0.26, 2)));
  } else if (type === 'sloper') {
    // 大漫坡包子点：无锐利边沿，有机不对称圆润球冠 + 轻微多面体棱感
    const organic = 1 + 0.08 * Math.cos(3 * theta + 0.6) + 0.05 * Math.sin(2 * theta);
    x = r * cosT * 1.28 * organic;
    y = r * sinT * 1.18 * organic;

    // 饱满浑圆坡面，最高点略偏下以形成真实漫坡摩擦角
    z = 0.86 * Math.pow(Math.max(0, 1 - r * r), 0.72) * (1 - 0.1 * sinT);

    // 侧面极轻微螺丝孔（偏底部边缘不干扰摩擦面）
    const bDist = Math.hypot(x, y + 0.55);
    if (bDist < 0.13) {
      z -= 0.14 * (1 - bDist / 0.13);
      if (bDist < 0.085) detailMask = -1.0;
    }

    // 大面积刷粉痕迹覆盖上方与中心摩擦甜区
    const sweetDist = Math.hypot(x * 0.7, (y - 0.18) * 0.85);
    chalk = Math.max(0, 0.82 * Math.exp(-sweetDist * sweetDist * 2.6));
  } else if (type === 'pinch') {
    // 纵向立体捏点 (Tufa Pinch Block)：左右两侧陡立捏面，正面镜面棱脊
    x = r * cosT * 0.74;
    y = r * sinT * 1.48;

    // 横向陡峭、纵向修长的屋脊状断面
    const ridgeX = Math.max(0, 1 - Math.pow(Math.abs(x) / 0.74, 1.85));
    const ridgeY = Math.max(0, 1 - Math.pow(Math.abs(y) / 1.48, 2.6));
    z = 0.72 * Math.pow(ridgeX * ridgeY, 0.55);

    // 拇指与四指对称凹槽 (左右侧壁 r≈0.55)
    const sideFlank = Math.abs(cosT) * Math.exp(-Math.pow((r - 0.58) / 0.22, 2));
    z -= 0.08 * sideFlank;

    // 正面中脊 Dual-Tex 镜面条
    if (Math.abs(x) < 0.18 && Math.abs(y) < 0.95 && r > 0.15) {
      detailMask = 0.86;
    }

    if (r < 0.15) {
      z -= 0.2 * (1 - r / 0.15);
      if (r < 0.095) detailMask = -1.0;
    }

    // 左右两侧对捏面重度沾粉
    chalk = Math.min(1, 0.94 * sideFlank);
  } else if (type === 'pocket') {
    // 双指洞点 (2-Finger Pocket)：饱满圆盘中央深陷指洞腔体
    x = r * cosT * 1.12;
    y = r * sinT * 1.08;

    const outerRing = Math.pow(Math.max(0, 1 - Math.pow(r, 2.4)), 0.56);
    z = 0.74 * outerRing;

    // 中心椭圆双指洞深腔 (r < 0.46)
    const cavityR = Math.hypot(x * 0.86, (y - 0.04) * 1.12);
    if (cavityR < 0.46) {
      const ct = 1 - cavityR / 0.46;
      z -= 0.58 * Math.pow(ct, 1.35);
      if (cavityR < 0.26) {
        detailMask = -0.5; // 指洞深处暗影腔壁
      }
    }

    // 指洞内下沿/内上沿边缘一圈白粉
    const rimRing = Math.exp(-Math.pow((cavityR - 0.44) / 0.13, 2));
    chalk = Math.min(1, 0.92 * rimRing * (0.65 + 0.35 * Math.abs(sinT)));
  } else {
    // foothold 精细脚点：小巧多面体晶体切面，上方正踩微台面
    const facet = 1 + 0.07 * Math.cos(5 * theta);
    x = r * cosT * 0.95 * facet;
    y = r * sinT * 0.78 * facet;

    z = 0.52 * smoothDome;
    // 上方踩点微平台
    const stepLedge = Math.max(0, sinT) * Math.exp(-Math.pow((r - 0.5) / 0.25, 2));
    z += 0.14 * stepLedge;

    if (sinT < -0.1) {
      detailMask = 0.82; // 下沿光滑切面
    }
    // 顶部踩点橡胶与白粉擦痕
    chalk = Math.min(1, 0.75 * stepLedge);
  }

  return [x, y, Math.max(0, z), chalk, detailMask];
}

/**
 * 构建单个支点原型的顶点与索引缓冲数据
 * 顶点格式 (stride = 8 floats): [x, y, z, nx, ny, nz, chalk, detailMask]
 */
function buildSingleHoldMesh(type, radialSegs = 12, angularSegs = 24) {
  const verts = [];
  const indices = [];
  const epsR = 0.025;
  const epsT = 0.04;

  // 中心顶点 r = 0
  const cPos = evalHoldSurface(type, 0.001, 0);
  verts.push(cPos[0], cPos[1], cPos[2], 0, 0, 1, cPos[3], cPos[4]);

  for (let ir = 1; ir <= radialSegs; ir++) {
    // 在特征丰富的中部加密采样
    const t = ir / radialSegs;
    const r = Math.pow(t, 0.92);
    for (let it = 0; it < angularSegs; it++) {
      const theta = (it / angularSegs) * Math.PI * 2;
      const p = evalHoldSurface(type, r, theta);

      // 有限差分求精确曲面法线
      const rPrev = Math.max(0.001, r - epsR);
      const rNext = Math.min(1.0, r + epsR);
      const pR1 = evalHoldSurface(type, rPrev, theta);
      const pR2 = evalHoldSurface(type, rNext, theta);
      const pT1 = evalHoldSurface(type, r, theta - epsT);
      const pT2 = evalHoldSurface(type, r, theta + epsT);

      const drx = pR2[0] - pR1[0];
      const dry = pR2[1] - pR1[1];
      const drz = pR2[2] - pR1[2];

      const dtx = pT2[0] - pT1[0];
      const dty = pT2[1] - pT1[1];
      const dtz = pT2[2] - pT1[2];

      // N = dP/dr × dP/dtheta
      let nx = dry * dtz - drz * dty;
      let ny = drz * dtx - drx * dtz;
      let nz = drx * dty - dry * dtx;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;

      verts.push(p[0], p[1], p[2], nx, ny, nz, p[3], p[4]);
    }
  }

  // 中心扇形三角形
  for (let it = 0; it < angularSegs; it++) {
    const nextIt = (it + 1) % angularSegs;
    indices.push(0, 1 + it, 1 + nextIt);
  }

  // 环形四边形网格
  for (let ir = 1; ir < radialSegs; ir++) {
    const ringStart = 1 + (ir - 1) * angularSegs;
    const nextRingStart = 1 + ir * angularSegs;
    for (let it = 0; it < angularSegs; it++) {
      const nextIt = (it + 1) % angularSegs;
      const a = ringStart + it;
      const b = nextRingStart + it;
      const c = nextRingStart + nextIt;
      const d = ringStart + nextIt;
      indices.push(a, b, c, a, c, d);
    }
  }

  return {
    vertices: new Float32Array(verts),
    indices: new Uint16Array(indices)
  };
}

function buildHoldMeshTemplates() {
  return {
    jug: buildSingleHoldMesh('jug', 13, 26),
    crimp: buildSingleHoldMesh('crimp', 12, 24),
    sloper: buildSingleHoldMesh('sloper', 13, 26),
    pinch: buildSingleHoldMesh('pinch', 12, 24),
    pocket: buildSingleHoldMesh('pocket', 14, 26),
    foothold: buildSingleHoldMesh('foothold', 9, 18)
  };
}

/**
 * 环境网格构建助手：向合批数组推入带法线、颜色和材质类型的多边形
 * 环境顶点格式 (stride = 10 floats): [x, y, z, nx, ny, nz, r, g, b, matId]
 * matId: 1.0 = 岩壁板面(带T-nut螺孔网格与接缝), 2.0 = 抱石海绵垫, 3.0 = 岩壁边框/地面, 4.0 = 立体Volume造型块
 */
function pushQuad(verts, indices, p0, p1, p2, p3, color, matId) {
  const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
  const vx = p3[0] - p0[0], vy = p3[1] - p0[1], vz = p3[2] - p0[2];
  let nx = uy * vz - uz * vy;
  let ny = uz * vx - ux * vz;
  let nz = ux * vy - uy * vx;
  const l = Math.hypot(nx, ny, nz) || 1;
  nx /= l; ny /= l; nz /= l;

  const base = verts.length / 10;
  const pts = [p0, p1, p2, p3];
  for (let i = 0; i < 4; i++) {
    const p = pts[i];
    verts.push(p[0], p[1], p[2], nx, ny, nz, color[0], color[1], color[2], matId);
  }
  indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

function pushTri(verts, indices, p0, p1, p2, color, matId) {
  const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
  const vx = p2[0] - p0[0], vy = p2[1] - p0[1], vz = p2[2] - p0[2];
  let nx = uy * vz - uz * vy;
  let ny = uz * vx - ux * vz;
  let nz = ux * vy - uy * vx;
  const l = Math.hypot(nx, ny, nz) || 1;
  nx /= l; ny /= l; nz /= l;

  const base = verts.length / 10;
  const pts = [p0, p1, p2];
  for (let i = 0; i < 3; i++) {
    const p = pts[i];
    verts.push(p[0], p[1], p[2], nx, ny, nz, color[0], color[1], color[2], matId);
  }
  indices.push(base, base + 1, base + 2);
}

/**
 * 构建整条线路的静态 3D 岩馆场景网格（单次 DrawCall 渲染全部岩壁板面、Volume、海绵垫与背景地板）
 */
function buildEnvironmentMesh(route) {
  const verts = [];
  const indices = [];

  // 1. 岩馆浅灰木纹水泥地面 (y = -0.26)
  const floorY = -0.26;
  const floorColor = [0.16, 0.20, 0.25];
  pushQuad(
    verts,
    indices,
    [-5.5, floorY, -2.5],
    [-5.5, floorY, 6.5],
    [5.5, floorY, 6.5],
    [5.5, floorY, -2.5],
    floorColor,
    3.0
  );

  // 2. 厚抱石缓冲海绵垫 (宽 4.6m, 深 3.3m, 厚 0.26m, 顶面 y = 0)
  const padW = 2.35;
  const padZ0 = -0.45;
  const padZ1 = 2.95;
  const padTopColor = [0.11, 0.43, 0.42]; // 清新青蓝专业岩馆垫面
  const padSideColor = [0.08, 0.30, 0.31];
  // 顶面
  pushQuad(
    verts,
    indices,
    [-padW, 0, padZ0],
    [-padW, 0, padZ1],
    [padW, 0, padZ1],
    [padW, 0, padZ0],
    padTopColor,
    2.0
  );
  // 前侧面与左右侧面
  pushQuad(
    verts,
    indices,
    [-padW, floorY, padZ1],
    [padW, floorY, padZ1],
    [padW, 0, padZ1],
    [-padW, 0, padZ1],
    padSideColor,
    3.0
  );
  pushQuad(
    verts,
    indices,
    [-padW, floorY, padZ0],
    [-padW, floorY, padZ1],
    [-padW, 0, padZ1],
    [-padW, 0, padZ0],
    padSideColor,
    3.0
  );
  pushQuad(
    verts,
    indices,
    [padW, floorY, padZ1],
    [padW, floorY, padZ0],
    [padW, 0, padZ0],
    [padW, 0, padZ1],
    padSideColor,
    3.0
  );

  // 3. 多折面立体 3D 岩壁面板
  const panels = route.wallPanels || [];
  const sideBackZ = -0.55;
  const trimColor = [0.22, 0.26, 0.32];

  for (let i = 0; i < panels.length; i++) {
    const p = panels[i];
    const q = p.quad; // [bottomLeft, bottomRight, topRight, topLeft]
    const col = p.color || [0.84, 0.87, 0.89];
    pushQuad(verts, indices, q[0], q[1], q[2], q[3], col, 1.0);

    // 左右侧封边墙体，让 3D 视角旋转到侧面时具有真实厚度感
    if (p.closeSides !== false) {
      pushQuad(
        verts,
        indices,
        [q[0][0], q[0][1], sideBackZ],
        q[0],
        q[3],
        [q[3][0], q[3][1], sideBackZ],
        trimColor,
        3.0
      );
      pushQuad(
        verts,
        indices,
        q[1],
        [q[1][0], q[1][1], sideBackZ],
        [q[2][0], q[2][1], sideBackZ],
        q[2],
        trimColor,
        3.0
      );
    }
    // 顶部封顶檐边
    if (p.isTopPanel) {
      pushQuad(
        verts,
        indices,
        q[3],
        q[2],
        [q[2][0], q[2][1], sideBackZ],
        [q[3][0], q[3][1], sideBackZ],
        trimColor,
        3.0
      );
    }
  }

  // 4. 岩壁上的 3D 几何棱体造型块 (Volumes)
  const volumes = route.volumes || [];
  for (let i = 0; i < volumes.length; i++) {
    const vol = volumes[i];
    const apex = vol.apex;
    const base = vol.base; // 逆时针底面顶点数组 (3 或 4 个顶点)
    const vCol = vol.color || [0.27, 0.33, 0.40];
    for (let k = 0; k < base.length; k++) {
      const b0 = base[k];
      const b1 = base[(k + 1) % base.length];
      pushTri(verts, indices, b0, b1, apex, vCol, 4.0);
    }
  }

  return {
    vertices: new Float32Array(verts),
    indices: new Uint16Array(indices)
  };
}

/**
 * 构建通用单位球体 (半径 1，中心 0,0,0)，用于关节、头部、抓握位置靶点与重心核心球
 * 顶点格式 (stride = 6 floats): [x, y, z, nx, ny, nz]
 */
function buildUnitSphereMesh(latSegs = 12, lonSegs = 16) {
  const verts = [];
  const indices = [];
  for (let y = 0; y <= latSegs; y++) {
    const v = y / latSegs;
    const phi = v * Math.PI;
    const sinP = Math.sin(phi);
    const cosP = Math.cos(phi);
    for (let x = 0; x <= lonSegs; x++) {
      const u = x / lonSegs;
      const theta = u * Math.PI * 2;
      const nx = Math.cos(theta) * sinP;
      const ny = cosP;
      const nz = Math.sin(theta) * sinP;
      verts.push(nx, ny, nz, nx, ny, nz);
    }
  }
  const row = lonSegs + 1;
  for (let y = 0; y < latSegs; y++) {
    for (let x = 0; x < lonSegs; x++) {
      const a = y * row + x;
      const b = a + row;
      indices.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  return {
    vertices: new Float32Array(verts),
    indices: new Uint16Array(indices)
  };
}

/**
 * 构建沿 +Y 从 0 到 1 的微锥形圆润骨骼段（半径 1，自带轻微肌肉流线收窄）
 */
function buildUnitLimbMesh(radialSegs = 12, heightSegs = 4, taper = 0.78) {
  const verts = [];
  const indices = [];
  for (let iy = 0; iy <= heightSegs; iy++) {
    const t = iy / heightSegs;
    // 肌肉弧线：中上段略饱满，末端微收
    const muscle = 1.0 + 0.12 * Math.sin(t * Math.PI);
    const r = (1.0 * (1 - t) + taper * t) * muscle;
    for (let ir = 0; ir <= radialSegs; ir++) {
      const a = (ir / radialSegs) * Math.PI * 2;
      const nx = Math.cos(a);
      const nz = Math.sin(a);
      verts.push(nx * r, t, nz * r, nx, 0.12, nz);
    }
  }
  const row = radialSegs + 1;
  for (let iy = 0; iy < heightSegs; iy++) {
    for (let ir = 0; ir < radialSegs; ir++) {
      const a = iy * row + ir;
      const b = a + row;
      indices.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }
  return {
    vertices: new Float32Array(verts),
    indices: new Uint16Array(indices)
  };
}

/**
 * 构建 XY 平面内的圆环 (主半径 1，管半径 tubeR)，用于选中支点光环、四肢标记环、抓握点位环
 */
function buildUnitTorusMesh(majorSegs = 28, minorSegs = 8, tubeR = 0.14) {
  const verts = [];
  const indices = [];
  for (let i = 0; i <= majorSegs; i++) {
    const u = (i / majorSegs) * Math.PI * 2;
    const cu = Math.cos(u);
    const su = Math.sin(u);
    for (let j = 0; j <= minorSegs; j++) {
      const v = (j / minorSegs) * Math.PI * 2;
      const cv = Math.cos(v);
      const sv = Math.sin(v);
      const r = 1 + tubeR * cv;
      const px = r * cu;
      const py = r * su;
      const pz = tubeR * sv;
      const nx = cv * cu;
      const ny = cv * su;
      const nz = sv;
      verts.push(px, py, pz, nx, ny, nz);
    }
  }
  const row = minorSegs + 1;
  for (let i = 0; i < majorSegs; i++) {
    for (let j = 0; j < minorSegs; j++) {
      const a = i * row + j;
      const b = a + row;
      indices.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  return {
    vertices: new Float32Array(verts),
    indices: new Uint16Array(indices)
  };
}

/**
 * 构建沿 +Y 从 0 到 1 的圆锥体（底面半径 1，尖端在 Y=1），用于 3D 受力方向矢量箭头
 */
function buildUnitConeMesh(radialSegs = 12) {
  const verts = [];
  const indices = [];
  // 侧面：底环 0..radialSegs，尖端 radialSegs+1
  for (let i = 0; i <= radialSegs; i++) {
    const a = (i / radialSegs) * Math.PI * 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    verts.push(ca, 0, sa, ca * 0.89, 0.45, sa * 0.89);
  }
  const tipIdx = radialSegs + 1;
  verts.push(0, 1, 0, 0, 1, 0);
  const baseCenterIdx = tipIdx + 1;
  verts.push(0, 0, 0, 0, -1, 0);

  for (let i = 0; i < radialSegs; i++) {
    indices.push(i, i + 1, tipIdx);
    indices.push(baseCenterIdx, i + 1, i);
  }
  return {
    vertices: new Float32Array(verts),
    indices: new Uint16Array(indices)
  };
}

module.exports = {
  buildHoldMeshTemplates,
  buildEnvironmentMesh,
  buildUnitSphereMesh,
  buildUnitLimbMesh,
  buildUnitTorusMesh,
  buildUnitConeMesh
};
