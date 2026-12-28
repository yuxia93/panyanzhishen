const social = require('../../utils/social');
const cloud = require('../../utils/cloud');
const storage = require('../../utils/storage');
const routePoints = require('../../utils/route-points');
const routeVision = require('../../utils/route-vision');
const stickerUtil = require('../../utils/stickers');

const AUTO_VEL_Y = 0.0046;
const AUTO_VEL_X = 0.0012;
const DRAG_SENSITIVITY = 0.0072;
const DAMPING = 0.94;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

function mulMat3(a, b) {
  return [
    a[0] * b[0] + a[1] * b[3] + a[2] * b[6],
    a[0] * b[1] + a[1] * b[4] + a[2] * b[7],
    a[0] * b[2] + a[1] * b[5] + a[2] * b[8],

    a[3] * b[0] + a[4] * b[3] + a[5] * b[6],
    a[3] * b[1] + a[4] * b[4] + a[5] * b[7],
    a[3] * b[2] + a[4] * b[5] + a[5] * b[8],

    a[6] * b[0] + a[7] * b[3] + a[8] * b[6],
    a[6] * b[1] + a[7] * b[4] + a[8] * b[7],
    a[6] * b[2] + a[7] * b[5] + a[8] * b[8]
  ];
}

function orthonormalizeMat3(m) {
  let r0x = m[0], r0y = m[1], r0z = m[2];
  const l0 = Math.hypot(r0x, r0y, r0z) || 1;
  r0x /= l0; r0y /= l0; r0z /= l0;

  let r1x = m[3], r1y = m[4], r1z = m[5];
  const dot01 = r0x * r1x + r0y * r1y + r0z * r1z;
  r1x -= dot01 * r0x;
  r1y -= dot01 * r0y;
  r1z -= dot01 * r0z;
  const l1 = Math.hypot(r1x, r1y, r1z) || 1;
  r1x /= l1; r1y /= l1; r1z /= l1;

  const r2x = r0y * r1z - r0z * r1y;
  const r2y = r0z * r1x - r0x * r1z;
  const r2z = r0x * r1y - r0y * r1x;

  return [r0x, r0y, r0z, r1x, r1y, r1z, r2x, r2y, r2z];
}

function buildWireframeRings() {
  const rings = [];
  const segs = 48;
  [-38, 0, 38].forEach((deg) => {
    const rad = (deg * Math.PI) / 180;
    const y = Math.sin(rad);
    const r = Math.cos(rad);
    const pts = [];
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      pts.push({ bx: Math.cos(a) * r, by: y, bz: Math.sin(a) * r });
    }
    rings.push(pts);
  });
  [0, 45, 90, 135].forEach((deg) => {
    const lon = (deg * Math.PI) / 180;
    const cosL = Math.cos(lon);
    const sinL = Math.sin(lon);
    const pts = [];
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      pts.push({ bx: ca * cosL, by: sa, bz: ca * sinL });
    }
    rings.push(pts);
  });
  return rings;
}

function buildSphereNodes(routes) {
  const list = Array.isArray(routes) ? routes : [];
  const n = list.length;
  return list.map((route, i) => {
    let bx = 0, by = 0, bz = 1;
    if (n === 1) {
      bx = 0;
      by = 0;
      bz = 1;
    } else {
      by = 1 - ((i + 0.5) / n) * 2;
      const r = Math.sqrt(Math.max(0, 1 - by * by));
      const theta = GOLDEN_ANGLE * i;
      bx = Math.cos(theta) * r;
      bz = Math.sin(theta) * r;
    }
    const rawGym = String(route.gym || '岩馆').trim();
    const shortGym = rawGym.length > 5 ? `${rawGym.slice(0, 5)}…` : rawGym;
    const gradePart = route.grade || route.colorName || '线路';
    const isLead = route.routeType === 'lead';
    const isCertified = Boolean(route.isGymCertified);
    return {
      id: route.id,
      route,
      isLead,
      isCertified,
      typeLabel: isLead ? '难度' : '抱石',
      bx,
      by,
      bz,
      gradePart,
      shortGym,
      colorHex: route.colorHex || '#14B8A6',
      colorBorder: route.colorBorder || '#0D9488',
      hitBox: null
    };
  });
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function createDefaultAddForm() {
  const defaultColor = storage.HOLD_COLORS[3] || storage.HOLD_COLORS[0];
  const defaultGrade = storage.BOULDER_GRADES[3] || storage.BOULDER_GRADES[0];
  return {
    routeType: 'boulder',
    gym: '',
    grade: defaultGrade,
    colorName: defaultColor.name,
    colorHex: defaultColor.hex,
    colorBorder: defaultColor.border,
    images: [],
    routeDesc: ''
  };
}

function detectDesktopPreview() {
  try {
    const info = typeof wx.getDeviceInfo === 'function'
      ? wx.getDeviceInfo()
      : wx.getSystemInfoSync();
    const p = String((info && info.platform) || '').toLowerCase();
    return p === 'devtools' || p === 'windows' || p === 'mac';
  } catch (e) {
    return false;
  }
}

function enrichRouteItem(rt) {
  const isLead = rt.routeType === 'lead';
  return {
    ...rt,
    routeType: isLead ? 'lead' : 'boulder',
    routeTypeLabel: isLead ? '难度' : '抱石',
    routePoints: routePoints.calcRoutePoints(rt),
    completedTimeText: rt.completed
      ? routePoints.formatCompletedTime(rt.completedAt || rt.createdAt, rt.date)
      : ''
  };
}

Page({
  data: {
    loading: true,
    routes: [],
    pendingRoutes: [],
    completedRoutes: [],
    filteredCompletedRoutes: [],
    imageUrlMap: {},

    // 收集册书本状态
    showCollectionModal: false,
    bookTab: 'routes', // 'routes' | 'stats'
    collectionFilter: 'all', // 'all' | 'boulder' | 'lead'
    collectionGrade: '', // '' 表示全部等级
    collectionGradeIndex: 0,
    collectionGradeValues: [''],
    collectionGradePickerLabels: ['全部等级'],

    // 统计数据与规则（内嵌在收集册第 2 页）
    totalPoints: 0,
    minorPoints: 0,
    rankInfo: routePoints.getRankTheme(0),
    stats: routePoints.computeRouteStats([]),
    statsGradeTab: 'boulder',
    activeStatsBreakdown: [],
    showBookRules: false,
    rankThemes: routePoints.RANK_THEMES,
    boulderRules: routePoints.BOULDER_POINT_RULES,
    leadRules: routePoints.LEAD_POINT_RULES,

    // 悬浮详情与可编辑攀爬笔记
    selectedRoute: null,
    detailNotesDraft: '',
    detailNotesDirty: false,
    savingDetailNotes: false,

    // 新增线路表单
    showAddModal: false,
    submittingAdd: false,
    recognizingImage: false,
    recognizeHint: '',
    gymOptions: storage.PRESET_GYMS,
    holdColors: storage.HOLD_COLORS,
    currentGradeOptions: storage.BOULDER_GRADES,
    currentTapeGradeMap: storage.getGymTapeGradeMap(storage.PRESET_GYMS[0]),
    addGradeIndex: 3,
    addForm: createDefaultAddForm(),

    // 段位晋升动画弹窗
    showRankUpModal: false,
    rankUpData: null,

    // 贴纸掉落与多页贴纸板
    showStickerDropModal: false,
    droppedStickerInfo: null,
    showStickerBoardModal: false,
    stickerPageCapacity: stickerUtil.PAGE_CAPACITY,
    stickerPage: 0,
    stickerTotalPages: 1,
    stickerPageCount: 0,
    stickerPageFull: false,
    canGoNextStickerPage: false,
    guideFlipNext: false,
    unplacedStickerCount: 0,
    totalPlacedStickers: 0,
    unplacedStickers: [],
    currentPagePlacedStickers: [],
    selectedSticker: null,
    placingSticker: false,

    // 全屏弹窗开启时退让 Canvas 避免在模拟器或低端 WebView 中遮挡收集册
    isCanvasHidden: false
  },

  _canvas: null,
  _ctx: null,
  _canvasRect: { left: 0, top: 0, width: 375, height: 600 },
  _rafId: null,
  _running: false,
  _frameCount: 0,

  _rotMat: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  _velX: AUTO_VEL_X,
  _velY: AUTO_VEL_Y,
  _dragging: false,
  _touchStart: null,
  _lastTouch: null,
  _movedDist: 0,

  _wireframeRings: [],
  _nodes: [],
  _selectedId: '',
  _draftUploadedImages: [],
  _rankUpTimers: [],
  _stickerBoardRaw: { unplaced: {}, placed: [], unplacedTotal: 0, pageCapacity: stickerUtil.PAGE_CAPACITY },
  _pendingDroppedSticker: null,
  _newlyPlacedStickerId: '',
  _newlyPlacedTimer: null,
  _isDesktopPreview: false,
  _needReloadOnShow: false,

  onLoad() {
    this._isDesktopPreview = detectDesktopPreview();
    this._wireframeRings = buildWireframeRings();
    this._rotMat = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    this.loadRoutes();
  },

  onReady() {
    this.initCanvas();
  },

  onShow() {
    if (this._needReloadOnShow) {
      this._needReloadOnShow = false;
      this.loadRoutes();
      return;
    }
    this.syncSphereLoop();
  },

  onHide() {
    this.stopLoop();
  },

  onUnload() {
    this.stopLoop();
    this.clearRankUpTimers();
    if (this._newlyPlacedTimer) {
      clearTimeout(this._newlyPlacedTimer);
      this._newlyPlacedTimer = null;
    }
    if (this._draftUploadedImages.length > 0) {
      cloud.deleteCloudFiles(this._draftUploadedImages);
      this._draftUploadedImages = [];
    }
  },

  clearRankUpTimers() {
    this._rankUpTimers.forEach((id) => clearTimeout(id));
    this._rankUpTimers = [];
  },

  syncSphereLoop() {
    // 电脑端（开发者工具 / PC 微信）Canvas 为原生顶层窗口，无视 z-index，因此任何弹窗（含悬浮详情卡）打开时均需暂停并退让；
    // 手机端（iOS / Android）支持同层渲染，打开线路详情悬浮卡时背景星球保持丝滑旋转
    const blocked = Boolean(
      this.data.showCollectionModal ||
      this.data.showAddModal ||
      this.data.showRankUpModal ||
      this.data.showStickerBoardModal ||
      this.data.showStickerDropModal ||
      (this._isDesktopPreview && this.data.selectedRoute)
    );
    if (blocked) {
      this.stopLoop();
      if (!this.data.isCanvasHidden) {
        this.setData({ isCanvasHidden: true });
      }
    } else {
      if (this.data.isCanvasHidden) {
        this.setData({ isCanvasHidden: false });
      }
      if (this._canvas && !this._running) {
        this.renderFrame();
        this.startLoop();
      }
    }
  },

  buildGradeFilterOptions(completedRoutes, filterType) {
    if (filterType !== 'boulder' && filterType !== 'lead') {
      return { values: [''], labels: ['全部等级'] };
    }
    const baseGrades = filterType === 'lead' ? storage.ROUTE_GRADES : storage.BOULDER_GRADES;
    const countMap = {};
    completedRoutes.forEach((r) => {
      const rType = r.routeType === 'lead' ? 'lead' : 'boulder';
      if (rType !== filterType) return;
      const g = String(r.grade || '').trim();
      if (g) countMap[g] = (countMap[g] || 0) + 1;
    });

    const values = [''];
    const labels = ['全部等级'];
    baseGrades.forEach((g) => {
      values.push(g);
      labels.push(countMap[g] ? `${g}（${countMap[g]}条）` : g);
    });
    // 兼容非标准自定义等级
    Object.keys(countMap).forEach((g) => {
      if (!values.includes(g)) {
        values.push(g);
        labels.push(`${g}（${countMap[g]}条）`);
      }
    });
    return { values, labels };
  },

  filterCompletedRoutes(completedRoutes, filterType, selectedGrade) {
    return completedRoutes.filter((r) => {
      const rType = r.routeType === 'lead' ? 'lead' : 'boulder';
      if (filterType === 'boulder' && rType !== 'boulder') return false;
      if (filterType === 'lead' && rType !== 'lead') return false;
      if (selectedGrade && String(r.grade || '').trim() !== selectedGrade) return false;
      return true;
    });
  },

  applyRouteLists(allRoutes) {
    const list = (Array.isArray(allRoutes) ? allRoutes : []).map(enrichRouteItem);
    const pendingRoutes = list.filter((r) => !r.completed);
    // 已完攀按完成时间倒序排列（刚完攀的排最前）
    const completedRoutes = list
      .filter((r) => r.completed)
      .sort((a, b) => (b.completedAt || b.createdAt || 0) - (a.completedAt || a.createdAt || 0));

    const filterType = this.data.collectionFilter || 'all';
    const { values, labels } = this.buildGradeFilterOptions(completedRoutes, filterType);
    let selectedGrade = this.data.collectionGrade || '';
    let gradeIdx = values.indexOf(selectedGrade);
    if (gradeIdx < 0) {
      selectedGrade = '';
      gradeIdx = 0;
    }

    const filteredCompletedRoutes = this.filterCompletedRoutes(completedRoutes, filterType, selectedGrade);
    const stats = routePoints.computeRouteStats(list);
    let statsGradeTab = this.data.statsGradeTab || 'boulder';
    if (statsGradeTab === 'boulder' && stats.boulderCount === 0 && stats.leadCount > 0) {
      statsGradeTab = 'lead';
    }
    const activeStatsBreakdown = statsGradeTab === 'lead' ? stats.leadBreakdown : stats.boulderBreakdown;

    this._nodes = buildSphereNodes(pendingRoutes);
    this.setData({
      routes: list,
      pendingRoutes,
      completedRoutes,
      filteredCompletedRoutes,
      collectionGrade: selectedGrade,
      collectionGradeIndex: gradeIdx,
      collectionGradeValues: values,
      collectionGradePickerLabels: labels,
      totalPoints: stats.totalPoints,
      minorPoints: stats.minorPoints,
      rankInfo: stats.rankInfo,
      stats,
      statsGradeTab,
      activeStatsBreakdown,
      loading: false
    });
    return stats;
  },

  applyStickerBoardState(rawBoard, targetPage = null, newlyPlacedId = '') {
    const board = rawBoard || { unplaced: {}, placed: [], unplacedTotal: 0, pageCapacity: stickerUtil.PAGE_CAPACITY };
    this._stickerBoardRaw = board;

    const placedAll = Array.isArray(board.placed) ? board.placed : [];
    const maxUsedPage = placedAll.reduce((m, item) => Math.max(m, Number(item.p) || 0), 0);
    const maxUsedPageCount = placedAll.filter((item) => (Number(item.p) || 0) === maxUsedPage).length;
    // 最后一页只要已有贴纸（尤其贴满 20/20 时），就允许翻到下一页空白页继续贴
    const maxAllowedPage = maxUsedPageCount > 0 ? Math.min(49, maxUsedPage + 1) : maxUsedPage;

    const rawPage = targetPage === null ? this.data.stickerPage : Number(targetPage);
    const page = Math.max(0, Math.min(maxAllowedPage, Number.isNaN(rawPage) ? 0 : rawPage));
    const totalPages = Math.max(page + 1, maxUsedPage + 1);

    const pagePlaced = placedAll
      .filter((item) => (Number(item.p) || 0) === page)
      .map((item) => stickerUtil.buildPlacedViewItem(item, newlyPlacedId));

    const capacity = Number(board.pageCapacity) || stickerUtil.PAGE_CAPACITY;
    const isFull = pagePlaced.length >= capacity;
    const unplacedList = stickerUtil.buildUnplacedList(board.unplaced);
    const unplacedTotal = stickerUtil.calcTotalUnplaced(board.unplaced);

    // 同步当前选中的待贴贴纸剩余数（若已贴完最后一张则取消选中）
    let nextSelected = this.data.selectedSticker;
    if (nextSelected) {
      const match = unplacedList.find((u) => u.key === nextSelected.key);
      nextSelected = match || null;
    }

    this.setData({
      stickerPageCapacity: capacity,
      stickerPage: page,
      stickerTotalPages: totalPages,
      stickerPageCount: pagePlaced.length,
      stickerPageFull: isFull,
      canGoNextStickerPage: page < maxAllowedPage,
      guideFlipNext: isFull ? this.data.guideFlipNext : false,
      unplacedStickerCount: unplacedTotal,
      totalPlacedStickers: placedAll.length,
      unplacedStickers: unplacedList,
      currentPagePlacedStickers: pagePlaced,
      selectedSticker: nextSelected
    });
  },

  async loadRoutes() {
    this.setData({ loading: true });
    try {
      const [routesRes, stickerRes] = await Promise.all([
        social.listMyRoutes(),
        social.getStickerBoard().catch(() => null)
      ]);
      const loadedRoutes = routesRes.routes || [];
      this.applyRouteLists(loadedRoutes);
      this._hydrateRouteImageUrls(loadedRoutes);
      if (stickerRes && stickerRes.stickerBoard) {
        this.applyStickerBoardState(stickerRes.stickerBoard, 0);
      }
      this.syncSphereLoop();
    } catch (err) {
      console.warn('[route-sphere] loadRoutes failed:', err);
      this.applyRouteLists([]);
    }
  },

  initCanvas() {
    const query = wx.createSelectorQuery().in(this);
    query
      .select('#sphereCanvas')
      .fields({ node: true, size: true, rect: true })
      .exec((res) => {
        const info = res && res[0];
        if (!info || !info.node) return;

        const canvas = info.node;
        const ctx = canvas.getContext('2d');
        const winInfo = typeof wx.getWindowInfo === 'function'
          ? wx.getWindowInfo()
          : wx.getSystemInfoSync();
        const dpr = Math.min(3, (winInfo && winInfo.pixelRatio) || 2);

        const width = info.width || 375;
        const height = info.height || 600;
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
        ctx.scale(dpr, dpr);

        this._canvas = canvas;
        this._ctx = ctx;
        this._canvasRect = {
          left: info.left || 0,
          top: info.top || 0,
          width,
          height
        };
        this.syncSphereLoop();
      });
  },

  startLoop() {
    if (!this._canvas || this._running) return;
    this._running = true;
    const tick = () => {
      if (!this._running) return;
      this.stepPhysics();
      this.renderFrame();
      this._rafId = this._canvas.requestAnimationFrame(tick);
    };
    this._rafId = this._canvas.requestAnimationFrame(tick);
  },

  stopLoop() {
    this._running = false;
    if (this._canvas && this._rafId !== null) {
      try {
        this._canvas.cancelAnimationFrame(this._rafId);
      } catch (e) {
        // ignore
      }
      this._rafId = null;
    }
  },

  stepPhysics() {
    if (!this._dragging) {
      this._velX = this._velX * DAMPING + AUTO_VEL_X * (1 - DAMPING);
      this._velY = this._velY * DAMPING + AUTO_VEL_Y * (1 - DAMPING);
      this.applyRotation(this._velX, this._velY);
    }
  },

  applyRotation(angleX, angleY) {
    if (Math.abs(angleX) < 1e-6 && Math.abs(angleY) < 1e-6) return;
    const cy = Math.cos(angleY);
    const sy = Math.sin(angleY);
    const ry = [cy, 0, sy, 0, 1, 0, -sy, 0, cy];

    const cx = Math.cos(angleX);
    const sx = Math.sin(angleX);
    const rx = [1, 0, 0, 0, cx, -sx, 0, sx, cx];

    this._rotMat = mulMat3(rx, mulMat3(ry, this._rotMat));
    this._frameCount += 1;
    if (this._frameCount % 120 === 0) {
      this._rotMat = orthonormalizeMat3(this._rotMat);
    }
  },

  projectPoint(bx, by, bz, centerX, centerY, radius, fov) {
    const m = this._rotMat;
    const x = m[0] * bx + m[1] * by + m[2] * bz;
    const y = m[3] * bx + m[4] * by + m[5] * bz;
    const z = m[6] * bx + m[7] * by + m[8] * bz;
    const scale = fov / (fov - z * radius);
    return {
      x,
      y,
      z,
      scale,
      px: centerX + x * radius * scale,
      py: centerY + y * radius * scale
    };
  },

  renderFrame() {
    const ctx = this._ctx;
    if (!ctx) return;
    const { width, height } = this._canvasRect;
    ctx.clearRect(0, 0, width, height);

    const centerX = width / 2;
    const centerY = height * 0.46;
    const radius = Math.min(width, height * 0.84) * 0.36;
    const fov = radius * 3.15;

    const halo = ctx.createRadialGradient(centerX, centerY, radius * 0.15, centerX, centerY, radius * 1.32);
    halo.addColorStop(0, 'rgba(20, 184, 166, 0.11)');
    halo.addColorStop(0.65, 'rgba(56, 189, 248, 0.06)');
    halo.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(centerX, centerY, radius * 1.32, 0, Math.PI * 2);
    ctx.fill();

    ctx.lineWidth = 1;
    for (let rIdx = 0; rIdx < this._wireframeRings.length; rIdx++) {
      const pts = this._wireframeRings[rIdx];
      let prev = this.projectPoint(pts[0].bx, pts[0].by, pts[0].bz, centerX, centerY, radius, fov);
      for (let i = 1; i < pts.length; i++) {
        const cur = this.projectPoint(pts[i].bx, pts[i].by, pts[i].bz, centerX, centerY, radius, fov);
        const midZ = (prev.z + cur.z) * 0.5;
        const alpha = midZ >= 0 ? 0.14 : 0.05;
        ctx.strokeStyle = `rgba(13, 148, 136, ${alpha})`;
        ctx.beginPath();
        ctx.moveTo(prev.px, prev.py);
        ctx.lineTo(cur.px, cur.py);
        ctx.stroke();
        prev = cur;
      }
    }

    if (!this._nodes || this._nodes.length === 0) return;

    const projected = this._nodes.map((node) => {
      const p = this.projectPoint(node.bx, node.by, node.bz, centerX, centerY, radius, fov);
      return { node, ...p };
    });
    projected.sort((a, b) => a.z - b.z);

    const selectedId = this._selectedId;
    const isDense = projected.length >= 25;

    for (let i = 0; i < projected.length; i++) {
      const item = projected[i];
      const { node, px, py, z, scale } = item;
      const depthNorm = (z + 1) * 0.5;
      const alpha = 0.28 + 0.72 * depthNorm;

      if (selectedId && node.id === selectedId) {
        node.hitBox = null;
        ctx.save();
        ctx.globalAlpha = 0.45 * alpha;
        ctx.strokeStyle = node.isLead ? '#0284C7' : '#0D9488';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.arc(px, py, Math.max(8, 11 * scale), 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
        continue;
      }

      const fontSize = Math.max(9.5, (isDense ? 10.5 : 11.8) * scale);
      const dotR = Math.max(4.5, (isDense ? 5.2 : 6.2) * scale);
      const padX = Math.max(7, 9 * scale);
      const padY = Math.max(4.5, 5.6 * scale);
      const gap = Math.max(4.5, 5.8 * scale);

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.font = `500 ${fontSize.toFixed(1)}px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif`;

      const certPrefix = node.isCertified ? '✦ ' : '';
      const labelText = isDense
        ? `${certPrefix}${node.gradePart} · ${node.shortGym}`
        : `${certPrefix}${node.typeLabel} ${node.gradePart} · ${node.shortGym}`;
      const textWidth = ctx.measureText(labelText).width;
      const pillW = padX * 2 + dotR * 2 + gap + textWidth;
      const pillH = Math.max(dotR * 2 + padY * 1.4, fontSize + padY * 2);
      const x0 = px - pillW / 2;
      const y0 = py - pillH / 2;

      if (z > 0.1) {
        ctx.shadowColor = node.isCertified
          ? 'rgba(217, 119, 6, 0.2)'
          : (node.isLead ? 'rgba(2, 132, 199, 0.16)' : 'rgba(13, 148, 136, 0.16)');
        ctx.shadowBlur = 10 * scale;
        ctx.shadowOffsetY = 3 * scale;
      }

      drawRoundedRect(ctx, x0, y0, pillW, pillH, pillH / 2);
      ctx.fillStyle = node.isCertified ? 'rgba(255, 251, 235, 0.96)' : 'rgba(255, 255, 255, 0.94)';
      ctx.fill();

      ctx.shadowColor = 'transparent';
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;

      ctx.lineWidth = Math.max(1, (node.isCertified ? 1.5 : 1.2) * scale);
      if (node.isCertified) {
        ctx.strokeStyle = z > 0.2 ? 'rgba(217, 119, 6, 0.65)' : 'rgba(252, 211, 77, 0.8)';
      } else if (node.isLead) {
        ctx.strokeStyle = z > 0.2 ? 'rgba(2, 132, 199, 0.42)' : 'rgba(186, 224, 253, 0.78)';
      } else {
        ctx.strokeStyle = z > 0.2 ? 'rgba(20, 184, 166, 0.38)' : 'rgba(203, 224, 219, 0.72)';
      }
      ctx.stroke();

      const orbX = x0 + padX + dotR;
      const orbY = py;
      ctx.beginPath();
      ctx.arc(orbX, orbY, dotR, 0, Math.PI * 2);
      ctx.fillStyle = node.colorHex;
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = node.colorBorder;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(orbX - dotR * 0.28, orbY - dotR * 0.28, dotR * 0.26, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
      ctx.fill();

      ctx.fillStyle = '#1F2D3D';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';
      ctx.fillText(labelText, orbX + dotR + gap, py + 0.5);

      ctx.restore();

      node.hitBox = { x: x0, y: y0, w: pillW, h: pillH, z };
    }
  },

  getTouchPoint(e) {
    const t = (e.touches && e.touches[0]) || (e.changedTouches && e.changedTouches[0]);
    if (!t) return null;
    const x = typeof t.x === 'number' ? t.x : (t.clientX - this._canvasRect.left);
    const y = typeof t.y === 'number' ? t.y : (t.clientY - this._canvasRect.top);
    return { x, y };
  },

  onCanvasTouchStart(e) {
    if (this.data.isCanvasHidden) return;
    const pt = this.getTouchPoint(e);
    if (!pt) return;
    this._dragging = true;
    this._touchStart = { ...pt, time: Date.now() };
    this._lastTouch = pt;
    this._movedDist = 0;
  },

  onCanvasTouchMove(e) {
    if (!this._dragging || !this._lastTouch || this.data.isCanvasHidden) return;
    const pt = this.getTouchPoint(e);
    if (!pt) return;

    const dx = pt.x - this._lastTouch.x;
    const dy = pt.y - this._lastTouch.y;
    this._movedDist += Math.hypot(dx, dy);
    this._lastTouch = pt;

    const dAngleY = dx * DRAG_SENSITIVITY;
    const dAngleX = -dy * DRAG_SENSITIVITY;
    this._velY = dAngleY;
    this._velX = dAngleX;
    this.applyRotation(dAngleX, dAngleY);
  },

  onCanvasTouchEnd(e) {
    const wasDragging = this._dragging;
    this._dragging = false;
    if (!wasDragging || !this._touchStart) return;

    const pt = this.getTouchPoint(e) || this._lastTouch;
    const duration = Date.now() - this._touchStart.time;
    const isTap = this._movedDist < 12 && duration < 380;

    this._touchStart = null;
    this._lastTouch = null;

    if (isTap && pt) {
      this.handleTap(pt.x, pt.y);
    }
  },

  handleTap(tx, ty) {
    const pad = 10;
    let bestNode = null;
    let bestZ = -Infinity;

    for (let i = 0; i < this._nodes.length; i++) {
      const node = this._nodes[i];
      const box = node.hitBox;
      if (!box) continue;
      if (
        tx >= box.x - pad &&
        tx <= box.x + box.w + pad &&
        ty >= box.y - pad &&
        ty <= box.y + box.h + pad
      ) {
        if (box.z > bestZ) {
          bestZ = box.z;
          bestNode = node;
        }
      }
    }

    if (bestNode) {
      this._selectedId = bestNode.id;
      this.setData({
        selectedRoute: bestNode.route,
        detailNotesDraft: bestNode.route.notes || '',
        detailNotesDirty: false,
        savingDetailNotes: false
      });
      this.syncSphereLoop();
    } else if (this._selectedId) {
      this.closeDetail();
    }
  },

  closeDetail() {
    this._selectedId = '';
    this.setData({
      selectedRoute: null,
      detailNotesDraft: '',
      detailNotesDirty: false,
      savingDetailNotes: false
    });
    this.syncSphereLoop();
  },

  onDetailNotesInput(e) {
    const val = e.detail.value || '';
    const orig = (this.data.selectedRoute && this.data.selectedRoute.notes) || '';
    this.setData({
      detailNotesDraft: val,
      detailNotesDirty: val.trim() !== orig.trim()
    });
  },

  async saveDetailNotes() {
    const rt = this.data.selectedRoute;
    if (!rt || !rt.id || this.data.savingDetailNotes) return;

    this.setData({ savingDetailNotes: true });
    wx.showLoading({ title: '保存笔记中...', mask: true });
    let ok = false;
    let errText = '保存失败，请重试';
    try {
      const res = await social.updateSavedRouteNotes(rt.id, this.data.detailNotesDraft);
      const updated = enrichRouteItem(res.route || { ...rt, notes: this.data.detailNotesDraft.trim() });
      const nextAll = this.data.routes.map((item) => (item.id === rt.id ? updated : item));
      this.applyRouteLists(nextAll);
      this.setData({
        selectedRoute: updated,
        detailNotesDraft: updated.notes || '',
        detailNotesDirty: false
      });
      ok = true;
    } catch (err) {
      console.error('[route-sphere] updateSavedRouteNotes failed:', err);
      if (err && err.message) errText = err.message;
    } finally {
      this.setData({ savingDetailNotes: false });
      wx.hideLoading();
    }
    wx.showToast({
      title: ok ? '笔记已保存' : errText,
      icon: ok ? 'success' : 'none'
    });
  },

  // ================= 炫酷段位晋升动画弹窗 =================
  triggerRankUpCelebration(fromRank, toRank) {
    this.clearRankUpTimers();
    const fromTheme = routePoints.getRankTheme(fromRank);
    const toTheme = routePoints.getRankTheme(toRank);

    this.setData({
      showRankUpModal: true,
      showCollectionModal: false,
      rankUpData: {
        fromTheme,
        toTheme,
        phase: 'from'
      }
    });
    this.syncSphereLoop();

    const t1 = setTimeout(() => {
      if (!this.data.showRankUpModal) return;
      this.setData({ 'rankUpData.phase': 'morph' });
    }, 480);

    const t2 = setTimeout(() => {
      if (!this.data.showRankUpModal) return;
      this.setData({ 'rankUpData.phase': 'done' });
    }, 1150);

    this._rankUpTimers.push(t1, t2);
  },

  closeRankUpModal() {
    this.clearRankUpTimers();
    this.setData({
      showRankUpModal: false,
      rankUpData: null
    });
    if (this._pendingDroppedSticker) {
      const drop = this._pendingDroppedSticker;
      this._pendingDroppedSticker = null;
      this.showStickerDropAnimation(drop);
      return;
    }
    this.syncSphereLoop();
  },

  openBookFromRankUp() {
    this.clearRankUpTimers();
    this._pendingDroppedSticker = null;
    this.setData({
      showRankUpModal: false,
      rankUpData: null,
      showCollectionModal: true,
      bookTab: 'routes'
    });
    this.syncSphereLoop();
  },

  showStickerDropAnimation(droppedSticker) {
    if (!droppedSticker || !droppedSticker.key) return;
    const meta = stickerUtil.getStickerMeta(droppedSticker.key);
    this.setData({
      showStickerDropModal: true,
      droppedStickerInfo: meta
    });
    this.syncSphereLoop();
  },

  closeStickerDropModal() {
    this.setData({
      showStickerDropModal: false,
      droppedStickerInfo: null
    });
    this.syncSphereLoop();
  },

  openStickerBoardFromDrop() {
    const info = this.data.droppedStickerInfo;
    const preselectKey = info ? info.key : '';
    this.setData({
      showStickerDropModal: false,
      droppedStickerInfo: null
    });
    this.openStickerBoard(preselectKey);
  },

  async toggleSelectedCompleted() {
    const rt = this.data.selectedRoute;
    if (!rt || !rt.id) return;
    const targetCompleted = !rt.completed;
    const prevRank = (this.data.rankInfo && this.data.rankInfo.rank) || 0;

    wx.showLoading({ title: targetCompleted ? '收录中...' : '移回中...', mask: true });
    let ok = false;
    let promotedTo = -1;
    let droppedSticker = null;
    let errText = '操作失败，请重试';
    try {
      const res = await social.updateSavedRouteStatus(rt.id, targetCompleted);
      const updated = res.route || {
        ...rt,
        completed: targetCompleted,
        completedAt: targetCompleted ? Date.now() : 0
      };
      const nextAll = this.data.routes.map((item) => (item.id === rt.id ? updated : item));
      this._selectedId = '';
      this.setData({ selectedRoute: null, detailNotesDraft: '', detailNotesDirty: false });
      const newStats = this.applyRouteLists(nextAll);
      this.syncSphereLoop();
      if (targetCompleted && newStats && newStats.rank > prevRank) {
        promotedTo = newStats.rank;
      }
      if (res && res.stickerBoard) {
        this.applyStickerBoardState(res.stickerBoard);
      }
      if (targetCompleted && res && res.droppedSticker && res.droppedSticker.key) {
        droppedSticker = res.droppedSticker;
      }
      ok = true;
    } catch (err) {
      console.error('[route-sphere] updateSavedRouteStatus failed:', err);
      if (err && err.message) errText = err.message;
    } finally {
      wx.hideLoading();
    }

    if (!ok) {
      wx.showToast({ title: errText, icon: 'none' });
      return;
    }
    if (promotedTo > prevRank) {
      this._pendingDroppedSticker = droppedSticker;
      this.triggerRankUpCelebration(prevRank, promotedTo);
    } else if (droppedSticker) {
      this.showStickerDropAnimation(droppedSticker);
    } else {
      wx.showToast({
        title: targetCompleted ? '已收入收集册' : '已移回星球',
        icon: 'success'
      });
    }
  },

  deleteSelectedRoute() {
    const rt = this.data.selectedRoute;
    if (!rt || !rt.id) return;
    this.confirmDeleteRoute(rt.id, true);
  },

  confirmDeleteRoute(id, closeAfter) {
    wx.showModal({
      title: '删除线路',
      content: '确认删除这条线路吗？',
      confirmColor: '#DC2626',
      success: async (res) => {
        if (!res.confirm) return;
        wx.showLoading({ title: '删除中...', mask: true });
        let ok = false;
        try {
          await social.deleteSavedRoute(id);
          const nextAll = this.data.routes.filter((r) => r.id !== id);
          if (closeAfter || this._selectedId === id) {
            this._selectedId = '';
            this.setData({ selectedRoute: null, detailNotesDraft: '', detailNotesDirty: false });
            this.syncSphereLoop();
          }
          this.applyRouteLists(nextAll);
          ok = true;
        } catch (err) {
          console.error('[route-sphere] deleteSavedRoute failed:', err);
        } finally {
          wx.hideLoading();
        }
        wx.showToast({
          title: ok ? '已删除' : '删除失败，请重试',
          icon: ok ? 'success' : 'none'
        });
      }
    });
  },

  async previewRouteImage(e) {
    const rt = this.data.selectedRoute;
    const rawUrls = (rt && rt.images) || [];
    const currentRaw = e.currentTarget.dataset.url;
    if (!rawUrls.length) return;
    const idx = Math.max(0, rawUrls.indexOf(currentRaw));
    const resolved = await cloud.resolveImageUrls(rawUrls);
    wx.previewImage({
      current: resolved[idx] || currentRaw,
      urls: resolved
    });
  },

  // ================= 新增线路弹窗 =================
  openAddModal() {
    if (this.data.routes.length >= social.MAX_SAVED_ROUTES) {
      wx.showToast({ title: `最多保存 ${social.MAX_SAVED_ROUTES} 条线路`, icon: 'none' });
      return;
    }
    this._draftUploadedImages = [];
    this._selectedId = '';
    this._userTouchedColor = false;
    this._userTouchedGrade = false;
    this._recognizeSeq = (this._recognizeSeq || 0) + 1;
    const defForm = createDefaultAddForm();
    this.setData({
      showAddModal: true,
      selectedRoute: null,
      showCollectionModal: false,
      recognizingImage: false,
      recognizeHint: '',
      currentGradeOptions: storage.BOULDER_GRADES,
      currentTapeGradeMap: storage.getGymTapeGradeMap(defForm.gym),
      addGradeIndex: 3,
      addForm: defForm
    });
    this.syncSphereLoop();
  },

  closeAddModal() {
    this._recognizeSeq = (this._recognizeSeq || 0) + 1;
    if (this._draftUploadedImages.length > 0) {
      cloud.deleteCloudFiles(this._draftUploadedImages);
      this._draftUploadedImages = [];
    }
    this.setData({ showAddModal: false, recognizingImage: false, recognizeHint: '' });
    this.syncSphereLoop();
  },

  selectRouteType(e) {
    const type = e.currentTarget.dataset.type === 'lead' ? 'lead' : 'boulder';
    const options = type === 'lead' ? storage.ROUTE_GRADES : storage.BOULDER_GRADES;
    const defaultIdx = type === 'lead' ? Math.min(4, options.length - 1) : Math.min(3, options.length - 1);
    this._userTouchedGrade = true;
    this.setData({
      currentGradeOptions: options,
      addGradeIndex: defaultIdx,
      'addForm.routeType': type,
      'addForm.grade': options[defaultIdx]
    });
  },

  pickAddGym(e) {
    const gym = e.currentTarget.dataset.gym;
    this.setData({
      'addForm.gym': gym,
      currentTapeGradeMap: storage.getGymTapeGradeMap(gym)
    });
  },

  onAddGymInput(e) {
    const gym = e.detail.value;
    this.setData({
      'addForm.gym': gym,
      currentTapeGradeMap: storage.getGymTapeGradeMap(gym)
    });
  },

  onAddGradeChange(e) {
    const idx = Number(e.detail.value);
    const grade = this.data.currentGradeOptions[idx] || '';
    this._userTouchedGrade = true;
    this.setData({
      addGradeIndex: idx,
      'addForm.grade': grade
    });
  },

  pickTapeGrade(e) {
    const grade = e.currentTarget.dataset.grade;
    if (!grade) return;
    const idx = storage.BOULDER_GRADES.indexOf(grade);
    if (idx < 0) return;
    this._userTouchedGrade = true;
    this.setData({
      currentGradeOptions: storage.BOULDER_GRADES,
      addGradeIndex: idx,
      'addForm.routeType': 'boulder',
      'addForm.grade': grade
    });
  },

  selectAddColor(e) {
    const idx = Number(e.currentTarget.dataset.idx);
    const c = this.data.holdColors[idx];
    if (!c) return;
    this._userTouchedColor = true;
    this.setData({
      'addForm.colorName': c.name,
      'addForm.colorHex': c.hex,
      'addForm.colorBorder': c.border
    });
  },

  async _autoRecognizeUploadedImage(localFilePath) {
    if (!localFilePath) return;
    const seq = (this._recognizeSeq = (this._recognizeSeq || 0) + 1);
    this.setData({ recognizingImage: true, recognizeHint: '正在自动识别画圈岩点颜色与贴条难度...' });
    try {
      const res = await routeVision.recognizeLocalRouteImage(
        localFilePath,
        this.data.addForm.gym,
        this.data.addForm.routeType
      );
      if (seq !== this._recognizeSeq || !this.data.showAddModal) return;

      // 普通用户不具管理员权限时静默跳过，不显示报错提示
      if (res && res.denied) {
        this.setData({ recognizingImage: false, recognizeHint: '' });
        return;
      }

      const patch = { recognizingImage: false };
      const parts = [];

      if (res && res.colorName && !this._userTouchedColor) {
        const matched = this.data.holdColors.find((c) => c.name === res.colorName);
        if (matched) {
          patch['addForm.colorName'] = matched.name;
          patch['addForm.colorHex'] = matched.hex;
          patch['addForm.colorBorder'] = matched.border;
          parts.push(`${matched.name}岩点`);
        }
      }

      if (
        res &&
        res.grade &&
        this.data.addForm.routeType !== 'lead' &&
        !this._userTouchedGrade
      ) {
        const gIdx = storage.BOULDER_GRADES.indexOf(res.grade);
        if (gIdx >= 0) {
          patch.currentGradeOptions = storage.BOULDER_GRADES;
          patch.addGradeIndex = gIdx;
          patch['addForm.grade'] = res.grade;
          parts.push(res.tapeColor ? `${res.tapeColor.slice(0, 1)}条(${res.grade})` : res.grade);
        }
      }

      patch.recognizeHint = parts.length > 0
        ? `已自动识别：${parts.join(' · ')}，可手动修改`
        : (res && res.reason ? `${res.reason}（可手动修改）` : '未识别出明确岩点/贴条，已使用默认值，可手动修改');
      if (parts.length === 0 && res && res.reason) {
        console.warn('[route-sphere] recognizeLocalRouteImage reason:', res.reason);
      }
      this.setData(patch);
    } catch (err) {
      if (seq !== this._recognizeSeq || !this.data.showAddModal) return;
      console.warn('[route-sphere] recognizeLocalRouteImage failed:', err);
      this.setData({
        recognizingImage: false,
        recognizeHint: '自动识别暂不可用，已使用默认值，可手动修改'
      });
    }
  },

  onAddRouteDescInput(e) {
    this.setData({ 'addForm.routeDesc': e.detail.value });
  },

  chooseAddImages() {
    const remain = 3 - this.data.addForm.images.length;
    if (remain <= 0) return;
    wx.chooseMedia({
      count: remain,
      mediaType: ['image'],
      sizeType: ['original'],
      sourceType: ['album', 'camera'],
      success: async (res) => {
        const files = res.tempFiles || [];
        if (files.length === 0) return;
        wx.showLoading({ title: '上传中...', mask: true });
        let errText = '';
        try {
          const localMapPatch = {};
          const uploaded = await Promise.all(
            files.map(async (f) => {
              const fileID = await cloud.uploadImage(f.tempFilePath, 'route');
              if (fileID && f.tempFilePath) {
                cloud.primeImageUrlCache(fileID, f.tempFilePath);
                localMapPatch[fileID] = f.tempFilePath;
              }
              return fileID;
            })
          );
          const valid = uploaded.filter(Boolean);
          const hadImagesBefore = this.data.addForm.images.length > 0;
          this._draftUploadedImages = [...this._draftUploadedImages, ...valid];
          this.setData({
            'addForm.images': [...this.data.addForm.images, ...valid],
            imageUrlMap: { ...this.data.imageUrlMap, ...localMapPatch }
          });
          if (!hadImagesBefore && files[0] && files[0].tempFilePath) {
            this._autoRecognizeUploadedImage(files[0].tempFilePath);
          }
        } catch (err) {
          console.error('[route-sphere] uploadImage failed:', err);
          errText = cloud.formatCloudError(err, '图片上传失败');
        } finally {
          wx.hideLoading();
        }
        if (errText) {
          wx.showToast({ title: errText, icon: 'none', duration: 2600 });
        }
      },
      fail: (err) => {
        const msg = String((err && err.errMsg) || '');
        if (msg.includes('cancel')) return;
        wx.showToast({ title: '无法打开相册，请检查权限', icon: 'none' });
      }
    });
  },

  removeAddImage(e) {
    const idx = Number(e.currentTarget.dataset.idx);
    const next = [...this.data.addForm.images];
    const [removed] = next.splice(idx, 1);
    if (removed && this._draftUploadedImages.includes(removed)) {
      cloud.deleteCloudFiles([removed]);
      this._draftUploadedImages = this._draftUploadedImages.filter((u) => u !== removed);
    }
    this.setData({ 'addForm.images': next });
  },

  async previewAddImage(e) {
    const rawUrls = this.data.addForm.images || [];
    const currentRaw = e.currentTarget.dataset.url;
    const idx = Math.max(0, rawUrls.indexOf(currentRaw));
    const resolved = await cloud.resolveImageUrls(rawUrls);
    wx.previewImage({
      current: resolved[idx] || currentRaw,
      urls: resolved
    });
  },

  async submitAddRoute() {
    if (this.data.submittingAdd) return;
    const form = this.data.addForm;
    const gym = String(form.gym || '').trim();
    if (!gym) {
      wx.showToast({ title: '请选择或输入岩馆', icon: 'none' });
      return;
    }

    this.setData({ submittingAdd: true });
    wx.showLoading({ title: '保存中...', mask: true });
    let ok = false;
    let errText = '保存失败，请重试';
    try {
      const res = await social.saveRouteCard({
        routeType: form.routeType,
        gym,
        grade: form.grade,
        colorName: form.colorName,
        colorHex: form.colorHex,
        colorBorder: form.colorBorder,
        images: form.images,
        routeDesc: form.routeDesc,
        notes: '',
        date: storage.formatDate(),
        completed: false
      });
      const created = res.route;
      this._draftUploadedImages = [];
      this.setData({ showAddModal: false });
      if (created) {
        this.applyRouteLists([created, ...this.data.routes]);
      } else {
        await this.loadRoutes();
      }
      this.syncSphereLoop();
      ok = true;
    } catch (err) {
      console.error('[route-sphere] saveRouteCard failed:', err);
      if (err && err.message) errText = err.message;
    } finally {
      this.setData({ submittingAdd: false });
      wx.hideLoading();
    }
    wx.showToast({
      title: ok ? '已加入星球' : errText,
      icon: ok ? 'success' : 'none',
      duration: ok ? 1600 : 2600
    });
  },

  // ================= 精装书「线路收集册」（打开暂停星球，关闭恢复） =================
  openCollectionModal() {
    this._selectedId = '';
    this.setData({
      selectedRoute: null,
      showCollectionModal: true,
      bookTab: 'routes'
    });
    this.syncSphereLoop();
  },

  openGymRoutes() {
    this._needReloadOnShow = true;
    wx.navigateTo({
      url: '/pages/gym-routes/gym-routes'
    });
  },

  openBookStats() {
    this._selectedId = '';
    this.setData({
      selectedRoute: null,
      showCollectionModal: true,
      bookTab: 'stats'
    });
    this.syncSphereLoop();
  },

  closeCollectionModal() {
    this.setData({ showCollectionModal: false });
    this.syncSphereLoop();
  },

  switchBookTab(e) {
    const tab = e.currentTarget.dataset.tab === 'stats' ? 'stats' : 'routes';
    this.setData({ bookTab: tab });
  },

  setCollectionFilter(e) {
    const filter = e.currentTarget.dataset.filter || 'all';
    const completed = this.data.completedRoutes || [];
    const { values, labels } = this.buildGradeFilterOptions(completed, filter);
    const filtered = this.filterCompletedRoutes(completed, filter, '');
    this.setData({
      collectionFilter: filter,
      collectionGrade: '',
      collectionGradeIndex: 0,
      collectionGradeValues: values,
      collectionGradePickerLabels: labels,
      filteredCompletedRoutes: filtered
    });
  },

  onCollectionGradeChange(e) {
    const idx = Number(e.detail.value) || 0;
    const grade = this.data.collectionGradeValues[idx] || '';
    const filtered = this.filterCompletedRoutes(
      this.data.completedRoutes || [],
      this.data.collectionFilter,
      grade
    );
    this.setData({
      collectionGradeIndex: idx,
      collectionGrade: grade,
      filteredCompletedRoutes: filtered
    });
  },

  switchStatsGradeTab(e) {
    const tab = e.currentTarget.dataset.tab === 'lead' ? 'lead' : 'boulder';
    const stats = this.data.stats;
    this.setData({
      statsGradeTab: tab,
      activeStatsBreakdown: tab === 'lead' ? stats.leadBreakdown : stats.boulderBreakdown
    });
  },

  toggleBookRules() {
    this.setData({ showBookRules: !this.data.showBookRules });
  },

  openCompletedDetail(e) {
    const id = e.currentTarget.dataset.id;
    const rt = (this.data.completedRoutes || []).find((r) => r.id === id);
    if (!rt) return;
    this.setData({
      showCollectionModal: false,
      selectedRoute: rt,
      detailNotesDraft: rt.notes || '',
      detailNotesDirty: false,
      savingDetailNotes: false
    });
    this.syncSphereLoop();
  },

  async restoreToSphere(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    wx.showLoading({ title: '移回中...', mask: true });
    let ok = false;
    try {
      const res = await social.updateSavedRouteStatus(id, false);
      const updated = res.route;
      const nextAll = this.data.routes.map((r) => (r.id === id ? (updated || { ...r, completed: false, completedAt: 0 }) : r));
      this.applyRouteLists(nextAll);
      ok = true;
    } catch (err) {
      console.error('[route-sphere] restoreToSphere failed:', err);
    } finally {
      wx.hideLoading();
    }
    wx.showToast({
      title: ok ? '已移回星球' : '操作失败，请重试',
      icon: ok ? 'success' : 'none'
    });
  },

  deleteCollectionItem(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    this.confirmDeleteRoute(id, false);
  },

  onShareAppMessage(res) {
    const rt = (res && res.from === 'button' && res.target && res.target.dataset.route)
      || this.data.selectedRoute;
    if (rt && rt.id) {
      const typeLabel = rt.routeType === 'lead' ? '难度' : '抱石';
      return {
        title: `【线路星球】${typeLabel} ${rt.grade} · ${rt.gym}`,
        path: `/pages/route-share/route-share?routeId=${encodeURIComponent(rt.id)}`,
        imageUrl: '/images/share-route.jpg'
      };
    }
    return {
      title: '攀岩之神 · 我的线路星球',
      path: '/pages/friends/friends',
      imageUrl: '/images/share-route.jpg'
    };
  },

  // ================= 多页「我的贴纸板」交互 =================
  openStickerBoard(preselectKey) {
    this._selectedId = '';
    const keyStr = typeof preselectKey === 'string' ? preselectKey : '';
    // 默认打开最后一页已使用的页（方便直接继续贴或看到满页后翻页）
    const placedAll = (this._stickerBoardRaw && this._stickerBoardRaw.placed) || [];
    const lastUsedPage = placedAll.reduce((m, item) => Math.max(m, Number(item.p) || 0), 0);
    this.setData({
      selectedRoute: null,
      showCollectionModal: false,
      showStickerBoardModal: true,
      guideFlipNext: false
    });
    this.applyStickerBoardState(this._stickerBoardRaw, lastUsedPage);
    if (keyStr) {
      const found = (this.data.unplacedStickers || []).find((u) => u.key === keyStr);
      if (found) this.setData({ selectedSticker: found });
    }
    this.syncSphereLoop();

    // 静默同步最新云端贴纸板状态
    social.getStickerBoard().then((res) => {
      if (res && res.stickerBoard && this.data.showStickerBoardModal) {
        this.applyStickerBoardState(res.stickerBoard, this.data.stickerPage);
        if (keyStr && !this.data.selectedSticker) {
          const found = (this.data.unplacedStickers || []).find((u) => u.key === keyStr);
          if (found) this.setData({ selectedSticker: found });
        }
      }
    }).catch(() => {});
  },

  closeStickerBoard() {
    this.setData({
      showStickerBoardModal: false,
      selectedSticker: null,
      guideFlipNext: false
    });
    this.syncSphereLoop();
  },

  prevStickerPage() {
    if (this.data.stickerPage <= 0) return;
    this.setData({ guideFlipNext: false });
    this.applyStickerBoardState(this._stickerBoardRaw, this.data.stickerPage - 1);
  },

  nextStickerPage() {
    if (!this.data.canGoNextStickerPage) {
      wx.showToast({ title: '当前已是最新空白页', icon: 'none' });
      return;
    }
    this.setData({ guideFlipNext: false });
    this.applyStickerBoardState(this._stickerBoardRaw, this.data.stickerPage + 1);
  },

  selectUnplacedSticker(e) {
    const key = e.currentTarget.dataset.key;
    if (!key) return;
    const cur = this.data.selectedSticker;
    if (cur && cur.key === key) {
      this.setData({ selectedSticker: null });
      return;
    }
    const found = (this.data.unplacedStickers || []).find((u) => u.key === key);
    if (found) {
      this.setData({ selectedSticker: found });
    }
  },

  clearSelectedSticker() {
    this.setData({ selectedSticker: null });
  },

  tapPlacedSticker(e) {
    const name = e.currentTarget.dataset.name;
    if (name) {
      wx.showToast({ title: name, icon: 'none', duration: 1200 });
    }
  },

  async placeSelectedSticker() {
    const sel = this.data.selectedSticker;
    if (!sel || this.data.placingSticker) return;

    // 贴满了（n/n）必须先翻页再贴
    if (this.data.stickerPageFull) {
      this.setData({ guideFlipNext: true });
      wx.showToast({
        title: `本页已满（${this.data.stickerPageCapacity}/${this.data.stickerPageCapacity}），请先翻页`,
        icon: 'none',
        duration: 2200
      });
      return;
    }

    this.setData({ placingSticker: true });
    try {
      const res = await social.placeSticker(sel.key, this.data.stickerPage);
      const placedId = (res && res.placedItem && res.placedItem.id) || '';
      if (this._newlyPlacedTimer) clearTimeout(this._newlyPlacedTimer);
      if (res && res.stickerBoard) {
        this.applyStickerBoardState(res.stickerBoard, this.data.stickerPage, placedId);
      }
      // 动画结束后清理 isNew 标记，避免翻页回来重复播动画
      this._newlyPlacedTimer = setTimeout(() => {
        this._newlyPlacedTimer = null;
        if (this.data.showStickerBoardModal) {
          this.applyStickerBoardState(this._stickerBoardRaw, this.data.stickerPage, '');
        }
      }, 950);
    } catch (err) {
      console.error('[route-sphere] placeSticker failed:', err);
      const msg = (err && err.message) || '贴上失败，请重试';
      if (msg.includes('贴满')) {
        this.setData({ guideFlipNext: true });
      }
      wx.showToast({ title: msg, icon: 'none', duration: 2200 });
    } finally {
      this.setData({ placingSticker: false });
    }
  },

  async _hydrateRouteImageUrls(routes) {
    const urls = [];
    (routes || []).forEach((r) => {
      if (r && r.creatorAvatar) urls.push(r.creatorAvatar);
      if (r && Array.isArray(r.images)) {
        r.images.forEach((u) => { if (u) urls.push(u); });
      }
    });
    if (urls.length === 0) return;
    const resolvedMap = await cloud.resolveImageUrlMap(urls);
    if (Object.keys(resolvedMap).length > 0) {
      this.setData({ imageUrlMap: { ...this.data.imageUrlMap, ...resolvedMap } });
    }
  },

  noop() {}
});
