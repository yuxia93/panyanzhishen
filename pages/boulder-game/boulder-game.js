const math3d = require('../../utils/boulder3d/math3d');
const routesData = require('../../utils/boulder3d/routes-data');
const { BoulderPhysics } = require('../../utils/boulder3d/physics');
const { BoulderRenderer } = require('../../utils/boulder3d/renderer');
const audio = require('../../utils/audio');
const storage = require('../../utils/storage');

function computeCapsuleSafeArea() {
  let topSafePx = 44;
  let rightCapsuleSafePx = 96;
  try {
    const win = typeof wx.getWindowInfo === 'function' ? wx.getWindowInfo() : wx.getSystemInfoSync();
    const screenW = (win && win.windowWidth) || 375;
    if (typeof wx.getMenuButtonBoundingClientRect === 'function') {
      const rect = wx.getMenuButtonBoundingClientRect();
      if (rect && rect.top > 0) {
        topSafePx = rect.top;
        rightCapsuleSafePx = Math.max(88, screenW - rect.left + 10);
      }
    } else if (win && win.statusBarHeight) {
      topSafePx = win.statusBarHeight + 6;
    }
  } catch (e) {
    // fallback defaults
  }
  return { topSafePx, rightCapsuleSafePx };
}

Page({
  data: {
    topSafePx: 44,
    rightCapsuleSafePx: 96,
    uiAlphaLevel: 0, // 0=清透(默认), 1=轻隐, 2=高清

    mode: 'trial', // 'trial' 试线模式（无耐力条与重心稳定值） | 'real' 实攀模式
    hudStamina: 100,
    hudStability: 95,
    showForceVectors: true,
    limbForces: {
      LH: { kg: 0, level: 'safe' },
      RH: { kg: 0, level: 'safe' },
      LF: { kg: 0, level: 'safe' },
      RF: { kg: 0, level: 'safe' }
    },

    routeList: [],
    routeIndex: 0,
    currentRoute: { id: '', grade: 'V1', name: '加载中', colorHex: '#14B8A6' },
    showRouteMenu: false,

    activeLimb: 'RH',
    selectedHold: null,
    selectedSpotId: '',
    radialMenu: null,

    cogSyncToken: 0,
    tipBanner: '点支点在四周选抓位（自动最佳手型）· 单指转视角 · 双指缩放',
    resultModal: null
  },

  // 渲染与物理实例（不放入 data，彻底杜绝 setData 序列化开销）
  _canvas: null,
  _gl: null,
  _renderer: null,
  _physics: null,
  _routes: [],
  _running: false,
  _rafId: null,
  _lastTimeMs: 0,
  _lastHudSyncMs: 0,
  _lastObservedStatus: 'climbing',
  _tipTimer: null,
  _rectSyncTimer: null,
  _dpr: 2,

  // 3D 相机平滑阻尼状态（支持微距观察支点细节 0.72m ~ 全景 5.2m）
  _camYaw: 0.08,
  _camPitch: 0.06,
  _camDist: 3.35,
  _camX: 0.0,
  _camY: 1.55,
  _camZ: 0.12,

  _targetYaw: 0.08,
  _targetPitch: 0.06,
  _targetDist: 3.35,
  _targetX: 0.0,
  _targetY: 1.55,
  _targetZ: 0.12,

  // 预分配射线拾取与屏幕投影向量
  _rayOrigin: new Float32Array(3),
  _rayDir: new Float32Array(3),
  _projBuf: new Float32Array(3),
  _worldTmp: new Float32Array(3),

  // 手势跟踪
  _touchMode: 'none', // 'orbit' | 'pinch'
  _touchStartPt: null,
  _lastSinglePt: null,
  _movedDist: 0,
  _lastPinchDist: 0,
  _lastPinchMid: null,

  // 供渲染器每帧直读的轻量 UI 状态引用
  _renderUiState: {
    activeLimb: 'RH',
    selectedHoldId: '',
    selectedSpotId: '',
    showForceVectors: true
  },
  _bodyWeightKg: 65,
  _lastForceSig: '',

  onLoad(options) {
    const safe = computeCapsuleSafeArea();
    const prof = storage.getProfile ? storage.getProfile() : null;
    const wVal = prof && parseFloat(prof.weight);
    this._bodyWeightKg = (!Number.isNaN(wVal) && wVal >= 30 && wVal <= 150) ? wVal : 65;
    this._routes = routesData.buildAllRoutes();
    this._physics = new BoulderPhysics();

    const initIdx = Math.max(0, Math.min(this._routes.length - 1, Number(options && options.routeIndex) || 0));
    const initMode = options && options.mode === 'real' ? 'real' : 'trial';
    const route = this._routes[initIdx];
    this._physics.loadRoute(route, initMode);

    const routeSummaries = this._routes.map((r) => ({
      id: r.id,
      grade: r.grade,
      name: r.name,
      colorHex: r.colorHex,
      wallStyle: r.wallStyle
    }));

    this.setData({
      topSafePx: safe.topSafePx,
      rightCapsuleSafePx: safe.rightCapsuleSafePx,
      mode: initMode,
      routeList: routeSummaries,
      routeIndex: initIdx,
      currentRoute: routeSummaries[initIdx]
    });

    this._resetCameraTargetsForRoute(route, true);

    this._tipTimer = setTimeout(() => {
      this.setData({ tipBanner: '' });
    }, 4500);
  },

  onReady() {
    this._initWebGLCanvas();
  },

  onShow() {
    if (this._canvas && this._renderer && !this._running) {
      this._startLoop();
    }
  },

  onHide() {
    this._stopLoop();
  },

  onUnload() {
    this._stopLoop();
    if (this._tipTimer) {
      clearTimeout(this._tipTimer);
      this._tipTimer = null;
    }
    if (this._rectSyncTimer) {
      clearTimeout(this._rectSyncTimer);
      this._rectSyncTimer = null;
    }
    if (this._renderer) {
      this._renderer.destroy();
      this._renderer = null;
    }
  },

  _initWebGLCanvas() {
    const query = wx.createSelectorQuery().in(this);
    query
      .select('#boulderGlCanvas')
      .fields({ node: true, size: true, rect: true })
      .exec((res) => {
        const info = res && res[0];
        if (!info || !info.node) {
          wx.showToast({ title: '当前环境不支持 WebGL', icon: 'none' });
          return;
        }

        const canvas = info.node;
        const win = typeof wx.getWindowInfo === 'function' ? wx.getWindowInfo() : wx.getSystemInfoSync();
        // 封顶 DPR 为 2.0：兼顾视网膜级锐利支点颗粒质感与满帧 60FPS 低填充率开销
        const dpr = Math.min(2.0, (win && win.pixelRatio) || 2.0);
        const width = info.width || (win && win.windowWidth) || 375;
        const height = info.height || (win && win.windowHeight) || 667;

        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);

        const gl =
          canvas.getContext('webgl', {
            antialias: true,
            depth: true,
            stencil: false,
            alpha: false,
            preserveDrawingBuffer: false
          }) || canvas.getContext('experimental-webgl');

        if (!gl) {
          wx.showToast({ title: 'WebGL 初始化失败', icon: 'none' });
          return;
        }

        this._canvas = canvas;
        this._gl = gl;
        this._dpr = dpr;
        // 注意：onReady 时 iOS 页面右滑进入动画可能尚未结束，info.left 可能存在几十像素瞬态偏移，
        // 全屏画布初始强制取 left=0, top=0，并在动画结束后二次校准真实 boundingClientRect！
        this._canvasRect = {
          left: 0,
          top: 0,
          width,
          height
        };

        this._renderer = new BoulderRenderer(gl);
        this._renderer.resize(width, height, dpr);
        this._renderer.setRouteEnvironment(this._routes[this.data.routeIndex]);

        this._startLoop();

        this._rectSyncTimer = setTimeout(() => {
          this._refreshCanvasRect();
        }, 450);
      });
  },

  _refreshCanvasRect() {
    if (!this._canvas || !this._renderer) return;
    wx.createSelectorQuery()
      .in(this)
      .select('#boulderGlCanvas')
      .boundingClientRect((rect) => {
        if (!rect || !rect.width || !rect.height) return;
        const prev = this._canvasRect;
        this._canvasRect = {
          left: rect.left || 0,
          top: rect.top || 0,
          width: rect.width,
          height: rect.height
        };
        if (Math.abs(rect.width - prev.width) > 1 || Math.abs(rect.height - prev.height) > 1) {
          this._canvas.width = Math.round(rect.width * this._dpr);
          this._canvas.height = Math.round(rect.height * this._dpr);
          this._renderer.resize(rect.width, rect.height, this._dpr);
        }
      })
      .exec();
  },

  _requestFrame(cb) {
    if (this._canvas && typeof this._canvas.requestAnimationFrame === 'function') {
      return this._canvas.requestAnimationFrame(cb);
    }
    return setTimeout(cb, 16);
  },

  _cancelFrame(id) {
    if (id === null) return;
    if (this._canvas && typeof this._canvas.cancelAnimationFrame === 'function') {
      try {
        this._canvas.cancelAnimationFrame(id);
      } catch (e) {}
    } else {
      clearTimeout(id);
    }
  },

  _startLoop() {
    if (this._running || !this._renderer) return;
    this._running = true;
    this._lastTimeMs = Date.now();

    const tick = () => {
      if (!this._running) return;
      const now = Date.now();
      const dt = Math.min(0.05, Math.max(0.001, (now - this._lastTimeMs) / 1000));
      this._lastTimeMs = now;

      this._stepCamera(dt);
      this._physics.step(dt);

      const route = this._routes[this.data.routeIndex];
      this._renderer.updateCamera(
        this._camX,
        this._camY,
        this._camZ,
        this._camYaw,
        this._camPitch,
        this._camDist
      );
      this._renderer.render(dt, route, this._physics, this._renderUiState);

      this._syncHudThrottled(now);
      this._rafId = this._requestFrame(tick);
    };

    this._rafId = this._requestFrame(tick);
  },

  _stopLoop() {
    this._running = false;
    this._cancelFrame(this._rafId);
    this._rafId = null;
  },

  _stepCamera(dt) {
    const k = Math.min(1, dt * 14);
    this._camYaw += (this._targetYaw - this._camYaw) * k;
    this._camPitch += (this._targetPitch - this._camPitch) * k;
    this._camDist += (this._targetDist - this._camDist) * k;
    this._camX += (this._targetX - this._camX) * k;
    this._camY += (this._targetY - this._camY) * k;
    this._camZ += (this._targetZ - this._camZ) * k;
  },

  /**
   * 极低频最小化 HUD 同步：
   * - 试线模式：帧循环内 0 次 setData
   * - 实攀模式：限频 9Hz，且仅当整数百分比变化 >= 1 时才同步 2 个数字
   */
  _syncHudThrottled(nowMs) {
    const phys = this._physics;

    if (phys.status !== this._lastObservedStatus) {
      this._lastObservedStatus = phys.status;
      if (phys.status === 'topped') {
        audio.play('done', true);
        this._vibrate('medium');
        const route = this._routes[this.data.routeIndex];
        this.setData({
          selectedHold: null,
          radialMenu: null,
          resultModal: {
            type: 'topped',
            title: `${route.grade} · ${route.name}`,
            subtitle: this.data.mode === 'real' ? '实攀模式干净完攀！力量与重心控制出色' : '试线完成！已摸清动作序列，可挑战实攀模式',
            moves: phys.moveCount,
            timeStr: phys.climbElapsed.toFixed(1),
            staminaLeft: Math.round(phys.stamina)
          }
        });
        this._renderUiState.selectedHoldId = '';
      } else if (phys.status === 'fallen') {
        audio.play('rest', true);
        this._vibrate('heavy');
        this.setData({
          selectedHold: null,
          radialMenu: null,
          resultModal: {
            type: 'fallen',
            title: '意外脱落',
            subtitle: phys.fallReason || '重心偏离支撑区或手型不匹配导致打滑',
            moves: phys.moveCount,
            timeStr: phys.climbElapsed.toFixed(1),
            staminaLeft: Math.round(phys.stamina)
          }
        });
        this._renderUiState.selectedHoldId = '';
      }
    }

    if (nowMs - this._lastHudSyncMs < 110) return;
    this._lastHudSyncMs = nowMs;

    const patch = {};
    let dirty = false;

    if (this.data.mode === 'real') {
      const nextStam = Math.round(phys.stamina);
      const nextStab = Math.round(phys.stability);
      if (nextStam !== this.data.hudStamina) {
        patch.hudStamina = nextStam;
        dirty = true;
      }
      if (nextStab !== this.data.hudStability) {
        patch.hudStability = nextStab;
        dirty = true;
      }
    }

    if (this.data.showForceVectors) {
      const bw = this._bodyWeightKg || 65;
      const fmt = (limb) => {
        if (!limb.inContact) {
          return { kg: 0, level: 'off' };
        }
        const kg = Math.round((limb.currentLoad || 0) * bw);
        const r = limb.loadRatio || 0;
        const level = r >= 0.85 ? 'danger' : (r >= 0.55 ? 'warn' : 'safe');
        return { kg, level };
      };
      const lfLH = fmt(phys.limbs.LH);
      const lfRH = fmt(phys.limbs.RH);
      const lfLF = fmt(phys.limbs.LF);
      const lfRF = fmt(phys.limbs.RF);
      const sig = `${lfLH.kg}${lfLH.level}|${lfRH.kg}${lfRH.level}|${lfLF.kg}${lfLF.level}|${lfRF.kg}${lfRF.level}`;
      if (sig !== this._lastForceSig) {
        this._lastForceSig = sig;
        patch.limbForces = { LH: lfLH, RH: lfRH, LF: lfLF, RF: lfRF };
        dirty = true;
      }
    }

    if (dirty) {
      this.setData(patch);
    }
  },

  // ================= 3D 画布手势：单指旋转调视角、双指捏合缩放&平移、屏幕空间最近邻拾取支点 =================
  _extractPt(touch) {
    const rect = this._canvasRect || { left: 0, top: 0, width: 375, height: 667 };
    let x;
    let y;
    if (typeof touch.clientX === 'number' && typeof touch.clientY === 'number') {
      x = touch.clientX - rect.left;
      y = touch.clientY - rect.top;
    } else {
      x = touch.x || 0;
      y = touch.y || 0;
      // 防御极少数环境返回乘过 DPR 的物理像素坐标
      if (rect.width > 0 && x > rect.width * 1.15 && this._dpr > 1) {
        x /= this._dpr;
        y /= this._dpr;
      }
    }
    return { x, y };
  },

  onGlTouchStart(e) {
    if (!e.touches || e.touches.length === 0) return;
    if (this.data.showRouteMenu) {
      this.setData({ showRouteMenu: false });
    }
    if (e.touches.length >= 2) {
      this._touchMode = 'pinch';
      const p0 = this._extractPt(e.touches[0]);
      const p1 = this._extractPt(e.touches[1]);
      this._lastPinchDist = Math.hypot(p1.x - p0.x, p1.y - p0.y) || 1;
      this._lastPinchMid = { x: (p0.x + p1.x) * 0.5, y: (p0.y + p1.y) * 0.5 };
    } else {
      this._touchMode = 'orbit';
      const p0 = this._extractPt(e.touches[0]);
      this._touchStartPt = { x: p0.x, y: p0.y, time: Date.now() };
      this._lastSinglePt = p0;
      this._movedDist = 0;
    }
  },

  onGlTouchMove(e) {
    if (!e.touches || e.touches.length === 0) return;

    if (e.touches.length >= 2) {
      this._touchMode = 'pinch';
      const p0 = this._extractPt(e.touches[0]);
      const p1 = this._extractPt(e.touches[1]);
      const dist = Math.hypot(p1.x - p0.x, p1.y - p0.y) || 1;
      const mid = { x: (p0.x + p1.x) * 0.5, y: (p0.y + p1.y) * 0.5 };

      if (this._lastPinchDist > 0) {
        if (this.data.radialMenu) this.clearSelectedHold();
        const ratio = this._lastPinchDist / dist;
        this._targetDist = Math.max(0.72, Math.min(5.2, this._targetDist * ratio));
      }
      if (this._lastPinchMid) {
        const panScale = this._targetDist * 0.0022;
        const dx = mid.x - this._lastPinchMid.x;
        const dy = mid.y - this._lastPinchMid.y;
        const cosY = Math.cos(this._camYaw);
        this._targetX = Math.max(-1.85, Math.min(1.85, this._targetX - dx * panScale * cosY));
        this._targetY = Math.max(0.35, Math.min(3.55, this._targetY + dy * panScale));
      }
      this._lastPinchDist = dist;
      this._lastPinchMid = mid;
      this._movedDist = 999;
      return;
    }

    if (this._touchMode === 'orbit' && this._lastSinglePt) {
      const pt = this._extractPt(e.touches[0]);
      const dx = pt.x - this._lastSinglePt.x;
      const dy = pt.y - this._lastSinglePt.y;
      this._movedDist += Math.hypot(dx, dy);
      this._lastSinglePt = pt;

      // 10px 轻点防抖阈值：手指按压肉垫形变产生 4~10px 微滑时不旋转镜头、不吞点击事件
      if (this._movedDist > 10) {
        if (this.data.radialMenu) {
          this.clearSelectedHold();
        }
        this._targetYaw = Math.max(-1.24, Math.min(1.24, this._targetYaw - dx * 0.0075));
        this._targetPitch = Math.max(-0.48, Math.min(0.78, this._targetPitch + dy * 0.0068));
      }
    }
  },

  onGlTouchEnd(e) {
    if (e.touches && e.touches.length === 1) {
      // 从双指退回单指时平滑衔接，不误触发点击
      this._touchMode = 'orbit';
      this._lastSinglePt = this._extractPt(e.touches[0]);
      this._movedDist = 999;
      return;
    }

    const wasOrbit = this._touchMode === 'orbit';
    this._touchMode = 'none';
    this._lastPinchDist = 0;
    this._lastPinchMid = null;

    if (wasOrbit && this._touchStartPt) {
      const dur = Date.now() - this._touchStartPt.time;
      if (this._movedDist <= 12 && dur < 450) {
        const tapPt = (e.changedTouches && e.changedTouches[0])
          ? this._extractPt(e.changedTouches[0])
          : this._touchStartPt;
        this._handle3DTap(tapPt.x, tapPt.y);
      }
    }
    this._touchStartPt = null;
  },

  /**
   * 移动端 3D 拾取最佳实践：两阶段交互 + 屏幕空间最近邻拾取 + 动态保底逻辑像素热区
   * - 第一阶段点击画布只匹配「支点本身」（完全跳过人物肢体、力度箭头、重心环与微小子抓位圆点干扰）
   * - 命中后在支点四周弹出大号抓位胶囊按钮供第二阶段点选
   */
  _handle3DTap(tx, ty) {
    if (!this._renderer || !this._physics || this._physics.status !== 'climbing') return;
    const { width, height } = this._canvasRect;
    this._renderer.updateCamera(this._camX, this._camY, this._camZ, this._camYaw, this._camPitch, this._camDist);
    const vpMat = this._renderer.vpMat;
    const route = this._routes[this.data.routeIndex];
    const proj = this._projBuf;
    const wt = this._worldTmp;

    // 保底最小触控半径（逻辑 CSS px）：缩小时稳稳命中脚点，又不会跨半屏误触空白区
    const MIN_HIT_RADIUS_PX = 34;

    let hitHold = null;
    let bestDist = Infinity;

    for (let i = 0; i < route.holds.length; i++) {
      const h = route.holds[i];
      // 1. 投影支点 3D 视觉中心到与 tx/ty 完全一致的逻辑像素坐标系
      math3d.projectWorldToScreen(proj, vpMat, h.hitX, h.hitY, h.hitZ, width, height);
      if (proj[2] < -1 || proj[2] > 1) continue;
      const sx = proj[0];
      const sy = proj[1];

      // 2. 投影支点外缘估算当前缩放下的真实屏幕半径，放大视角时热区随支点同步放大
      math3d.transformPointMat4(wt, h.modelMat, 1.15, 0, 0.2);
      math3d.projectWorldToScreen(proj, vpMat, wt[0], wt[1], wt[2], width, height);
      const edgeRx = Math.hypot(proj[0] - sx, proj[1] - sy);
      math3d.transformPointMat4(wt, h.modelMat, 0, 1.15, 0.2);
      math3d.projectWorldToScreen(proj, vpMat, wt[0], wt[1], wt[2], width, height);
      const edgeRy = Math.hypot(proj[0] - sx, proj[1] - sy);
      const holdScreenRadiusPx = Math.max(edgeRx, edgeRy);

      const hitRadius = Math.max(MIN_HIT_RADIUS_PX, holdScreenRadiusPx + 8);
      const dist = Math.hypot(sx - tx, sy - ty);

      if (dist <= hitRadius && dist < bestDist) {
        bestDist = dist;
        hitHold = h;
      }
    }

    if (!hitHold) {
      if (this.data.radialMenu) {
        this.clearSelectedHold();
      }
      return;
    }

    // 智能辅助切换最顺手的肢体（玩家仍可随时在右下角手动切任意四肢）
    let targetLimb = this.data.activeLimb;
    const pelvis = this._physics.pose.pelvis;
    const isCurrHand = targetLimb === 'LH' || targetLimb === 'RH';
    if (hitHold.role === 'foot' && hitHold.y < pelvis[1] - 0.02 && isCurrHand) {
      targetLimb = hitHold.x <= pelvis[0] ? 'LF' : 'RF';
    } else if (hitHold.role !== 'foot' && hitHold.y > pelvis[1] + 0.36 && !isCurrHand) {
      targetLimb = hitHold.x <= pelvis[0] ? 'LH' : 'RH';
    }

    const spotId = this._pickSmartDefaultSpot(hitHold, targetLimb);
    this._vibrate('light');
    this._openRadialMenuForHold(hitHold, targetLimb, spotId);
  },

  _pickSmartDefaultSpot(hold, limbKey) {
    if (limbKey === 'LH' || limbKey === 'RH') {
      const otherKey = limbKey === 'LH' ? 'RH' : 'LH';
      const other = this._physics.limbs[otherKey];
      if (other.holdId === hold.id) {
        const hasLeft = hold.spots.some((s) => s.id === 'left');
        const hasRight = hold.spots.some((s) => s.id === 'right');
        if (hasLeft && hasRight) {
          if (other.spotId === 'left') return 'right';
          if (other.spotId === 'right') return 'left';
          return limbKey === 'LH' ? 'left' : 'right';
        }
      }
    }
    const curLimb = this._physics.limbs[limbKey];
    if (curLimb.holdId === hold.id && curLimb.spotId) {
      return curLimb.spotId;
    }
    return hold.defaultSpotId || hold.spots[0].id;
  },

  /**
   * 在被点击支点的屏幕四周环形展开抓握位置选项（防越界、防遮挡顶部和底部控件）
   */
  _openRadialMenuForHold(hold, limbKey, defaultSpotId) {
    const { width, height } = this._canvasRect;
    const proj = this._projBuf;
    math3d.projectWorldToScreen(proj, this._renderer.vpMat, hold.hitX, hold.hitY, hold.hitZ, width, height);

    const safePadX = 112;
    const safeTop = Math.max(126, this.data.topSafePx + 84);
    const safeBottom = height - 196;
    const cx = Math.max(safePadX, Math.min(width - safePadX, proj[0]));
    const cy = Math.max(safeTop, Math.min(safeBottom, proj[1]));

    const hasTop = hold.spots.some((s) => s.id === 'top');
    const items = hold.spots.map((sp) => {
      let dx = 0;
      let dy = 0;
      if (sp.id === 'top') {
        dx = 0; dy = -50;
      } else if (sp.id === 'under') {
        dx = 0; dy = 50;
      } else if (sp.id === 'left') {
        dx = -76; dy = 0;
      } else if (sp.id === 'right') {
        dx = 76; dy = 0;
      } else if (sp.id === 'center') {
        dx = 0; dy = hasTop ? 50 : -50;
      }
      return {
        id: sp.id,
        label: sp.label,
        x: Math.round(cx + dx),
        y: Math.round(cy + dy)
      };
    });

    const rolePrefix = hold.role === 'top' ? 'TOP · ' : (hold.role === 'start' ? '起步 · ' : '');
    this._renderUiState.activeLimb = limbKey;
    this._renderUiState.selectedHoldId = hold.id;
    this._renderUiState.selectedSpotId = defaultSpotId;

    this.setData({
      tipBanner: '',
      activeLimb: limbKey,
      selectedHold: { id: hold.id, role: hold.role, typeLabel: hold.typeLabel },
      selectedSpotId: defaultSpotId,
      radialMenu: {
        cx: Math.round(cx),
        cy: Math.round(cy),
        title: `${rolePrefix}${hold.typeLabel}`,
        items
      }
    });
  },

  pickRadialSpot(e) {
    const spotId = e.currentTarget.dataset.spot;
    if (!spotId || !this.data.selectedHold || !this._physics) return;
    const hold = this._physics.findHold(this.data.selectedHold.id);
    if (!hold) return;
    this._executeSpotMove(hold, this.data.activeLimb, spotId);
  },

  _executeSpotMove(hold, limbKey, spotId) {
    // 不传 gripId -> 物理引擎自动采用该支点此抓握位置的最佳手型/脚法
    const res = this._physics.attemptLimbAction(limbKey, hold.id, spotId, '');
    this.clearSelectedHold();
    if (!res.executed) return;

    if (res.outcome === 'missed') {
      audio.play('rest', true);
      this._vibrate('medium');
      wx.showToast({ title: res.msg || '动作扑空', icon: 'none', duration: 1200 });
      return;
    }

    audio.play('tick', true);
    this._vibrate('light');

    const nextPelvisY = Math.max(1.2, Math.min(2.9, this._physics.pose.pelvis[1] + 0.25));
    if (Math.abs(nextPelvisY - this._targetY) > 0.45 && this._targetDist > 1.8) {
      this._targetY = this._targetY * 0.45 + nextPelvisY * 0.55;
    }
  },

  // ================= WXS 重心微调盘零 setData 直通接口 =================
  onCogWxsInput(payload) {
    if (!this._physics || !payload) return;
    this._physics.setCogInput(payload.nx || 0, payload.ny || 0);
  },

  resetCogCenter() {
    if (!this._physics) return;
    this._physics.setCogInput(0, 0);
    this.setData({ cogSyncToken: this.data.cogSyncToken + 1 });
  },

  // ================= UI 交互事件 =================
  selectLimb(e) {
    const limbKey = e.currentTarget.dataset.limb;
    if (!limbKey || !this._physics) return;
    this._renderUiState.activeLimb = limbKey;

    if (this.data.selectedHold) {
      const hold = this._physics.findHold(this.data.selectedHold.id);
      if (hold) {
        const nextSpot = this._pickSmartDefaultSpot(hold, limbKey);
        this._openRadialMenuForHold(hold, limbKey, nextSpot);
        return;
      }
    }

    this.setData({ activeLimb: limbKey });
  },

  clearSelectedHold() {
    this._renderUiState.selectedHoldId = '';
    this._renderUiState.selectedSpotId = '';
    this.setData({
      selectedHold: null,
      radialMenu: null
    });
  },

  switchMode(e) {
    const nextMode = e.currentTarget.dataset.mode;
    if (!nextMode || nextMode === this.data.mode) return;
    this._physics.setMode(nextMode);
    this._lastObservedStatus = this._physics.status;
    this.setData({
      mode: nextMode,
      resultModal: null,
      hudStamina: Math.round(this._physics.stamina),
      hudStability: Math.round(this._physics.stability)
    });
    wx.showToast({
      title: nextMode === 'real' ? '实攀模式：注意耐力与重心稳定' : '试线模式：自由摸索最佳 Beta',
      icon: 'none',
      duration: 1500
    });
  },

  toggleRouteMenu() {
    this.setData({ showRouteMenu: !this.data.showRouteMenu });
  },

  selectRoute(e) {
    const idx = Number(e.currentTarget.dataset.index);
    if (Number.isNaN(idx) || !this._routes[idx]) return;
    this._loadRouteByIndex(idx);
  },

  nextRoute() {
    const nextIdx = (this.data.routeIndex + 1) % this._routes.length;
    this._loadRouteByIndex(nextIdx);
  },

  _loadRouteByIndex(idx) {
    const route = this._routes[idx];
    this._physics.loadRoute(route, this.data.mode);
    this._lastObservedStatus = 'climbing';
    if (this._renderer) {
      this._renderer.setRouteEnvironment(route);
    }
    this._resetCameraTargetsForRoute(route, false);
    this._renderUiState.activeLimb = 'RH';
    this._renderUiState.selectedHoldId = '';
    this._renderUiState.selectedSpotId = '';

    this.setData({
      routeIndex: idx,
      currentRoute: this.data.routeList[idx],
      showRouteMenu: false,
      selectedHold: null,
      radialMenu: null,
      resultModal: null,
      activeLimb: 'RH',
      hudStamina: 100,
      hudStability: Math.round(this._physics.stability),
      cogSyncToken: this.data.cogSyncToken + 1
    });
  },

  restartClimb() {
    if (!this._physics) return;
    this._physics.resetClimb();
    this._lastObservedStatus = 'climbing';
    this._renderUiState.selectedHoldId = '';
    this._renderUiState.selectedSpotId = '';
    const route = this._routes[this.data.routeIndex];
    this._resetCameraTargetsForRoute(route, false);

    this.setData({
      selectedHold: null,
      radialMenu: null,
      resultModal: null,
      hudStamina: 100,
      hudStability: Math.round(this._physics.stability),
      cogSyncToken: this.data.cogSyncToken + 1
    });
  },

  undoStep() {
    if (!this._physics) return;
    const ok = this._physics.undoLastMove();
    if (!ok) {
      wx.showToast({ title: '已在起步位置', icon: 'none', duration: 1000 });
      return;
    }
    this._lastObservedStatus = 'climbing';
    this.setData({
      radialMenu: null,
      selectedHold: null,
      resultModal: null,
      hudStamina: Math.round(this._physics.stamina),
      hudStability: Math.round(this._physics.stability)
    });
  },

  kickWallAction() {
    if (!this._physics || this._physics.status !== 'climbing') return;
    const res = this._physics.kickWallFoot(this.data.activeLimb);
    if (!res.executed) return;
    this._renderUiState.activeLimb = res.limbKey;
    this.clearSelectedHold();
    this.setData({ activeLimb: res.limbKey });
    audio.play('tick', true);
    this._vibrate('light');
  },

  undoFromFall() {
    this.undoStep();
  },

  resetCamera() {
    const route = this._routes[this.data.routeIndex];
    this._resetCameraTargetsForRoute(route, false);
  },

  _resetCameraTargetsForRoute(route, immediate) {
    // 默认全景视野同时完整露出起步脚点（底部控件之上）与 TOP 点（顶部栏之下），不放大也能直接点中所有脚点
    const isSteep = route && (route.id === 'v5_coral' || route.id === 'v7_violet');
    this._targetYaw = isSteep ? 0.22 : 0.08;
    this._targetPitch = isSteep ? 0.02 : 0.04;
    this._targetDist = isSteep ? 4.45 : 4.35;
    this._targetX = 0.0;
    this._targetY = 1.62;
    this._targetZ = isSteep ? 0.30 : 0.08;

    if (immediate) {
      this._camYaw = this._targetYaw;
      this._camPitch = this._targetPitch;
      this._camDist = this._targetDist;
      this._camX = this._targetX;
      this._camY = this._targetY;
      this._camZ = this._targetZ;
    }
  },

  stepZoom(e) {
    const dir = Number(e.currentTarget.dataset.dir) || 1;
    const factor = dir < 0 ? 0.76 : 1.30;
    // 若当前选中了某个支点且是放大(+)操作，自动把镜头中心平滑对准该支点，微距观察极其顺手！
    if (dir < 0 && this.data.selectedHold && this._physics) {
      const h = this._physics.findHold(this.data.selectedHold.id);
      if (h) {
        this._targetX = h.hitX;
        this._targetY = h.hitY;
        this._targetZ = h.hitZ;
      }
    }
    this._targetDist = Math.max(0.72, Math.min(5.2, this._targetDist * factor));
  },

  cycleUiAlpha() {
    const next = (this.data.uiAlphaLevel + 1) % 3;
    const labels = ['按键透明度：清透', '按键透明度：轻隐', '按键透明度：高清'];
    this.setData({ uiAlphaLevel: next });
    wx.showToast({ title: labels[next], icon: 'none', duration: 900 });
  },

  toggleForceVectors() {
    const next = !this.data.showForceVectors;
    this._renderUiState.showForceVectors = next;
    this._lastForceSig = '';
    this.setData({ showForceVectors: next });
    wx.showToast({ title: next ? '已开启实时受力矢量' : '已隐藏实时受力矢量', icon: 'none', duration: 900 });
  },

  goBack() {
    const pages = getCurrentPages();
    if (pages && pages.length > 1) {
      wx.navigateBack({ delta: 1 });
    } else {
      wx.switchTab({ url: '/pages/friends/friends' });
    }
  },

  _vibrate(type) {
    try {
      if (typeof wx.vibrateShort === 'function') {
        wx.vibrateShort({ type: type || 'light' });
      }
    } catch (e) {}
  }
});
