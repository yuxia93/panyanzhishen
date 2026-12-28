/**
 * 3D 抱石线路与支点生物力学标注库
 * 设计原则：先精确设计每条线路与每个支点的几何造型、可用抓握位置(spots)，
 * 为每个抓握位置显式标注【支持的手型/脚法、有效受力方向、有效受力锥角、受力极限(BW倍体重)】，
 * 物理引擎再据此唯一推导出耐力消耗与失衡/超载跌落阈值。
 */
const math3d = require('./math3d');

const HAND_GRIPS = [
  {
    id: 'open',
    name: '开放',
    fullName: '开放握 Open',
    // 等长收缩基础耐力消耗系数（开放握肌腱借力多，最省力）
    staminaFactor: 0.72
  },
  {
    id: 'half',
    name: '半扣',
    fullName: '半扣 Half Crimp',
    staminaFactor: 1.0
  },
  {
    id: 'full',
    name: '全扣',
    fullName: '全扣 Full Crimp',
    staminaFactor: 1.62
  },
  {
    id: 'pinch',
    name: '捏握',
    fullName: '捏握 Pinch',
    staminaFactor: 1.18
  }
];

const FOOT_TECHNIQUES = [
  {
    id: 'edge',
    name: '正踩',
    fullName: '内侧正踩 Edge',
    staminaFactor: 0.35
  },
  {
    id: 'smear',
    name: '侧踩',
    fullName: '外侧转胯 Backstep',
    staminaFactor: 0.40
  },
  {
    id: 'hook',
    name: '挂脚',
    fullName: '跟勾/趾勾 Hook',
    staminaFactor: 0.55
  }
];

const HOLD_TYPE_LABELS = {
  jug: '大窝点',
  crimp: '切边扣点',
  sloper: '漫坡点',
  pinch: '立体捏点',
  pocket: '双指洞',
  foothold: '脚点'
};

/**
 * 支点局部抓握位置模板：
 * - lx, ly, lz: 支点归一化表面外侧坐标（严格贴合雕塑表面外缘，避免手脚穿模）
 * - nx, ny, nz: 该点位局部外法线（用于将手掌/脚尖外移到支点表面而非埋入内部）
 * - dx, dy, dz: 该点位能承受拉力的【最佳受力方向】（世界空间下，攀爬者重心相对支点位于 -pullDir 方向时最稳）
 * - coneDeg: 有效受力锥半角（度），拉力偏离最佳受力方向超过此角度后承载力急剧衰减
 * - grips: 每个手型在该抓握位置上的【受力极限 maxForce (单位: 体重倍数 BW)】
 *          若某手型不适配该抓位，则 maxForce 极低（例如漫坡点全扣仅 0.24 BW，一挂重就打滑跌落）
 * - feet:  脚法在该点位上的支撑极限 (BW)
 */
const HOLD_SPOT_SPECS = {
  jug: [
    {
      id: 'top',
      label: '上沿深窝',
      lx: 0, ly: 0.52, lz: 0.72,
      dx: 0, dy: 0.98, dz: -0.15,
      coneDeg: 68,
      grips: { open: 1.38, half: 1.34, full: 1.18, pinch: 0.88 },
      feet: { edge: 1.35, smear: 1.25, hook: 1.40 }
    },
    {
      id: 'left',
      label: '左侧抓位',
      lx: -0.78, ly: 0.16, lz: 0.54,
      dx: -0.68, dy: 0.72, dz: -0.14,
      coneDeg: 58,
      grips: { open: 1.08, half: 1.12, full: 1.02, pinch: 0.96 },
      feet: { edge: 1.10, smear: 1.05, hook: 1.18 }
    },
    {
      id: 'right',
      label: '右侧抓位',
      lx: 0.78, ly: 0.16, lz: 0.54,
      dx: 0.68, dy: 0.72, dz: -0.14,
      coneDeg: 58,
      grips: { open: 1.08, half: 1.12, full: 1.02, pinch: 0.96 },
      feet: { edge: 1.10, smear: 1.05, hook: 1.18 }
    },
    {
      id: 'under',
      label: '下沿反提',
      lx: 0, ly: -0.58, lz: 0.48,
      dx: 0, dy: -0.94, dz: -0.22,
      coneDeg: 52,
      grips: { open: 0.86, half: 0.94, full: 0.82, pinch: 0.55 },
      feet: { edge: 0.35, smear: 0.40, hook: 0.95 }
    }
  ],
  crimp: [
    {
      id: 'top',
      label: '中段切边',
      lx: 0, ly: 0.46, lz: 0.52,
      dx: 0, dy: 0.98, dz: -0.14,
      coneDeg: 48,
      // 切边小点：全扣受力极限最高(1.06 BW)，半扣次之(0.86 BW)，开放易脱(0.42 BW)，捏握几乎挂不住(0.26 BW)
      grips: { open: 0.44, half: 0.88, full: 1.08, pinch: 0.26 },
      feet: { edge: 1.18, smear: 0.96, hook: 0.55 }
    },
    {
      id: 'left',
      label: '左端窄边',
      lx: -0.80, ly: 0.36, lz: 0.42,
      dx: -0.34, dy: 0.93, dz: 0.10,
      coneDeg: 42,
      grips: { open: 0.38, half: 0.78, full: 0.96, pinch: 0.36 },
      feet: { edge: 1.02, smear: 0.85, hook: 0.48 }
    },
    {
      id: 'right',
      label: '右端窄边',
      lx: 0.80, ly: 0.36, lz: 0.42,
      dx: 0.34, dy: 0.93, dz: 0.10,
      coneDeg: 42,
      grips: { open: 0.38, half: 0.78, full: 0.96, pinch: 0.36 },
      feet: { edge: 1.02, smear: 0.85, hook: 0.48 }
    },
    {
      id: 'under',
      label: '下盾镜面',
      lx: 0, ly: -0.44, lz: 0.32,
      dx: 0, dy: -0.92, dz: 0.32,
      coneDeg: 32,
      // Dual-Tex 下方光滑镜面：抓握极限极低，反提极易打滑！
      grips: { open: 0.24, half: 0.28, full: 0.22, pinch: 0.18 },
      feet: { edge: 0.25, smear: 0.25, hook: 0.30 }
    }
  ],
  sloper: [
    {
      id: 'center',
      label: '摩擦甜区',
      lx: 0, ly: 0.20, lz: 0.88,
      dx: 0, dy: 0.92, dz: -0.32,
      coneDeg: 42,
      // 漫坡点：开放握摩擦面积最大(0.98 BW)，半扣勉强(0.58 BW)，全扣指节翘起直接打滑(0.24 BW)！
      grips: { open: 0.98, half: 0.58, full: 0.24, pinch: 0.62 },
      feet: { edge: 0.78, smear: 1.02, hook: 0.92 }
    },
    {
      id: 'top',
      label: '高包顶沿',
      lx: 0, ly: 0.78, lz: 0.54,
      dx: 0, dy: 0.96, dz: -0.24,
      coneDeg: 34,
      grips: { open: 0.72, half: 0.46, full: 0.22, pinch: 0.44 },
      feet: { edge: 0.70, smear: 0.88, hook: 0.85 }
    },
    {
      id: 'left',
      label: '左坡抱拉',
      lx: -0.80, ly: 0.10, lz: 0.58,
      dx: -0.78, dy: 0.54, dz: -0.28,
      coneDeg: 38,
      grips: { open: 0.84, half: 0.52, full: 0.22, pinch: 0.76 },
      feet: { edge: 0.65, smear: 0.82, hook: 0.88 }
    },
    {
      id: 'right',
      label: '右坡抱拉',
      lx: 0.80, ly: 0.10, lz: 0.58,
      dx: 0.78, dy: 0.54, dz: -0.28,
      coneDeg: 38,
      grips: { open: 0.84, half: 0.52, full: 0.22, pinch: 0.76 },
      feet: { edge: 0.65, smear: 0.82, hook: 0.88 }
    }
  ],
  pinch: [
    {
      id: 'left',
      label: '左侧对捏',
      lx: -0.54, ly: 0.14, lz: 0.52,
      dx: -0.76, dy: 0.60, dz: -0.20,
      coneDeg: 54,
      // 立体捏点：捏握拇指对夹最强(1.12 BW)，半扣次之(0.68 BW)，全扣/开放易脱
      grips: { open: 0.54, half: 0.68, full: 0.46, pinch: 1.12 },
      feet: { edge: 0.88, smear: 0.84, hook: 1.05 }
    },
    {
      id: 'right',
      label: '右侧对捏',
      lx: 0.54, ly: 0.14, lz: 0.52,
      dx: 0.76, dy: 0.60, dz: -0.20,
      coneDeg: 54,
      grips: { open: 0.54, half: 0.68, full: 0.46, pinch: 1.12 },
      feet: { edge: 0.88, smear: 0.84, hook: 1.05 }
    },
    {
      id: 'top',
      label: '顶端棱角',
      lx: 0, ly: 0.98, lz: 0.44,
      dx: 0, dy: 0.98, dz: 0.16,
      coneDeg: 40,
      grips: { open: 0.56, half: 0.78, full: 0.76, pinch: 0.82 },
      feet: { edge: 0.98, smear: 0.86, hook: 0.88 }
    },
    {
      id: 'under',
      label: '底端反提',
      lx: 0, ly: -0.98, lz: 0.42,
      dx: 0, dy: -0.95, dz: 0.24,
      coneDeg: 44,
      grips: { open: 0.52, half: 0.74, full: 0.64, pinch: 0.78 },
      feet: { edge: 0.30, smear: 0.32, hook: 0.82 }
    }
  ],
  pocket: [
    {
      id: 'center',
      label: '指洞深槽',
      lx: 0, ly: -0.04, lz: 0.42,
      dx: 0, dy: 0.96, dz: -0.22,
      coneDeg: 50,
      // 双指洞：开放挂指最安全强力(1.06 BW)，半扣次之(0.84 BW)，全扣易伤/滑(0.42 BW)，捏握进不去(0.18 BW)
      grips: { open: 1.06, half: 0.84, full: 0.42, pinch: 0.18 },
      feet: { edge: 0.92, smear: 0.72, hook: 0.64 }
    },
    {
      id: 'top',
      label: '外盘上沿',
      lx: 0, ly: 0.74, lz: 0.52,
      dx: 0, dy: 0.96, dz: 0.18,
      coneDeg: 34,
      grips: { open: 0.56, half: 0.62, full: 0.58, pinch: 0.32 },
      feet: { edge: 0.96, smear: 0.82, hook: 0.72 }
    },
    {
      id: 'left',
      label: '洞口左沿',
      lx: -0.56, ly: 0.05, lz: 0.58,
      dx: -0.66, dy: 0.72, dz: 0.20,
      coneDeg: 38,
      grips: { open: 0.68, half: 0.64, full: 0.40, pinch: 0.34 },
      feet: { edge: 0.76, smear: 0.68, hook: 0.62 }
    },
    {
      id: 'right',
      label: '洞口右沿',
      lx: 0.56, ly: 0.05, lz: 0.58,
      dx: 0.66, dy: 0.72, dz: 0.20,
      coneDeg: 38,
      grips: { open: 0.68, half: 0.64, full: 0.40, pinch: 0.34 },
      feet: { edge: 0.76, smear: 0.68, hook: 0.62 }
    }
  ],
  foothold: [
    {
      id: 'top',
      label: '正踩甜区',
      lx: 0, ly: 0.38, lz: 0.50,
      dx: 0, dy: 1.0, dz: 0.18,
      coneDeg: 52,
      // 极小脚点用手抓极限很低，但脚踩很稳
      grips: { open: 0.26, half: 0.48, full: 0.66, pinch: 0.20 },
      feet: { edge: 1.24, smear: 1.06, hook: 0.74 }
    },
    {
      id: 'left',
      label: '左棱切点',
      lx: -0.58, ly: 0.12, lz: 0.40,
      dx: -0.60, dy: 0.78, dz: 0.18,
      coneDeg: 44,
      grips: { open: 0.22, half: 0.40, full: 0.56, pinch: 0.18 },
      feet: { edge: 1.04, smear: 0.94, hook: 0.66 }
    },
    {
      id: 'right',
      label: '右棱切点',
      lx: 0.58, ly: 0.12, lz: 0.40,
      dx: 0.60, dy: 0.78, dz: 0.18,
      coneDeg: 44,
      grips: { open: 0.22, half: 0.40, full: 0.56, pinch: 0.18 },
      feet: { edge: 1.04, smear: 0.94, hook: 0.66 }
    }
  ]
};

/**
 * 构建折面岩壁，并提供精确表面坐标、法线及任意高度 y 的墙面深度查询（用于杜绝人物穿墙！）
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

    const dy = seg.y1 - seg.y0;
    const dz = seg.z1 - seg.z0;
    const len = Math.hypot(dy, dz) || 1;
    const ny = -dz / len;
    const nz = dy / len;
    const overhangDeg = Math.round((Math.atan2(dz, dy) * 180) / Math.PI);

    return { x, y, z, nx: 0, ny, nz, overhangDeg };
  }

  function getWallZ(y) {
    return sampleWall(0, y).z;
  }

  return { wallPanels, sampleWall, getWallZ };
}

function sampleVolumeFace(b0, b1, apex, u, v) {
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
 * 实例化整条线路，将每个支点每个抓握位置的受力方向与极限变换到世界坐标系
 */
function instantiateRoute(rawRoute) {
  const difficultyScale = rawRoute.holdCapacityScale || 1.0;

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

    const templates = HOLD_SPOT_SPECS[h.type] || HOLD_SPOT_SPECS.jug;
    const holdBonus = h.capacityBonus || 1.0;
    const tmpPos = new Float32Array(3);
    const tmpDir = new Float32Array(3);

    const spots = templates.map((sp) => {
      math3d.transformPointMat4(tmpPos, modelMat, sp.lx, sp.ly, sp.lz);
      math3d.transformDirMat4(tmpDir, modelMat, sp.dx, sp.dy, sp.dz);

      // 计算各手型与脚法在此抓位上的精确受力极限 (BW)
      const grips = {};
      Object.keys(sp.grips).forEach((gk) => {
        grips[gk] = Number((sp.grips[gk] * difficultyScale * holdBonus).toFixed(3));
      });
      const feet = {};
      Object.keys(sp.feet).forEach((fk) => {
        feet[fk] = Number((sp.feet[fk] * Math.min(1.05, difficultyScale * 1.05) * holdBonus).toFixed(3));
      });

      return {
        id: sp.id,
        label: sp.label,
        wx: tmpPos[0],
        wy: tmpPos[1],
        wz: tmpPos[2],
        pullX: tmpDir[0],
        pullY: tmpDir[1],
        pullZ: tmpDir[2],
        coneRad: (sp.coneDeg * Math.PI) / 180,
        grips,
        feet
      };
    });

    math3d.transformPointMat4(tmpPos, modelMat, 0, 0, 0.42);

    return {
      id: h.id,
      index,
      type: h.type,
      typeLabel: HOLD_TYPE_LABELS[h.type] || '支点',
      role: h.role || 'normal',
      startTag: h.startTag || '',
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

  // ==================== 线路 1：V1 暖身微仰线 ====================
  {
    const w = buildProfileWall(1.95, [
      { y0: 0.0, z0: 0.0, y1: 1.9, z1: 0.04, color: [0.85, 0.89, 0.88] },
      { y0: 1.9, z0: 0.04, y1: 3.85, z1: 0.16, color: [0.81, 0.86, 0.86] }
    ]);
    routes.push(instantiateRoute({
      id: 'v1_mint',
      grade: 'V1',
      name: '暖身微仰线',
      colorHex: '#14B8A6',
      wallStyle: '3° 微仰直壁',
      themeColor: [0.08, 0.72, 0.65],
      holdCapacityScale: 1.06,
      getWallZ: w.getWallZ,
      sampleWall: w.sampleWall,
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
        { id: 'top', type: 'jug', role: 'top', surf: w.sampleWall(0.14, 3.34), scale: [0.19, 0.14, 0.13], deg: 0, capacityBonus: 1.1 }
      ],
      initialLimbs: {
        LH: { holdId: 'h1', spotId: 'top', grip: 'open' },
        RH: { holdId: 'h2', spotId: 'top', grip: 'open' },
        LF: { holdId: 'f1', spotId: 'top', grip: 'edge' },
        RF: { holdId: 'f2', spotId: 'top', grip: 'edge' }
      }
    }));
  }

  // ==================== 线路 2：V3 棱体折面平衡 ====================
  {
    const w = buildProfileWall(1.98, [
      { y0: 0.0, z0: 0.06, y1: 1.45, z1: -0.05, color: [0.87, 0.87, 0.84] },
      { y0: 1.45, z0: -0.05, y1: 2.75, z1: 0.16, color: [0.83, 0.84, 0.82] },
      { y0: 2.75, z0: 0.16, y1: 3.85, z1: 0.24, color: [0.79, 0.81, 0.80] }
    ]);
    const volBase = [
      [-0.78, 1.55, -0.034],
      [0.08, 1.55, -0.034],
      [-0.35, 2.38, 0.10]
    ];
    const volApex = [-0.35, 1.92, 0.30];
    const volFaceRight = sampleVolumeFace(volBase[1], volBase[2], volApex, 0.28, 0.28);
    const volFaceBottom = sampleVolumeFace(volBase[0], volBase[1], volApex, 0.35, 0.35);

    routes.push(instantiateRoute({
      id: 'v3_amber',
      grade: 'V3',
      name: '棱体折面平衡',
      colorHex: '#F59E0B',
      wallStyle: '折面 + 立体棱体',
      themeColor: [0.96, 0.64, 0.08],
      holdCapacityScale: 0.96,
      getWallZ: w.getWallZ,
      sampleWall: w.sampleWall,
      wallPanels: w.wallPanels,
      volumes: [
        { base: volBase, apex: volApex, color: [0.24, 0.29, 0.36] }
      ],
      holds: [
        { id: 'f1', type: 'foothold', role: 'foot', surf: w.sampleWall(0.18, 0.38), scale: [0.11, 0.09, 0.07], deg: 0 },
        { id: 'f2', type: 'foothold', role: 'foot', surf: w.sampleWall(0.68, 0.52), scale: [0.10, 0.08, 0.07], deg: -12 },
        { id: 'h1', type: 'crimp', role: 'start', startTag: 'LH', surf: w.sampleWall(0.14, 1.32), scale: [0.15, 0.10, 0.09], deg: 22 },
        { id: 'h2', type: 'pinch', role: 'start', startTag: 'RH', surf: w.sampleWall(0.62, 1.44), scale: [0.13, 0.14, 0.10], deg: -18, defaultSpot: 'right' },
        { id: 'f3', type: 'foothold', role: 'foot', surf: w.sampleWall(-0.18, 0.96), scale: [0.10, 0.08, 0.07], deg: 8 },
        { id: 'f_vol', type: 'foothold', role: 'foot', surf: volFaceBottom, scale: [0.11, 0.09, 0.07], deg: 0 },
        { id: 'h3', type: 'sloper', surf: volFaceRight, scale: [0.15, 0.14, 0.11], deg: 15, defaultSpot: 'center' },
        { id: 'h4', type: 'crimp', surf: w.sampleWall(0.38, 2.12), scale: [0.14, 0.09, 0.08], deg: -26 },
        { id: 'f4', type: 'foothold', role: 'foot', surf: w.sampleWall(0.52, 1.38), scale: [0.10, 0.08, 0.07], deg: 0 },
        { id: 'h5', type: 'pocket', surf: w.sampleWall(-0.56, 2.58), scale: [0.14, 0.14, 0.10], deg: 14, defaultSpot: 'center' },
        { id: 'f5', type: 'foothold', role: 'foot', surf: w.sampleWall(0.16, 1.88), scale: [0.10, 0.08, 0.07], deg: 0 },
        { id: 'h6', type: 'sloper', surf: w.sampleWall(0.12, 2.94), scale: [0.16, 0.15, 0.12], deg: -10, defaultSpot: 'center' },
        { id: 'top', type: 'jug', role: 'top', surf: w.sampleWall(-0.22, 3.42), scale: [0.18, 0.14, 0.12], deg: 6, capacityBonus: 1.1 }
      ],
      initialLimbs: {
        LH: { holdId: 'h1', spotId: 'top', grip: 'half' },
        RH: { holdId: 'h2', spotId: 'right', grip: 'pinch' },
        LF: { holdId: 'f1', spotId: 'top', grip: 'edge' },
        RF: { holdId: 'f2', spotId: 'top', grip: 'edge' }
      }
    }));
  }

  // ==================== 线路 3：V5 22° 仰角核心 ====================
  {
    const w = buildProfileWall(2.0, [
      { y0: 0.0, z0: -0.10, y1: 1.05, z1: 0.02, color: [0.84, 0.85, 0.88] },
      { y0: 1.05, z0: 0.02, y1: 2.85, z1: 0.76, color: [0.78, 0.80, 0.85] },
      { y0: 2.85, z0: 0.76, y1: 3.80, z1: 0.94, color: [0.74, 0.77, 0.83] }
    ]);
    routes.push(instantiateRoute({
      id: 'v5_coral',
      grade: 'V5',
      name: '22° 仰角核心',
      colorHex: '#EF4444',
      wallStyle: '22° 力量大仰角',
      themeColor: [0.94, 0.27, 0.32],
      holdCapacityScale: 0.95,
      getWallZ: w.getWallZ,
      sampleWall: w.sampleWall,
      wallPanels: w.wallPanels,
      volumes: [],
      holds: [
        { id: 'f1', type: 'foothold', role: 'foot', surf: w.sampleWall(-0.56, 0.38), scale: [0.11, 0.09, 0.08], deg: 10 },
        { id: 'f2', type: 'foothold', role: 'foot', surf: w.sampleWall(0.18, 0.44), scale: [0.11, 0.09, 0.08], deg: -8 },
        { id: 'h1', type: 'jug', role: 'start', startTag: 'BOTH', surf: w.sampleWall(-0.24, 1.32), scale: [0.18, 0.13, 0.11], deg: 12 },
        { id: 'f3', type: 'jug', surf: w.sampleWall(-0.72, 0.96), scale: [0.13, 0.10, 0.09], deg: 25 },
        { id: 'h2', type: 'pinch', surf: w.sampleWall(0.32, 1.76), scale: [0.13, 0.15, 0.11], deg: -22, defaultSpot: 'right' },
        { id: 'h3', type: 'crimp', surf: w.sampleWall(-0.44, 2.04), scale: [0.14, 0.09, 0.08], deg: 24, defaultSpot: 'top' },
        { id: 'f4', type: 'foothold', role: 'foot', surf: w.sampleWall(0.44, 1.12), scale: [0.10, 0.08, 0.08], deg: 0 },
        { id: 'h4', type: 'pocket', surf: w.sampleWall(0.06, 2.46), scale: [0.14, 0.14, 0.10], deg: -10, defaultSpot: 'center' },
        { id: 'f5', type: 'foothold', role: 'foot', surf: w.sampleWall(-0.18, 1.62), scale: [0.10, 0.08, 0.08], deg: 0 },
        { id: 'h5', type: 'crimp', surf: w.sampleWall(0.54, 2.86), scale: [0.13, 0.08, 0.08], deg: -16 },
        { id: 'f6', type: 'foothold', role: 'foot', surf: w.sampleWall(0.28, 1.98), scale: [0.10, 0.08, 0.08], deg: 0 },
        { id: 'top', type: 'jug', role: 'top', surf: w.sampleWall(0.16, 3.38), scale: [0.18, 0.14, 0.13], deg: 0, capacityBonus: 1.12 }
      ],
      initialLimbs: {
        LH: { holdId: 'h1', spotId: 'left', grip: 'half' },
        RH: { holdId: 'h1', spotId: 'right', grip: 'half' },
        LF: { holdId: 'f1', spotId: 'top', grip: 'edge' },
        RF: { holdId: 'f2', spotId: 'top', grip: 'edge' }
      }
    }));
  }

  // ==================== 线路 4：V7 魔王屋檐出顶 ====================
  {
    const w = buildProfileWall(2.05, [
      { y0: 0.0, z0: -0.18, y1: 0.95, z1: -0.04, color: [0.82, 0.83, 0.87] },
      { y0: 0.95, z0: -0.04, y1: 2.35, z1: 0.84, color: [0.75, 0.76, 0.83] },
      { y0: 2.35, z0: 0.84, y1: 3.75, z1: 1.12, color: [0.80, 0.82, 0.87] }
    ]);
    const volBase = [
      [0.05, 1.65, 0.40],
      [0.88, 1.65, 0.40],
      [0.46, 2.35, 0.84]
    ];
    const volApex = [0.44, 1.98, 0.92];
    const volLeftFace = sampleVolumeFace(volBase[2], volBase[0], volApex, 0.30, 0.30);

    routes.push(instantiateRoute({
      id: 'v7_violet',
      grade: 'V7',
      name: '魔王屋檐出顶',
      colorHex: '#A855F7',
      wallStyle: '32° 洞穴屋檐 + 棱体',
      themeColor: [0.64, 0.32, 0.96],
      holdCapacityScale: 0.92,
      getWallZ: w.getWallZ,
      sampleWall: w.sampleWall,
      wallPanels: w.wallPanels,
      volumes: [
        { base: volBase, apex: volApex, color: [0.22, 0.25, 0.33] }
      ],
      holds: [
        { id: 'f1', type: 'foothold', role: 'foot', surf: w.sampleWall(-0.34, 0.36), scale: [0.10, 0.08, 0.07], deg: 0 },
        { id: 'f2', type: 'foothold', role: 'foot', surf: w.sampleWall(0.32, 0.40), scale: [0.10, 0.08, 0.07], deg: -12 },
        { id: 'h1', type: 'crimp', role: 'start', startTag: 'LH', surf: w.sampleWall(-0.32, 1.24), scale: [0.13, 0.085, 0.075], deg: 18 },
        { id: 'h2', type: 'pocket', role: 'start', startTag: 'RH', surf: w.sampleWall(0.24, 1.32), scale: [0.13, 0.13, 0.095], deg: -14, defaultSpot: 'center' },
        { id: 'f3', type: 'jug', surf: w.sampleWall(-0.68, 0.98), scale: [0.13, 0.10, 0.09], deg: 32 },
        { id: 'h3', type: 'pinch', surf: w.sampleWall(-0.48, 1.78), scale: [0.12, 0.15, 0.10], deg: 22, defaultSpot: 'left' },
        { id: 'h4', type: 'sloper', surf: volLeftFace, scale: [0.15, 0.14, 0.11], deg: -15, defaultSpot: 'center' },
        { id: 'f4', type: 'foothold', role: 'foot', surf: w.sampleWall(0.18, 1.08), scale: [0.095, 0.08, 0.075], deg: 0 },
        { id: 'h5', type: 'crimp', surf: w.sampleWall(-0.14, 2.34), scale: [0.125, 0.08, 0.075], deg: 8 },
        { id: 'f5', type: 'foothold', role: 'foot', surf: w.sampleWall(-0.26, 1.54), scale: [0.095, 0.08, 0.075], deg: 0 },
        { id: 'h6', type: 'pocket', surf: w.sampleWall(0.36, 2.84), scale: [0.13, 0.13, 0.095], deg: -14, defaultSpot: 'center' },
        { id: 'f6', type: 'foothold', role: 'foot', surf: w.sampleWall(0.12, 2.02), scale: [0.095, 0.08, 0.075], deg: 0 },
        { id: 'top', type: 'jug', role: 'top', surf: w.sampleWall(-0.08, 3.36), scale: [0.18, 0.13, 0.12], deg: 0, capacityBonus: 1.15 }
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
