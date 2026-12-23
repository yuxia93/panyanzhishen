/**
 * 线路星球积分、段位晋升与统计工具
 *
 * 抱石积分：V1=1, V2=2, V3=5, V4=8, V5=13, V6=21, V7+=30（V0=0）
 * 难度积分：5.8=1, 5.9=2, 5.10a/b=3, 5.10c/d=4, 5.11a/b=5, 5.11c/d=7,
 *          5.12a=9, 5.12b=12, 5.12c=15, 5.12d=18, 5.13a=24, 5.13b+=30
 *
 * 段位晋升规则：
 * - 初始 0 段
 * - 累积 > 2 条 V1（即至少 3 条）晋升 1 段
 * - 累积 > 2 条 Vn 且 累积 > 4 条 V(n-1)（即至少 3 条 Vn 且 5 条 V(n-1)），晋升 n 段（n >= 2）
 * - 每次段位晋升后，小积分清零
 * - 收集册背景色：0段白色 / 1段粉色 / 2段黄色 / 3段紫色 / 4段绿色 / 5段蓝色 / 6段及以上黑色
 */

const BOULDER_POINT_RULES = [
  { label: 'V1', points: 1 },
  { label: 'V2', points: 2 },
  { label: 'V3', points: 5 },
  { label: 'V4', points: 8 },
  { label: 'V5', points: 13 },
  { label: 'V6', points: 21 },
  { label: 'V7 及以上', points: 30 }
];

const LEAD_POINT_RULES = [
  { label: '5.8', points: 1 },
  { label: '5.9', points: 2 },
  { label: '5.10a / b', points: 3 },
  { label: '5.10c / d', points: 4 },
  { label: '5.11a / b', points: 5 },
  { label: '5.11c / d', points: 7 },
  { label: '5.12a', points: 9 },
  { label: '5.12b', points: 12 },
  { label: '5.12c', points: 15 },
  { label: '5.12d', points: 18 },
  { label: '5.13a', points: 24 },
  { label: '5.13b 及以上', points: 30 }
];

const RANK_THEMES = [
  {
    rank: 0,
    colorName: '白色',
    swatch: '#FFFFFF',
    border: '#CBD5E1',
    bgStart: '#FFFFFF',
    bgEnd: '#F4F8F7',
    spine: '#94A3B8',
    accent: '#0D9488',
    text: '#1F2D3D',
    subText: '#64748B',
    badgeBg: '#E6F8F4',
    badgeText: '#0F766E',
    isDark: false
  },
  {
    rank: 1,
    colorName: '粉色',
    swatch: '#FBCFE8',
    border: '#F472B6',
    bgStart: '#FFF1F6',
    bgEnd: '#FCE7F3',
    spine: '#EC4899',
    accent: '#DB2777',
    text: '#831843',
    subText: '#BE185D',
    badgeBg: '#FBCFE8',
    badgeText: '#9D174D',
    isDark: false
  },
  {
    rank: 2,
    colorName: '黄色',
    swatch: '#FEF08A',
    border: '#EAB308',
    bgStart: '#FEFCE8',
    bgEnd: '#FEF08A',
    spine: '#CA8A04',
    accent: '#B45309',
    text: '#713F12',
    subText: '#A16207',
    badgeBg: '#FDE047',
    badgeText: '#713F12',
    isDark: false
  },
  {
    rank: 3,
    colorName: '紫色',
    swatch: '#E9D5FF',
    border: '#A855F7',
    bgStart: '#FAF5FF',
    bgEnd: '#E9D5FF',
    spine: '#9333EA',
    accent: '#7E22CE',
    text: '#581C87',
    subText: '#7E22CE',
    badgeBg: '#D8B4FE',
    badgeText: '#581C87',
    isDark: false
  },
  {
    rank: 4,
    colorName: '绿色',
    swatch: '#BBF7D0',
    border: '#22C55E',
    bgStart: '#ECFDF5',
    bgEnd: '#BBF7D0',
    spine: '#16A34A',
    accent: '#15803D',
    text: '#14532D',
    subText: '#15803D',
    badgeBg: '#86EFAC',
    badgeText: '#14532D',
    isDark: false
  },
  {
    rank: 5,
    colorName: '蓝色',
    swatch: '#BFDBFE',
    border: '#3B82F6',
    bgStart: '#EFF6FF',
    bgEnd: '#BFDBFE',
    spine: '#2563EB',
    accent: '#1D4ED8',
    text: '#1E3A8A',
    subText: '#1D4ED8',
    badgeBg: '#93C5FD',
    badgeText: '#1E3A8A',
    isDark: false
  },
  {
    rank: 6,
    colorName: '黑色',
    swatch: '#1F2937',
    border: '#4B5563',
    bgStart: '#232A35',
    bgEnd: '#11161E',
    spine: '#F59E0B',
    accent: '#F59E0B',
    text: '#F8FAFC',
    subText: '#FDE68A',
    badgeBg: '#F59E0B',
    badgeText: '#18181B',
    isDark: true
  }
];

const BOULDER_EXACT = {
  0: 0,
  1: 1,
  2: 2,
  3: 5,
  4: 8,
  5: 13,
  6: 21
};

const LEAD_EXACT = {
  '5.8': 1,
  '5.9': 2,
  '5.10a': 3,
  '5.10b': 3,
  '5.10c': 4,
  '5.10d': 4,
  '5.11a': 5,
  '5.11b': 5,
  '5.11c': 7,
  '5.11d': 7,
  '5.12a': 9,
  '5.12b': 12,
  '5.12c': 15,
  '5.12d': 18,
  '5.13a': 24
};

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatCompletedTime(ts, fallbackDate = '') {
  const num = Number(ts);
  if (num && num > 0) {
    const d = new Date(num);
    if (!Number.isNaN(d.getTime())) {
      return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    }
  }
  return fallbackDate ? `${fallbackDate}` : '';
}

function parseBoulderVNum(gradeStr) {
  const raw = String(gradeStr || '').trim().replace(/\s+/g, '');
  const m = raw.match(/^v(\d+)/i);
  if (!m) return -1;
  const num = parseInt(m[1], 10);
  return Number.isNaN(num) ? -1 : num;
}

function getGradePoints(gradeStr) {
  const raw = String(gradeStr || '').trim().replace(/\s+/g, '');
  if (!raw) return 0;

  const vNum = parseBoulderVNum(raw);
  if (vNum >= 0) {
    if (vNum <= 0) return 0;
    if (vNum >= 7) return 30;
    return BOULDER_EXACT[vNum] || 0;
  }

  const lMatch = raw.match(/^5\.(\d+)([a-d])?/i);
  if (lMatch) {
    const major = parseInt(lMatch[1], 10);
    const letter = (lMatch[2] || '').toLowerCase();
    if (Number.isNaN(major) || major < 8) return 0;
    if (major >= 14) return 30;
    if (major === 13) {
      if (!letter || letter === 'a') return 24;
      return 30;
    }
    const key = letter ? `5.${major}${letter}` : `5.${major}`;
    if (Object.prototype.hasOwnProperty.call(LEAD_EXACT, key)) {
      return LEAD_EXACT[key];
    }
    if (major === 10) return 3;
    if (major === 11) return 5;
    if (major === 12) return 9;
    return 0;
  }

  return 0;
}

function getGradeSortKey(gradeStr) {
  const vNum = parseBoulderVNum(gradeStr);
  if (vNum >= 0) return vNum;
  const raw = String(gradeStr || '').trim().replace(/\s+/g, '');
  const lMatch = raw.match(/^5\.(\d+)([a-d])?/i);
  if (lMatch) {
    const major = parseInt(lMatch[1], 10);
    const letterMap = { '': 0, a: 1, b: 2, c: 3, d: 4 };
    const sub = letterMap[(lMatch[2] || '').toLowerCase()] || 0;
    return major * 10 + sub;
  }
  return -1;
}

function detectRouteType(route) {
  if (route && route.routeType === 'lead') return 'lead';
  if (route && route.routeType === 'boulder') return 'boulder';
  const raw = String((route && route.grade) || '').trim();
  if (/^5\.\d+/i.test(raw)) return 'lead';
  return 'boulder';
}

function calcRoutePoints(route) {
  if (!route) return 0;
  return getGradePoints(route.grade);
}

function getRankTheme(rank) {
  const n = Math.max(0, Number(rank) || 0);
  const idx = Math.min(6, n);
  const base = RANK_THEMES[idx];
  return {
    ...base,
    rank: n,
    themeIndex: idx,
    label: `${n}段`
  };
}

function getHighestQualifiedRank(vCounts) {
  let highest = 0;
  if ((vCounts[1] || 0) > 2) {
    highest = 1;
  }
  const maxV = Object.keys(vCounts).reduce((m, k) => Math.max(m, Number(k) || 0), 1);
  for (let n = 2; n <= maxV; n += 1) {
    if ((vCounts[n] || 0) > 2 && (vCounts[n - 1] || 0) > 4) {
      highest = n;
    }
  }
  return highest;
}

/**
 * 按完攀时间先后顺序重放，计算当前段位、段位小积分（每次晋升清零）与下一段位进度
 */
function computeRankAndMinorPoints(completedRoutes) {
  const chronological = [...completedRoutes].sort((a, b) => {
    const ta = a.completedAt || a.createdAt || 0;
    const tb = b.completedAt || b.createdAt || 0;
    if (ta !== tb) return ta - tb;
    return String(a.id || '').localeCompare(String(b.id || ''));
  });

  const vCounts = {};
  let rank = 0;
  let minorPoints = 0;

  chronological.forEach((rt) => {
    const pts = calcRoutePoints(rt);
    minorPoints += pts;

    if (detectRouteType(rt) === 'boulder') {
      const vNum = parseBoulderVNum(rt.grade);
      if (vNum >= 1) {
        vCounts[vNum] = (vCounts[vNum] || 0) + 1;
      }
    }

    const qualified = getHighestQualifiedRank(vCounts);
    if (qualified > rank) {
      rank = qualified;
      minorPoints = 0;
    }
  });

  const nextRank = rank + 1;
  const needPrimaryCount = 3;
  const needPrevCount = 5;
  const curPrimaryCount = vCounts[nextRank] || 0;
  const curPrevCount = nextRank >= 2 ? (vCounts[nextRank - 1] || 0) : 0;

  const requirements = nextRank === 1
    ? [
      {
        grade: 'V1',
        current: curPrimaryCount,
        target: needPrimaryCount,
        done: curPrimaryCount >= needPrimaryCount,
        pct: Math.min(100, Math.round((curPrimaryCount / needPrimaryCount) * 100)),
        desc: `累积 > 2 条 V1（${curPrimaryCount}/${needPrimaryCount}）`
      }
    ]
    : [
      {
        grade: `V${nextRank}`,
        current: curPrimaryCount,
        target: needPrimaryCount,
        done: curPrimaryCount >= needPrimaryCount,
        pct: Math.min(100, Math.round((curPrimaryCount / needPrimaryCount) * 100)),
        desc: `累积 > 2 条 V${nextRank}（${curPrimaryCount}/${needPrimaryCount}）`
      },
      {
        grade: `V${nextRank - 1}`,
        current: curPrevCount,
        target: needPrevCount,
        done: curPrevCount >= needPrevCount,
        pct: Math.min(100, Math.round((curPrevCount / needPrevCount) * 100)),
        desc: `累积 > 4 条 V${nextRank - 1}（${curPrevCount}/${needPrevCount}）`
      }
    ];

  return {
    rank,
    rankInfo: getRankTheme(rank),
    minorPoints,
    nextRank,
    nextRankLabel: `${nextRank}段`,
    nextRequirements: requirements,
    vCounts
  };
}

function buildGradeBreakdown(completedRoutes, targetType) {
  const map = {};
  completedRoutes.forEach((rt) => {
    if (detectRouteType(rt) !== targetType) return;
    const grade = String(rt.grade || '未标级').trim();
    const unitPoints = calcRoutePoints(rt);
    if (!map[grade]) {
      map[grade] = {
        grade,
        count: 0,
        unitPoints,
        points: 0,
        sortKey: getGradeSortKey(grade)
      };
    }
    map[grade].count += 1;
    map[grade].points += unitPoints;
  });

  const rows = Object.values(map).sort((a, b) => b.sortKey - a.sortKey);
  const maxCount = rows.reduce((m, r) => Math.max(m, r.count), 1);
  return rows.map((r) => ({
    ...r,
    barPct: Math.max(12, Math.round((r.count / maxCount) * 100))
  }));
}

function computeRouteStats(allRoutes) {
  const list = Array.isArray(allRoutes) ? allRoutes : [];
  const completed = list.filter((r) => Boolean(r && r.completed));
  const pendingCount = list.length - completed.length;

  let totalPoints = 0;
  let boulderCount = 0;
  let boulderPoints = 0;
  let leadCount = 0;
  let leadPoints = 0;
  let highestBoulder = '--';
  let highestBoulderKey = -1;
  let highestLead = '--';
  let highestLeadKey = -1;

  const gymMap = {};

  completed.forEach((rt) => {
    const type = detectRouteType(rt);
    const pts = calcRoutePoints(rt);
    const grade = String(rt.grade || '').trim();
    const sortKey = getGradeSortKey(grade);

    totalPoints += pts;
    if (type === 'lead') {
      leadCount += 1;
      leadPoints += pts;
      if (grade && sortKey > highestLeadKey) {
        highestLeadKey = sortKey;
        highestLead = grade;
      }
    } else {
      boulderCount += 1;
      boulderPoints += pts;
      if (grade && sortKey > highestBoulderKey) {
        highestBoulderKey = sortKey;
        highestBoulder = grade;
      }
    }

    const gym = String(rt.gym || '未命名岩馆').trim();
    if (!gymMap[gym]) {
      gymMap[gym] = {
        gym,
        totalCount: 0,
        boulderCount: 0,
        leadCount: 0,
        points: 0
      };
    }
    gymMap[gym].totalCount += 1;
    gymMap[gym].points += pts;
    if (type === 'lead') gymMap[gym].leadCount += 1;
    else gymMap[gym].boulderCount += 1;
  });

  const rankState = computeRankAndMinorPoints(completed);
  const boulderBreakdown = buildGradeBreakdown(completed, 'boulder');
  const leadBreakdown = buildGradeBreakdown(completed, 'lead');
  const gymStats = Object.values(gymMap).sort((a, b) => {
    if (b.points !== a.points) return b.points - a.points;
    return b.totalCount - a.totalCount;
  });

  return {
    totalRoutes: list.length,
    completedCount: completed.length,
    pendingCount,
    totalPoints,
    minorPoints: rankState.minorPoints,
    rank: rankState.rank,
    rankInfo: rankState.rankInfo,
    nextRank: rankState.nextRank,
    nextRankLabel: rankState.nextRankLabel,
    nextRequirements: rankState.nextRequirements,
    boulderCount,
    boulderPoints,
    leadCount,
    leadPoints,
    highestBoulder,
    highestLead,
    boulderBreakdown,
    leadBreakdown,
    gymStats
  };
}

module.exports = {
  BOULDER_POINT_RULES,
  LEAD_POINT_RULES,
  RANK_THEMES,
  formatCompletedTime,
  getRankTheme,
  getGradePoints,
  calcRoutePoints,
  computeRouteStats
};
