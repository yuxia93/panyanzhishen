/**
 * 3D 抱石岩壁线路库、支点抓握位置生成与手型/脚法定义
 */
const math3d = require('./math3d');

const HAND_GRIPS = [
  {
    id: 'open',
    name: '开放',
    fullName: '开放握 Open',
    staminaCost: 0.68,
    desc: '省力高摩擦，最契合漫坡与指洞',
    match: { sloper: 1.12, pocket: 1.04, jug: 0.98, pinch: 0.78, crimp: 0.68, foothold: 0.62 }
  },
  {
    id: 'half',
    name: '半扣',
    fullName: '半扣 Half Crimp',
    staminaCost: 1.0,
    desc: '均衡稳定，适配切边与绝大多数支点',
    match: { crimp: 1.0, jug: 1.0, pocket: 0.88, pinch: 0.86, sloper: 0.76, foothold: 0.82 }
  },
  {
    id: 'full',
    name: '全扣',
    fullName: '全扣 Full Crimp',
    staminaCost: 1.56,
    desc: '极小边最强锁定力，但耐力消耗极快',
    match: { crimp: 1.16, foothold: 0.98, jug: 0.94, pinch: 0.76, pocket: 0.62, sloper: 0.50 }
  },
  {
    id: 'pinch',
    name: '捏握',
    fullName: '捏握 Pinch',
    staminaCost: 1.14,
    desc: '拇指对捏抗旋转，捏点与侧翼利器',
    match: { pinch: 1.18, sloper: 0.86, jug: 0.92, crimp: 0.74, pocket: 0.54, foothold: 0.64 }
  }
];

const FOOT_TECHNIQUES = [
  {
    id: 'edge',
    name: '正踩',
    fullName: '内侧正踩 Edge',
    stabilityBonus: 1.0,
    overhangKeep: 0.86
  },
  {
    id: 'smear',
    name: '侧踩',
    fullName: '外侧转胯踩 Backstep',
    stabilityBonus: 1.05,
    overhangKeep: 0.94
  },
  {
    id: 'hook',
    name: '挂脚',
    fullName: '跟勾/趾勾 Hook',
    stabilityBonus: 1.14,
    overhangKeep: 1.22
  }
];

const HOLD_TYPE_LABELS = {
  jug: '大窝点 Jug',
  crimp: '切边扣点 Crimp',
  sloper: '漫坡点 Sloper',
  pinch: '立体捏点 Pinch',
  pocket: '双指洞 Pocket',
  foothold: '精细脚点 Chip'
};

/**
 * 根据每种支点造型定义其表面可选抓握点位（本地归一化坐标 + 最佳发力方向 + 甜区系数）
 */
const HOLD_SPOT_TEMPLATES = {
  jug: [
    { id: 'top', label: '上沿深窝', lx: 0, ly: 0.54, lz: 0.64, dx: 0, dy: 1, dz: 0.18, quality: 1.08 },
    { id: 'left', label: '左侧抓位', lx: -0.76, ly: 0.16, lz: 0.48, dx: -0.68, dy: 0.72, dz: 0.12, quality: 0.92 },
    { id: 'right', label: '右侧抓位', lx: 0.76, ly: 0.16, lz: 0.48, dx: 0.68, dy: 0.72, dz: 0.12, quality: 0.92 },
    { id: 'under', label: '下沿反提', lx: 0, ly: -0.56, lz: 0.42, dx: 0, dy: -0.94, dz: 0.25, quality: 0.86 }
  ],
  crimp: [
    { id: 'top', label: '中段甜区', lx: 0, ly: 0.44, lz: 0.46, dx: 0, dy: 1, dz: 0.12, quality: 1.08 },
    { id: 'left', label: '左端切边', lx: -0.78, ly: 0.34, lz: 0.38, dx: -0.35, dy: 0.93, dz: 0.1, quality: 0.92 },
    { id: 'right', label: '右端切边', lx: 0.78, ly: 0.34, lz: 0.38, dx: 0.35, dy: 0.93, dz: 0.1, quality: 0.92 },
    { id: 'under', label: '下盾反推', lx: 0, ly: -0.44, lz: 0.26, dx: 0, dy: -0.92, dz: 0.3, quality: 0.68 }
  ],
  sloper: [
    { id: 'center', label: '摩擦甜区', lx: 0, ly: 0.18, lz: 0.80, dx: 0, dy: 0.88, dz: 0.46, quality: 1.08 },
    { id: 'top', label: '高包顶沿', lx: 0, ly: 0.76, lz: 0.48, dx: 0, dy: 0.96, dz: 0.22, quality: 0.82 },
    { id: 'left', label: '左坡抱拉', lx: -0.76, ly: 0.10, lz: 0.52, dx: -0.76, dy: 0.55, dz: 0.34, quality: 0.90 },
    { id: 'right', label: '右坡抱拉', lx: 0.76, ly: 0.10, lz: 0.52, dx: 0.76, dy: 0.55, dz: 0.34, quality: 0.90 }
  ],
  pinch: [
    { id: 'left', label: '左侧对捏', lx: -0.50, ly: 0.16, lz: 0.46, dx: -0.82, dy: 0.52, dz: 0.22, quality: 1.08 },
    { id: 'right', label: '右侧对捏', lx: 0.50, ly: 0.16, lz: 0.46, dx: 0.82, dy: 0.52, dz: 0.22, quality: 1.08 },
    { id: 'top', label: '顶端扣抓', lx: 0, ly: 0.96, lz: 0.38, dx: 0, dy: 0.98, dz: 0.16, quality: 0.86 },
    { id: 'under', label: '底端反提', lx: 0, ly: -0.96, lz: 0.36, dx: 0, dy: -0.96, dz: 0.22, quality: 0.84 }
  ],
  pocket: [
    { id: 'center', label: '指洞深槽', lx: 0, ly: -0.04, lz: 0.26, dx: 0, dy: 0.96, dz: 0.25, quality: 1.12 },
    { id: 'top', label: '外盘上沿', lx: 0, ly: 0.70, lz: 0.46, dx: 0, dy: 0.98, dz: 0.15, quality: 0.78 },
    { id: 'left', label: '洞口左沿', lx: -0.52, ly: 0.05, lz: 0.52, dx: -0.68, dy: 0.70, dz: 0.2, quality: 0.82 },
    { id: 'right', label: '洞口右沿', lx: 0.52, ly: 0.05, lz: 0.52, dx: 0.68, dy: 0.70, dz: 0.2, quality: 0.82 }
  ],
  foothold: [
    { id: 'top', label: '正踩甜区', lx: 0, ly: 0.36, lz: 0.44, dx: 0, dy: 1, dz: 0.18, quality: 1.06 },
    { id: 'left', label: '左棱切点', lx: -0.56, ly: 0.12, lz: 0.34, dx: -0.6, dy: 0.78, dz: 0.16, quality: 0.92 },
    { id: 'right', label: '右棱切点', lx: 0.56, ly: 0.12, lz: 0.34, dx: 0.6, dy: 0.78, dz: 0.16, quality: 0.92 }
  ]
};

/**
 * 由分段折线侧面轮廓构建 3D 岩壁面板列表，并提供精确表面坐标与法线查询
 * segments: [{ y0, z0, y1, z1, color }] (z 越大越向攀爬者方向前倾形成仰角)
 */
function buildProfileWall(halfWidth, segments) {
  const wallPanels = segments.map((seg, idx) => ({
    quad: [
      [-halfWidth, seg.y0, seg.z0],
      [halfWidth, seg.y0, seg.z0],
      [halfWidth, seg.y1, seg.z1],
      [-halfWidth, seg.y1, seg.z1]
    ],
    color: seg.color,
    isTopPanel: idx === segments.length - 1,
    y0: seg.y0,
    z0: seg.z0,
    y1: seg.y1,
    z1: seg.z1
  }));

  function sampleWall(x, y) {
    let seg = segments[0];
    for (let i = 0; i < segments.length; i++) {
      if (y >= segments[i].y0 && y <= segments[i].y1 + 0.001) {
        seg = segments[i];
        break;
      }
      if (y > segments[i].y1) seg = segments[i];
    }
    const spanY = (seg.y1 - seg.y0) || 1;
    const t = Math.max(0, Math.min(1, (y - seg.y0) / spanY));
    const z = seg.z0 + t * (seg.z1 - seg.z0);

    // 切向量 up = (0, dy, dz), 外法线 = (0, -dz, dy)
    const dy = seg.y1 - seg.y0;
    const dz = seg.z1 - seg.z0;
    const len = Math.hypot(dy, dz) || 1;
    const ny = -dz / len;
    const nz = dy / len;
    const overhangDeg = Math.round((Math.atan2(dz, dy) * 180) / Math.PI);

    return { x, y, z, nx: 0, ny, nz, overhangDeg };
  }

  return { wallPanels, sampleWall };
}

/**
 * 计算三角锥 Volume 某个三角面上的精确附着点与法线（让装在 Volume 上的支点 100% 严丝合缝贴面）
 */
function sampleVolumeFace(b0, b1, apex, u, v) {
  // 重心插值: w = 1 - u - v
  const w = Math.max(0, 1 - u - v);
  const x = w * apex[0] + u * b0[0] + v * b1[0];
  const y = w * apex[1] + u * b0[1] + v * b1[1];
  const z = w * apex[2] + u * b0[2] + v * b1[2];

  const ux = b1[0] - b0[0], uy = b1[1] - b0[1], uz = b1[2] - b0[2];
  const vx = apex[0] - b0[0], vy = apex[1] - b0[1], vz = apex[2] - b0[2];
  let nx = uy * vz - uz * vy;
  let ny = uz * vx - ux * vz;
  let nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz) || 1;
  nx /= len; ny /= len; nz /= len;
  const overhangDeg = Math.round((Math.atan2(-ny, nz) * 180) / Math.PI);
  return { x, y, z, nx, ny, nz, overhangDeg };
}

/**
 * 将支点配置实例化为含模型矩阵、世界空间各抓握点位及拾取包围球的完整运行态数据
 */
function instantiateRoute(rawRoute) {
  const holds = rawRoute.holds.map((h, index) => {
    const scale = h.scale || [0.13, 0.11, 0.09];
    const rollRad = ((h.deg || 0) * Math.PI) / 180;
    const modelMat = math3d.createMat4();
    math3d.composeHoldMatrix(
      modelMat,
      h.surf.x,
      h.surf.y,
      h.surf.z,
      h.surf.nx,
      h.surf.ny,
      h.surf.nz,
      rollRad,
      scale[0],
      scale[1],
      scale[2]
    );

    const templates = HOLD_SPOT_TEMPLATES[h.type] || HOLD_SPOT_TEMPLATES.jug;
    const tmpPos = new Float32Array(3);
    const tmpDir = new Float32Array(3);

    const spots = templates.map((sp) => {
      math3d.transformPointMat4(tmpPos, modelMat, sp.lx, sp.ly, sp.lz);
      math3d.transformDirMat4(tmpDir, modelMat, sp.dx, sp.dy, sp.dz);
      return {
        id: sp.id,
        label: sp.label,
        wx: tmpPos[0],
        wy: tmpPos[1],
        wz: tmpPos[2],
        pullX: tmpDir[0],
        pullY: tmpDir[1],
        pullZ: tmpDir[2],
        quality: sp.quality
      };
    });

    // 支点中心抬起用于射线拾取
    math3d.transformPointMat4(tmpPos, modelMat, 0, 0, 0.35);

    return {
      id: h.id,
      index,
      type: h.type,
      typeLabel: HOLD_TYPE_LABELS[h.type] || '支点',
      role: h.role || 'normal', // 'start' | 'top' | 'foot' | 'normal'
      startTag: h.startTag || '', // 'LH' | 'RH' | 'BOTH' | ''
      x: h.surf.x,
      y: h.surf.y,
      z: h.surf.z,
      nx: h.surf.nx,
      ny: h.surf.ny,
      nz: h.surf.nz,
      overhangDeg: h.surf.overhangDeg || 0,
      deg: h.deg || 0,
      scale,
      hitX: tmpPos[0],
      hitY: tmpPos[1],
      hitZ: tmpPos[2],
      hitRadius: Math.max(scale[0], scale[1]) * 1.38 + 0.045,
      color: h.color || rawRoute.themeColor,
      modelMat,
      spots,
      defaultSpotId: h.defaultSpot || spots[0].id
    };
  });

  return {
    ...rawRoute,
    holds
  };
}

function buildAllRoutes() {
  const routes = [];

  // ==================== 线路 1：V1 暖身直壁 (薄荷青绿) ====================
  {
    const w = buildProfileWall(1.95, [
      { y0: 0.0, z0: 0.0, y1: 1.9, z1: 0.04, color: [0.85, 0.89, 0.88] },
      { y0: 1.9, z0: 0.04, y1: 3.85, z1: 0.16, color: [0.81, 0.86, 0.86] }
    ]);
    const theme = [0.08, 0.72, 0.65]; // #14B8A6
    routes.push(instantiateRoute({
      id: 'v1_mint',
      grade: 'V1',
      name: '暖身微仰线',
      colorHex: '#14B8A6',
      wallStyle: '3° 微仰直壁',
      themeColor: theme,
      wallPanels: w.wallPanels,
      volumes: [],
      holds: [
        { id: 'f1', type: 'foothold', role: 'foot', surf: w.sampleWall(-0.46, 0.42), scale: [0.11, 0.09, 0.07], deg: 0 },
        { id: 'f2', type: 'foothold', role: 'foot', surf: w.sampleWall(0.38, 0.48), scale: [0.11, 0.09, 0.07], deg: -8 },
        { id: 'h1', type: 'jug', role: 'start', startTag: 'LH', surf: w.sampleWall(-0.38, 1.38), scale: [0.15, 0.12, 0.11], deg: 8 },
        { id: 'h2', type: 'jug', role: 'start', startTag: 'RH', surf: w.sampleWall(0.34, 1.44), scale: [0.15, 0.12, 0.11], deg: -10 },
        { id: 'f3', type: 'foothold', role: 'foot', surf: w.sampleWall(-0.52, 1.02), scale: [0.11, 0.09, 0.08], deg: 5 },
        { id: 'h3', type: 'jug', surf: w.sampleWall(-0.12, 1.94), scale: [0.15, 0.12, 0.10], deg: 14 },
        { id: 'f4', type: 'foothold', role: 'foot', surf: w.sampleWall(0.46, 1.18), scale: [0.11, 0.09, 0.08], deg: -6 },
        { id: 'h4', type: 'crimp', surf: w.sampleWall(0.44, 2.34), scale: [0.15, 0.10, 0.09], deg: -18 },
        { id: 'f5', type: 'jug', surf: w.sampleWall(-0.36, 1.72), scale: [0.12, 0.10, 0.08], deg: 0 },
        { id: 'h5', type: 'sloper', surf: w.sampleWall(-0.24, 2.78), scale: [0.16, 0.15, 0.12], deg: 10, defaultSpot: 'center' },
        { id: 'f6', type: 'foothold', role: 'foot', surf: w.sampleWall(0.22, 2.04), scale: [0.11, 0.09, 0.08], deg: 0 },
        { id: 'top', type: 'jug', role: 'top', surf: w.sampleWall(0.14, 3.34), scale: [0.19, 0.14, 0.13], deg: 0 }
      ],
      initialLimbs: {
        LH: { holdId: 'h1', spotId: 'top', grip: 'open' },
        RH: { holdId: 'h2', spotId: 'top', grip: 'open' },
        LF: { holdId: 'f1', spotId: 'top', grip: 'edge' },
        RF: { holdId: 'f2', spotId: 'top', grip: 'edge' }
      }
    }));
  }

  // ==================== 线路 2：V3 折面平衡 (琥珀金黄 + 立体棱体 Volume) ====================
  {
    const w = buildProfileWall(1.98, [
      { y0: 0.0, z0: 0.06, y1: 1.45, z1: -0.05, color: [0.87, 0.87, 0.84] }, // 下段微缓板 Slab
      { y0: 1.45, z0: -0.05, y1: 2.75, z1: 0.16, color: [0.83, 0.84, 0.82] }, // 中段折仰
      { y0: 2.75, z0: 0.16, y1: 3.85, z1: 0.24, color: [0.79, 0.81, 0.80] }
    ]);
    // 中央偏左立体三角棱体 Volume
    const volBase = [
      [-0.78, 1.55, -0.034],
      [0.08, 1.55, -0.034],
      [-0.35, 2.38, 0.10]
    ];
    const volApex = [-0.35, 1.92, 0.30];
    const volFaceRight = sampleVolumeFace(volBase[1], volBase[2], volApex, 0.28, 0.28);
    const volFaceBottom = sampleVolumeFace(volBase[0], volBase[1], volApex, 0.35, 0.35);

    const theme = [0.96, 0.64, 0.08]; // #F59E0B
    routes.push(instantiateRoute({
      id: 'v3_amber',
      grade: 'V3',
      name: '棱体折面平衡',
      colorHex: '#F59E0B',
      wallStyle: '折面 + 立体棱体',
      themeColor: theme,
      wallPanels: w.wallPanels,
      volumes: [
        { base: volBase, apex: volApex, color: [0.24, 0.29, 0.36] }
      ],
      holds: [
        { id: 'f1', type: 'foothold', role: 'foot', surf: w.sampleWall(0.18, 0.38), scale: [0.11, 0.09, 0.07], deg: 0 },
        { id: 'f2', type: 'foothold', role: 'foot', surf: w.sampleWall(0.68, 0.52), scale: [0.10, 0.08, 0.07], deg: -12 },
        { id: 'h1', type: 'crimp', role: 'start', startTag: 'LH', surf: w.sampleWall(0.14, 1.32), scale: [0.15, 0.10, 0.09], deg: 28 },
        { id: 'h2', type: 'pinch', role: 'start', startTag: 'RH', surf: w.sampleWall(0.62, 1.44), scale: [0.13, 0.14, 0.10], deg: -18, defaultSpot: 'right' },
        { id: 'f3', type: 'foothold', role: 'foot', surf: w.sampleWall(-0.18, 0.96), scale: [0.10, 0.08, 0.07], deg: 8 },
        // Volume 右斜面装一个侧拉捏点，底部装一个踩点
        { id: 'f_vol', type: 'foothold', role: 'foot', surf: volFaceBottom, scale: [0.11, 0.09, 0.07], deg: 0 },
        { id: 'h3', type: 'sloper', surf: volFaceRight, scale: [0.15, 0.14, 0.11], deg: -42, defaultSpot: 'center' },
        { id: 'h4', type: 'crimp', surf: w.sampleWall(0.38, 2.12), scale: [0.14, 0.09, 0.08], deg: -32 },
        { id: 'f4', type: 'foothold', role: 'foot', surf: w.sampleWall(0.52, 1.38), scale: [0.10, 0.08, 0.07], deg: 0 },
        { id: 'h5', type: 'pocket', surf: w.sampleWall(-0.56, 2.58), scale: [0.14, 0.14, 0.10], deg: 16, defaultSpot: 'center' },
        { id: 'f5', type: 'foothold', role: 'foot', surf: w.sampleWall(0.16, 1.88), scale: [0.10, 0.08, 0.07], deg: 0 },
        { id: 'h6', type: 'sloper', surf: w.sampleWall(0.12, 2.94), scale: [0.16, 0.15, 0.12], deg: -12, defaultSpot: 'center' },
        { id: 'top', type: 'jug', role: 'top', surf: w.sampleWall(-0.22, 3.42), scale: [0.18, 0.14, 0.12], deg: 6 }
      ],
      initialLimbs: {
        LH: { holdId: 'h1', spotId: 'top', grip: 'half' },
        RH: { holdId: 'h2', spotId: 'right', grip: 'pinch' },
        LF: { holdId: 'f1', spotId: 'top', grip: 'edge' },
        RF: { holdId: 'f2', spotId: 'top', grip: 'edge' }
      }
    }));
  }

  // ==================== 线路 3：V5 仰角核心 (珊瑚绯红 · 22° 强仰角) ====================
  {
    const w = buildProfileWall(2.0, [
      { y0: 0.0, z0: -0.10, y1: 1.05, z1: 0.02, color: [0.84, 0.85, 0.88] },
      { y0: 1.05, z0: 0.02, y1: 2.85, z1: 0.76, color: [0.78, 0.80, 0.85] }, // 22° 大仰角
      { y0: 2.85, z0: 0.76, y1: 3.80, z1: 0.94, color: [0.74, 0.77, 0.83] }
    ]);
    const theme = [0.94, 0.27, 0.32]; // #EF4444
    routes.push(instantiateRoute({
      id: 'v5_coral',
      grade: 'V5',
      name: '22° 仰角核心',
      colorHex: '#EF4444',
      wallStyle: '22° 力量大仰角',
      themeColor: theme,
      wallPanels: w.wallPanels,
      volumes: [],
      holds: [
        { id: 'f1', type: 'foothold', role: 'foot', surf: w.sampleWall(-0.56, 0.38), scale: [0.11, 0.09, 0.08], deg: 10 },
        { id: 'f2', type: 'foothold', role: 'foot', surf: w.sampleWall(0.18, 0.44), scale: [0.11, 0.09, 0.08], deg: -8 },
        { id: 'h1', type: 'jug', role: 'start', startTag: 'BOTH', surf: w.sampleWall(-0.24, 1.32), scale: [0.18, 0.13, 0.11], deg: 12 },
        { id: 'f3', type: 'jug', surf: w.sampleWall(-0.72, 0.96), scale: [0.13, 0.10, 0.09], deg: 25 }, // 可挂脚 Heel Hook
        { id: 'h2', type: 'pinch', surf: w.sampleWall(0.32, 1.76), scale: [0.13, 0.15, 0.11], deg: -24, defaultSpot: 'right' },
        { id: 'h3', type: 'crimp', surf: w.sampleWall(-0.44, 2.04), scale: [0.14, 0.09, 0.08], deg: 155, defaultSpot: 'top' }, // 反提点 Undercling!
        { id: 'f4', type: 'foothold', role: 'foot', surf: w.sampleWall(0.44, 1.12), scale: [0.10, 0.08, 0.08], deg: 0 },
        { id: 'h4', type: 'pocket', surf: w.sampleWall(0.06, 2.46), scale: [0.14, 0.14, 0.10], deg: -10, defaultSpot: 'center' },
        { id: 'f5', type: 'foothold', role: 'foot', surf: w.sampleWall(-0.18, 1.62), scale: [0.10, 0.08, 0.08], deg: 0 },
        { id: 'h5', type: 'crimp', surf: w.sampleWall(0.54, 2.86), scale: [0.13, 0.08, 0.08], deg: -16 },
        { id: 'f6', type: 'foothold', role: 'foot', surf: w.sampleWall(0.28, 1.98), scale: [0.10, 0.08, 0.08], deg: 0 },
        { id: 'top', type: 'jug', role: 'top', surf: w.sampleWall(0.16, 3.38), scale: [0.18, 0.14, 0.13], deg: 0 }
      ],
      initialLimbs: {
        LH: { holdId: 'h1', spotId: 'left', grip: 'half' },
        RH: { holdId: 'h1', spotId: 'right', grip: 'half' },
        LF: { holdId: 'f1', spotId: 'top', grip: 'edge' },
        RF: { holdId: 'f2', spotId: 'top', grip: 'edge' }
      }
    }));
  }

  // ==================== 线路 4：V7 魔王屋檐 (电光紫 · 32° 洞穴屋檐 + 双 Volume) ====================
  {
    const w = buildProfileWall(2.05, [
      { y0: 0.0, z0: -0.18, y1: 0.95, z1: -0.04, color: [0.82, 0.83, 0.87] },
      { y0: 0.95, z0: -0.04, y1: 2.35, z1: 0.84, color: [0.75, 0.76, 0.83] }, // 32° 强洞穴屋檐
      { y0: 2.35, z0: 0.84, y1: 3.75, z1: 1.12, color: [0.80, 0.82, 0.87] }  // 出檐顶壁
    ]);

    const volBase = [
      [0.05, 1.65, 0.40],
      [0.88, 1.65, 0.40],
      [0.46, 2.35, 0.84]
    ];
    const volApex = [0.44, 1.98, 0.92];
    const volLeftFace = sampleVolumeFace(volBase[2], volBase[0], volApex, 0.30, 0.30);

    const theme = [0.64, 0.32, 0.96]; // #A855F7
    routes.push(instantiateRoute({
      id: 'v7_violet',
      grade: 'V7',
      name: '魔王屋檐出顶',
      colorHex: '#A855F7',
      wallStyle: '32° 洞穴屋檐 + 棱体',
      themeColor: theme,
      wallPanels: w.wallPanels,
      volumes: [
        { base: volBase, apex: volApex, color: [0.22, 0.25, 0.33] }
      ],
      holds: [
        { id: 'f1', type: 'foothold', role: 'foot', surf: w.sampleWall(-0.34, 0.36), scale: [0.10, 0.08, 0.07], deg: 0 },
        { id: 'f2', type: 'foothold', role: 'foot', surf: w.sampleWall(0.32, 0.40), scale: [0.10, 0.08, 0.07], deg: -12 },
        { id: 'h1', type: 'crimp', role: 'start', startTag: 'LH', surf: w.sampleWall(-0.32, 1.24), scale: [0.13, 0.085, 0.075], deg: 22 },
        { id: 'h2', type: 'pocket', role: 'start', startTag: 'RH', surf: w.sampleWall(0.24, 1.32), scale: [0.13, 0.13, 0.095], deg: -15, defaultSpot: 'center' },
        { id: 'f3', type: 'jug', surf: w.sampleWall(-0.68, 0.98), scale: [0.13, 0.10, 0.09], deg: 35 }, // 左侧跟勾点
        { id: 'h3', type: 'pinch', surf: w.sampleWall(-0.48, 1.78), scale: [0.12, 0.15, 0.10], deg: 26, defaultSpot: 'left' },
        { id: 'h4', type: 'sloper', surf: volLeftFace, scale: [0.15, 0.14, 0.11], deg: 58, defaultSpot: 'center' }, // Volume 侧对推漫坡
        { id: 'f4', type: 'foothold', role: 'foot', surf: w.sampleWall(0.18, 1.08), scale: [0.095, 0.08, 0.075], deg: 0 },
        { id: 'h5', type: 'crimp', surf: w.sampleWall(-0.14, 2.34), scale: [0.125, 0.08, 0.075], deg: 8 }, // 屋檐唇口小切边
        { id: 'f5', type: 'foothold', role: 'foot', surf: w.sampleWall(-0.26, 1.54), scale: [0.095, 0.08, 0.075], deg: 0 },
        { id: 'h6', type: 'pocket', surf: w.sampleWall(0.36, 2.84), scale: [0.13, 0.13, 0.095], deg: -14, defaultSpot: 'center' },
        { id: 'f6', type: 'foothold', role: 'foot', surf: w.sampleWall(0.12, 2.02), scale: [0.095, 0.08, 0.075], deg: 0 },
        { id: 'top', type: 'jug', role: 'top', surf: w.sampleWall(-0.08, 3.36), scale: [0.18, 0.13, 0.12], deg: 0 }
      ],
      initialLimbs: {
        LH: { holdId: 'h1', spotId: 'top', grip: 'full' },
        RH: { holdId: 'h2', spotId: 'center', grip: 'open' },
        LF: { holdId: 'f1', spotId: 'top', grip: 'edge' },
        RF: { holdId: 'f2', spotId: 'top', grip: 'edge' }
      }
    }));
  }

  return routes;
}

function getHandGripById(id) {
  return HAND_GRIPS.find((g) => g.id === id) || HAND_GRIPS[1];
}

function getFootTechById(id) {
  return FOOT_TECHNIQUES.find((f) => f.id === id) || FOOT_TECHNIQUES[0];
}

module.exports = {
  HAND_GRIPS,
  FOOT_TECHNIQUES,
  HOLD_TYPE_LABELS,
  buildAllRoutes,
  getHandGripById,
  getFootTechById
};
