const holdSeg = require('../../utils/hold-segment');
const poster = require('../../utils/poster');

const MAX_EXPORT_BYTES = 1950000; // Strictly under 2MB
const MAX_WORK_SIDE = 1280;       // High-definition segmentation (2.7x pixel density, still ~25-45ms via lazy local ROI)
const MAX_EXPORT_SIDE = 1800;     // Crisp JPG under 2MB
const MIN_ZOOM = 1;
const MAX_ZOOM = 20;              // Up to 20x high-magnification zoom for tiny footholds & manual edge tracing

Page({
  data: {
    imagePath: '',
    imgW: 0,
    imgH: 0,
    stageW: 320,
    stageH: 240,
    workW: 320,
    workH: 240,
    exportW: 800,
    exportH: 600,

    isZoomed: false,
    zoomText: '1.0x',

    mode: 'select',        // 'select' | 'draw' | 'refine' | 'vertex'
    refineKind: 'pos',     // 'pos' | 'neg'
    shapeMode: 'smooth',   // 'smooth' | 'triangle' | 'polygon'

    holds: [],
    selectedId: '',
    historyCount: 0,
    manualDraftCount: 0,
    magneticSnap: true,   // 手绘勾边默认开启「磁性贴边吸附」

    showStylePanel: false,
    bgBrightnessPct: 88,  // 未选区亮度（15% ~ 100%）
    strokeWidth: 5,       // 描边粗细（1 ~ 20）
    glowPct: 0,           // 发光宽度（默认 0：勾边时只勾边不发光，可在样式设置中开启）
    tolerance: 24,
    strokeColor: '#7ef775',
    colorOptions: ['#7ef775', '#4ef2e8', '#ffe156', '#ff9f43', '#ff6b6b', '#c084fc', '#ffffff']
  },

  onLoad() {
    this._history = [];
    this._previewCanvas = null;
    this._previewCtx = null;
    this._previewImg = null;
    this._workCanvas = null;
    this._workCtx = null;
    this._workImg = null;
    this._workImageData = null;
    this._globalWall = null;
    this._cachedHdPatch = null;
    this._canvasRect = null;
    this._dpr = 2;

    this._viewScale = 1;
    this._viewTx = 0;
    this._viewTy = 0;

    this._dragVertex = null;
    this._pinch = null;
    this._tapCandidate = null;
    this._wasMultiTouch = false;

    this._manualDraftPts = [];
    this._freehandSession = null;

    this._rafPending = false;
    this._tolBeforeSnapshot = null;
    this._lastTolSegTime = 0;
  },

  onUnload() {
    this._rafPending = false;
    this._dragVertex = null;
    this._pinch = null;
    this._tapCandidate = null;
    this._manualDraftPts = [];
    this._freehandSession = null;
  },

  _getCanvasNode(selector) {
    return new Promise((resolve, reject) => {
      wx.createSelectorQuery()
        .in(this)
        .select(selector)
        .fields({ node: true, size: true })
        .exec((res) => {
          const node = res && res[0] && res[0].node;
          if (node) resolve(node);
          else reject(new Error(`无法获取画布节点 ${selector}`));
        });
    });
  },

  _queryRect(selector) {
    return new Promise((resolve) => {
      if (!wx.createSelectorQuery) {
        resolve(null);
        return;
      }
      wx.createSelectorQuery()
        .in(this)
        .select(selector)
        .boundingClientRect((rect) => resolve(rect || null))
        .exec();
    });
  },

  _loadImageObj(canvas, src) {
    return new Promise((resolve, reject) => {
      const img = canvas.createImage();
      img.onload = () => resolve(img);
      img.onerror = (err) => reject(err || new Error('图片加载失败'));
      img.src = src;
    });
  },

  _pushHistorySnapshot(snapshotStr) {
    if (!snapshotStr) return;
    if (this._history.length > 0 && this._history[this._history.length - 1] === snapshotStr) {
      return;
    }
    this._history.push(snapshotStr);
    if (this._history.length > 30) this._history.shift();
    this.setData({ historyCount: this._history.length });
  },

  _pushHistory() {
    this._pushHistorySnapshot(JSON.stringify(this.data.holds));
  },

  _getSettings() {
    return {
      bgBrightness: this.data.bgBrightnessPct / 100,
      strokeColor: this.data.strokeColor,
      strokeWidth: this.data.strokeWidth,
      glowIntensity: this.data.glowPct / 100
    };
  },

  toggleStylePanel() {
    this.setData({ showStylePanel: !this.data.showStylePanel }, () => this._scheduleRender());
  },

  closeStylePanel() {
    if (!this.data.showStylePanel) return;
    this.setData({ showStylePanel: false }, () => this._scheduleRender());
  },

  resetStyleDefaults() {
    this.setData({
      strokeColor: '#7ef775',
      strokeWidth: 5,
      glowPct: 0,
      bgBrightnessPct: 88
    }, () => this._scheduleRender());
  },

  choosePhoto() {
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      sizeType: ['compressed', 'original'],
      success: async (res) => {
        const tempPath = res.tempFiles && res.tempFiles[0] && res.tempFiles[0].tempFilePath;
        if (!tempPath) return;
        await this._initPhoto(tempPath);
      }
    });
  },

  async _initPhoto(tempPath) {
    wx.showLoading({ title: '正在加载照片...', mask: true });
    try {
      const info = await new Promise((resolve, reject) => {
        wx.getImageInfo({ src: tempPath, success: resolve, fail: reject });
      });
      let imgW = info.width;
      let imgH = info.height;

      const sys = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
      const stageRect = await this._queryRect('#hmStage');
      const maxStageW = stageRect && stageRect.width > 120
        ? Math.floor(stageRect.width - 16)
        : Math.max(240, sys.windowWidth - 16);
      const maxStageH = stageRect && stageRect.height > 120
        ? Math.floor(stageRect.height - 16)
        : Math.max(280, Math.floor(sys.windowHeight * 0.66));

      const computeSizes = (w, h) => {
        const scaleStage = Math.min(maxStageW / w, maxStageH / h);
        const sW = Math.max(120, Math.round(w * scaleStage));
        const sH = Math.max(120, Math.round(h * scaleStage));
        const scaleWork = Math.min(1, MAX_WORK_SIDE / Math.max(w, h));
        const wW = Math.max(100, Math.round(w * scaleWork));
        const wH = Math.max(100, Math.round(h * scaleWork));
        const scaleExport = Math.min(1, MAX_EXPORT_SIDE / Math.max(w, h));
        const eW = Math.max(200, Math.round(w * scaleExport));
        const eH = Math.max(200, Math.round(h * scaleExport));
        return { stageW: sW, stageH: sH, workW: wW, workH: wH, exportW: eW, exportH: eH };
      };

      let sizes = computeSizes(imgW, imgH);

      this._history = [];
      this._viewScale = 1;
      this._viewTx = 0;
      this._viewTy = 0;
      this._tolBeforeSnapshot = null;
      this._manualDraftPts = [];
      this._freehandSession = null;

      await new Promise((resolve) => {
        this.setData({
          imagePath: tempPath,
          imgW,
          imgH,
          ...sizes,
          isZoomed: false,
          zoomText: '1.0x',
          holds: [],
          selectedId: '',
          historyCount: 0,
          manualDraftCount: 0
        }, resolve);
      });

      await new Promise((r) => setTimeout(r, 50));

      const previewCanvas = await this._getCanvasNode('#hmCanvas');
      const previewImg = await this._loadImageObj(previewCanvas, tempPath);

      // Guard against EXIF orientation dimension swap on certain device runtimes
      if (
        previewImg &&
        previewImg.width > 0 &&
        previewImg.height > 0 &&
        (previewImg.width > previewImg.height) !== (imgW > imgH)
      ) {
        imgW = previewImg.width;
        imgH = previewImg.height;
        sizes = computeSizes(imgW, imgH);
        await new Promise((resolve) => {
          this.setData({ imgW, imgH, ...sizes }, resolve);
        });
        await new Promise((r) => setTimeout(r, 30));
      }

      const dpr = Math.min(2.5, sys.pixelRatio || 2);
      this._dpr = dpr;
      previewCanvas.width = Math.round(sizes.stageW * dpr);
      previewCanvas.height = Math.round(sizes.stageH * dpr);
      const previewCtx = previewCanvas.getContext('2d');
      previewCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

      this._previewCanvas = previewCanvas;
      this._previewCtx = previewCtx;
      this._previewImg = previewImg;

      const workCanvas = await this._getCanvasNode('#hmWorkCanvas');
      workCanvas.width = sizes.workW;
      workCanvas.height = sizes.workH;
      const wCtx = workCanvas.getContext('2d');
      const wImg = await this._loadImageObj(workCanvas, tempPath);
      wCtx.clearRect(0, 0, sizes.workW, sizes.workH);
      wCtx.drawImage(wImg, 0, 0, sizes.workW, sizes.workH);
      this._workCanvas = workCanvas;
      this._workCtx = wCtx;
      this._workImg = wImg;
      this._workImageData = wCtx.getImageData(0, 0, sizes.workW, sizes.workH);
      this._globalWall = holdSeg.estimateGlobalWall(
        this._workImageData.data,
        this._workImageData.width,
        this._workImageData.height
      );
      this._cachedHdPatch = null;

      this._canvasRect = await this._queryRect('#hmCanvas');
      this._renderPreview();
      wx.hideLoading();
      wx.showToast({ title: '点选或手绘勾边，双指可放大20倍', icon: 'none', duration: 1800 });
    } catch (err) {
      console.error('[hold-marker] initPhoto failed:', err);
      wx.hideLoading();
      wx.showToast({ title: '加载失败，请重试', icon: 'none' });
    }
  },

  _scheduleRender() {
    if (this._rafPending) return;
    if (this._previewCanvas && typeof this._previewCanvas.requestAnimationFrame === 'function') {
      this._rafPending = true;
      this._previewCanvas.requestAnimationFrame(() => {
        this._rafPending = false;
        this._renderPreview();
      });
      return;
    }
    this._renderPreview();
  },

  _renderPreview() {
    if (!this._previewCtx || !this._previewImg) return;
    const dpr = this._dpr || 1;
    const scale = this._viewScale || 1;
    const tx = this._viewTx || 0;
    const ty = this._viewTy || 0;
    const w = this.data.stageW;
    const h = this.data.stageH;

    this._previewCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this._previewCtx.clearRect(0, 0, w, h);
    this._previewCtx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * tx, dpr * ty);

    let manualDraft = null;
    if (this.data.mode === 'draw') {
      if (this._freehandSession && this._freehandSession.isDragging && this._freehandSession.pts.length > 0) {
        manualDraft = { points: this._freehandSession.pts, isFreehand: true };
      } else if (this._manualDraftPts && this._manualDraftPts.length > 0) {
        manualDraft = { points: this._manualDraftPts, isFreehand: false };
      }
    }

    const selectedHold = this.data.holds.find((item) => item.id === this.data.selectedId) || null;
    holdSeg.renderHighlightedScene(
      this._previewCtx,
      this._previewImg,
      w,
      h,
      this.data.holds,
      this._getSettings(),
      {
        mode: this.data.mode,
        selectedHold,
        manualDraft,
        suppressSelectedGlow: Boolean(this._dragVertex && this._dragVertex.moved),
        pixelScale: dpr * scale,
        viewScale: scale
      }
    );
  },

  _clampView(scale, tx, ty) {
    const s = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, scale));
    if (s <= 1.001) {
      return { scale: 1, tx: 0, ty: 0 };
    }
    const w = this.data.stageW || 320;
    const h = this.data.stageH || 240;
    const minTx = -(w * (s - 1));
    const minTy = -(h * (s - 1));
    return {
      scale: s,
      tx: Math.max(minTx, Math.min(0, tx)),
      ty: Math.max(minTy, Math.min(0, ty))
    };
  },

  _syncZoomBadge() {
    const isZoomed = this._viewScale > 1.02;
    const zoomText = `${this._viewScale.toFixed(1)}x`;
    if (this.data.isZoomed !== isZoomed || (isZoomed && this.data.zoomText !== zoomText)) {
      this.setData({ isZoomed, zoomText });
    }
  },

  resetZoom() {
    this._viewScale = 1;
    this._viewTx = 0;
    this._viewTy = 0;
    this.setData({ isZoomed: false, zoomText: '1.0x' });
    this._scheduleRender();
  },

  /**
   * Extract canvas-local CSS pixel coordinates [x, y] synchronously.
   * Prefers standard WeChat Canvas 2D touch.x / touch.y (real iOS/Android devices),
   * with fallback to clientX / pageX minus cached _canvasRect for simulator & tests.
   */
  _getLocalPoint(touch) {
    if (!touch) return null;
    if (
      typeof touch.x === 'number' &&
      typeof touch.y === 'number' &&
      !Number.isNaN(touch.x) &&
      !Number.isNaN(touch.y)
    ) {
      return [touch.x, touch.y];
    }
    const cx = typeof touch.clientX === 'number' ? touch.clientX : touch.pageX;
    const cy = typeof touch.clientY === 'number' ? touch.clientY : touch.pageY;
    if (typeof cx === 'number' && typeof cy === 'number' && !Number.isNaN(cx) && !Number.isNaN(cy)) {
      const left = (this._canvasRect && this._canvasRect.left) || 0;
      const top = (this._canvasRect && this._canvasRect.top) || 0;
      return [cx - left, cy - top];
    }
    return null;
  },

  /**
   * Map a touch event object into normalized [0..1] full-image coordinates,
   * inverse-transforming any active pinch-zoom & pan offset.
   */
  _getNormPoint(touch) {
    const loc = this._getLocalPoint(touch);
    if (!loc) return null;
    const hasStageSize = this.data && this.data.imagePath && this.data.stageW > 0 && this.data.stageH > 0;
    const w = hasStageSize
      ? this.data.stageW
      : ((this._canvasRect && this._canvasRect.width) || (this.data && this.data.stageW) || 0);
    const h = hasStageSize
      ? this.data.stageH
      : ((this._canvasRect && this._canvasRect.height) || (this.data && this.data.stageH) || 0);
    if (!w || !h) return null;

    const scale = this._viewScale || 1;
    const tx = this._viewTx || 0;
    const ty = this._viewTy || 0;
    const imgX = (loc[0] - tx) / scale;
    const imgY = (loc[1] - ty) / scale;
    if (Number.isNaN(imgX) || Number.isNaN(imgY)) return null;

    return [
      Math.max(0, Math.min(1, imgX / w)),
      Math.max(0, Math.min(1, imgY / h))
    ];
  },

  _getEditableHandles(hold) {
    if (!hold) return [];
    if (hold.shapeMode === 'smooth' && hold.controlPoints && hold.controlPoints.length >= 3) {
      return hold.controlPoints;
    }
    return hold.contour || [];
  },

  _startPinch(t0, t1) {
    const p1 = this._getLocalPoint(t0);
    const p2 = this._getLocalPoint(t1);
    if (!p1 || !p2) return;

    // Roll back any un-committed vertex drag or tentative freehand stroke if second finger lands for pinch
    if (this._dragVertex) {
      if (this._dragVertex.moved && this._dragVertex.beforeSnapshot) {
        this.setData({ holds: JSON.parse(this._dragVertex.beforeSnapshot) });
      }
      this._dragVertex = null;
    }
    this._freehandSession = null;
    this._tapCandidate = null;
    this._wasMultiTouch = true;

    this._pinch = {
      startDist: Math.max(8, Math.hypot(p2[0] - p1[0], p2[1] - p1[1])),
      startMidX: (p1[0] + p2[0]) * 0.5,
      startMidY: (p1[1] + p2[1]) * 0.5,
      startScale: this._viewScale || 1,
      startTx: this._viewTx || 0,
      startTy: this._viewTy || 0
    };
    this._scheduleRender();
  },

  onTouchStart(e) {
    if (!this.data.imagePath || !this._workImageData) return;
    const touches = (e && e.touches) || [];
    if (touches.length === 0) return;

    if (touches.length >= 2) {
      this._startPinch(touches[0], touches[1]);
      return;
    }

    const touch = touches[0];
    const loc = this._getLocalPoint(touch);
    const pt = this._getNormPoint(touch);
    if (!loc || !pt) return;

    this._wasMultiTouch = false;
    this._pinch = null;

    if (this.data.mode === 'vertex') {
      const selected = this.data.holds.find((h) => h.id === this.data.selectedId);
      const handles = this._getEditableHandles(selected);
      if (selected && handles.length > 0) {
        const scale = this._viewScale || 1;
        const threshX = 20 / (this.data.stageW * scale);
        const threshY = 20 / (this.data.stageH * scale);
        let bestIdx = -1;
        let bestDist = 1.25;
        for (let i = 0; i < handles.length; i++) {
          const [vx, vy] = handles[i];
          const d = Math.hypot((vx - pt[0]) / threshX, (vy - pt[1]) / threshY);
          if (d < bestDist) {
            bestDist = d;
            bestIdx = i;
          }
        }
        if (bestIdx >= 0) {
          this._tapCandidate = null;
          this._dragVertex = {
            holdId: selected.id,
            idx: bestIdx,
            moved: false,
            beforeSnapshot: JSON.stringify(this.data.holds)
          };
          return;
        }
      }
    }

    // In 'draw' mode with no pending multi-tap draft, 1-finger drag traces a freehand lasso around the hold,
    // while a quick tap starts point-by-point polygon outlining!
    if (this.data.mode === 'draw' && (!this._manualDraftPts || this._manualDraftPts.length === 0)) {
      this._tapCandidate = null;
      this._freehandSession = {
        startLoc: loc,
        lastLoc: loc,
        pts: [pt],
        pathCssLen: 0,
        maxDispCss: 0,
        isDragging: false
      };
      return;
    }

    this._tapCandidate = {
      startLoc: loc,
      pt,
      startTx: this._viewTx || 0,
      startTy: this._viewTy || 0,
      movedTooFar: false,
      isPanning: false
    };
  },

  onTouchMove(e) {
    if (!this.data.imagePath || !this._workImageData) return;
    const touches = (e && e.touches) || [];
    if (touches.length === 0) return;

    if (touches.length >= 2) {
      if (!this._pinch) {
        this._startPinch(touches[0], touches[1]);
        return;
      }
      const p1 = this._getLocalPoint(touches[0]);
      const p2 = this._getLocalPoint(touches[1]);
      if (!p1 || !p2) return;

      const dist = Math.max(8, Math.hypot(p2[0] - p1[0], p2[1] - p1[1]));
      const midX = (p1[0] + p2[0]) * 0.5;
      const midY = (p1[1] + p2[1]) * 0.5;
      const rawScale = this._pinch.startScale * (dist / this._pinch.startDist);

      const imgX = (this._pinch.startMidX - this._pinch.startTx) / this._pinch.startScale;
      const imgY = (this._pinch.startMidY - this._pinch.startTy) / this._pinch.startScale;
      const rawTx = midX - imgX * rawScale;
      const rawTy = midY - imgY * rawScale;

      const clamped = this._clampView(rawScale, rawTx, rawTy);
      this._viewScale = clamped.scale;
      this._viewTx = clamped.tx;
      this._viewTy = clamped.ty;
      this._syncZoomBadge();
      this._scheduleRender();
      return;
    }

    const touch = touches[0];

    if (this._freehandSession && !this._wasMultiTouch) {
      const loc = this._getLocalPoint(touch);
      const pt = this._getNormPoint(touch);
      if (!loc || !pt) return;
      const stepCss = Math.hypot(loc[0] - this._freehandSession.lastLoc[0], loc[1] - this._freehandSession.lastLoc[1]);
      const dispCss = Math.hypot(loc[0] - this._freehandSession.startLoc[0], loc[1] - this._freehandSession.startLoc[1]);
      if (dispCss > this._freehandSession.maxDispCss) {
        this._freehandSession.maxDispCss = dispCss;
      }
      if (dispCss > 8) {
        this._freehandSession.isDragging = true;
      }
      if (stepCss >= 2.2) {
        this._freehandSession.pathCssLen += stepCss;
        this._freehandSession.lastLoc = loc;
        this._freehandSession.pts.push(pt);
        if (this._freehandSession.isDragging) {
          this._scheduleRender();
        }
      }
      return;
    }

    if (this._dragVertex) {
      const pt = this._getNormPoint(touch);
      if (!pt) return;
      const { holdId, idx } = this._dragVertex;
      const hold = this.data.holds.find((h) => h.id === holdId);
      if (!hold) return;

      const movedPt = [Number(pt[0].toFixed(5)), Number(pt[1].toFixed(5))];
      if (hold.shapeMode === 'smooth' && hold.controlPoints && hold.controlPoints.length >= 3) {
        hold.controlPoints[idx] = movedPt;
        if (hold.isManual) {
          hold.contour = holdSeg.catmullRomClosedNormalized(hold.controlPoints, 3);
        } else {
          hold.contour = holdSeg.chaikinSmoothNormalized(
            hold.controlPoints,
            hold.controlPoints.length <= 6 ? 2 : 1
          );
        }
      } else if (hold.contour) {
        hold.contour[idx] = movedPt;
        if (hold.controlPoints && hold.controlPoints.length === hold.contour.length) {
          hold.controlPoints[idx] = movedPt;
        }
      }
      this._dragVertex.moved = true;
      this._scheduleRender();
      return;
    }

    if (this._tapCandidate) {
      const loc = this._getLocalPoint(touch);
      if (!loc) return;
      const dx = loc[0] - this._tapCandidate.startLoc[0];
      const dy = loc[1] - this._tapCandidate.startLoc[1];
      if (this._tapCandidate.isPanning || Math.hypot(dx, dy) > 8) {
        this._tapCandidate.movedTooFar = true;
        if ((this._viewScale || 1) > 1.01) {
          this._tapCandidate.isPanning = true;
          const clamped = this._clampView(
            this._viewScale,
            this._tapCandidate.startTx + dx,
            this._tapCandidate.startTy + dy
          );
          this._viewTx = clamped.tx;
          this._viewTy = clamped.ty;
          this._scheduleRender();
        }
      }
    }
  },

  onTouchEnd(e) {
    const touches = (e && e.touches) || [];
    if (touches.length > 0) {
      this._pinch = null;
      this._freehandSession = null;
      if (touches.length === 1) {
        const remLoc = this._getLocalPoint(touches[0]);
        if (remLoc && (this._viewScale || 1) > 1.01 && this.data.mode !== 'draw') {
          // Allow seamless continuation from 2-finger pinch into 1-finger pan without firing a tap
          this._tapCandidate = {
            startLoc: remLoc,
            pt: null,
            startTx: this._viewTx || 0,
            startTy: this._viewTy || 0,
            movedTooFar: true,
            isPanning: true
          };
        } else if (remLoc && (this._viewScale || 1) > 1.01 && this._manualDraftPts.length > 0) {
          this._tapCandidate = {
            startLoc: remLoc,
            pt: null,
            startTx: this._viewTx || 0,
            startTy: this._viewTy || 0,
            movedTooFar: true,
            isPanning: true
          };
        }
      }
      return;
    }

    if (this._viewScale > 1 && this._viewScale < 1.02) {
      this._viewScale = 1;
      this._viewTx = 0;
      this._viewTy = 0;
    }
    this._syncZoomBadge();

    if (this._freehandSession && !this._wasMultiTouch) {
      const fh = this._freehandSession;
      this._freehandSession = null;
      if (!fh.isDragging && fh.maxDispCss <= 8) {
        // Quick single tap in 'draw' mode -> enter point-by-point manual outline!
        this._handleManualPointTap(fh.pts[0]);
      } else if (fh.pts.length >= 4 && fh.pathCssLen >= 22) {
        this._commitManualPoints(fh.pts, true);
      } else {
        this._scheduleRender();
      }
    } else if (this._dragVertex) {
      if (this._dragVertex.moved) {
        this._pushHistorySnapshot(this._dragVertex.beforeSnapshot);
        this.setData({ holds: this.data.holds });
      }
      this._dragVertex = null;
    } else if (
      !this._wasMultiTouch &&
      this._tapCandidate &&
      !this._tapCandidate.movedTooFar &&
      !this._tapCandidate.isPanning
    ) {
      const pt = this._tapCandidate.pt;
      this._tapCandidate = null;
      if (this.data.mode === 'draw') {
        this._handleManualPointTap(pt);
      } else {
        this._handleTapAtPoint(pt);
      }
    }

    this._pinch = null;
    this._tapCandidate = null;
    this._freehandSession = null;
    this._wasMultiTouch = false;
  },

  onTouchCancel() {
    if (this._dragVertex) {
      if (this._dragVertex.moved && this._dragVertex.beforeSnapshot) {
        this.setData({ holds: JSON.parse(this._dragVertex.beforeSnapshot) });
      }
      this._dragVertex = null;
    }
    this._freehandSession = null;
    this._pinch = null;
    this._tapCandidate = null;
    this._wasMultiTouch = false;
    this._scheduleRender();
  },

  _handleManualPointTap(pt) {
    if (!pt) return;
    const pts = this._manualDraftPts || [];

    // If >= 3 points already placed and user taps near the green start point #0 (within 24px CSS on screen), close loop!
    if (pts.length >= 3) {
      const p0 = pts[0];
      const scale = this._viewScale || 1;
      const dxCss = (pt[0] - p0[0]) * (this.data.stageW || 320) * scale;
      const dyCss = (pt[1] - p0[1]) * (this.data.stageH || 240) * scale;
      if (Math.hypot(dxCss, dyCss) <= 24) {
        this.finishManualDraft();
        return;
      }
    }

    const nextPts = pts.concat([[Number(pt[0].toFixed(5)), Number(pt[1].toFixed(5))]]);
    this._manualDraftPts = nextPts;
    this.setData({ manualDraftCount: nextPts.length }, () => this._scheduleRender());
  },

  toggleMagneticSnap() {
    this.setData({ magneticSnap: !this.data.magneticSnap });
  },

  /**
   * When zoomed in (>= 2.0x) on a high-res original photo, extract or reuse a 1:1 native-resolution
   * local patch around the target points so fine 1-2px hold-to-wall contact seams are preserved without blur!
   */
  _getNativeZoomPatch(points) {
    if (
      !points ||
      !points.length ||
      !this._workCanvas ||
      !this._workCtx ||
      !this._workImg ||
      !this._workImageData
    ) {
      return null;
    }
    const imgW = this.data.imgW || 0;
    const imgH = this.data.imgH || 0;
    const scale = this._viewScale || 1;
    if (
      scale < 2.0 ||
      Math.max(imgW, imgH) <= Math.max(this._workImageData.width, this._workImageData.height) * 1.15
    ) {
      return null;
    }

    let minX = points[0][0], maxX = points[0][0], minY = points[0][1], maxY = points[0][1];
    for (let i = 1; i < points.length; i++) {
      const p = points[i];
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
    }

    const padX = Math.max(0.62 / scale, (maxX - minX) * 0.85 + 0.06);
    const padY = Math.max(0.62 / scale, (maxY - minY) * 0.85 + 0.06);
    const nx0 = Math.max(0, minX - padX);
    const ny0 = Math.max(0, minY - padY);
    const nx1 = Math.min(1, maxX + padX);
    const ny1 = Math.min(1, maxY + padY);
    const spanX = nx1 - nx0;
    const spanY = ny1 - ny0;
    if (spanX <= 0.01 || spanY <= 0.01) return null;

    // Reuse cached patch if target points sit comfortably inside it (instant 0ms tolerance slider dragging!)
    const c = this._cachedHdPatch;
    if (
      c &&
      minX >= c.nx0 + c.spanX * 0.15 &&
      maxX <= c.nx1 - c.spanX * 0.15 &&
      minY >= c.ny0 + c.spanY * 0.15 &&
      maxY <= c.ny1 - c.spanY * 0.15
    ) {
      return c;
    }

    try {
      const sx = Math.max(0, Math.floor(nx0 * imgW));
      const sy = Math.max(0, Math.floor(ny0 * imgH));
      const sx1 = Math.min(imgW, Math.ceil(nx1 * imgW));
      const sy1 = Math.min(imgH, Math.ceil(ny1 * imgH));
      const swSrc = sx1 - sx;
      const shSrc = sy1 - sy;
      if (swSrc < 32 || shSrc < 32) return null;

      const MAX_PATCH_SIDE = 360;
      const pScale = Math.min(1, MAX_PATCH_SIDE / Math.max(swSrc, shSrc));
      const pw = Math.max(32, Math.round(swSrc * pScale));
      const ph = Math.max(32, Math.round(shSrc * pScale));

      this._workCanvas.width = pw;
      this._workCanvas.height = ph;
      this._workCtx.clearRect(0, 0, pw, ph);
      this._workCtx.drawImage(this._workImg, sx, sy, swSrc, shSrc, 0, 0, pw, ph);
      const imgData = this._workCtx.getImageData(0, 0, pw, ph);

      const actualNx0 = sx / imgW;
      const actualNy0 = sy / imgH;
      const actualNx1 = sx1 / imgW;
      const actualNy1 = sy1 / imgH;
      const patch = {
        data: imgData.data,
        width: pw,
        height: ph,
        nx0: actualNx0,
        ny0: actualNy0,
        nx1: actualNx1,
        ny1: actualNy1,
        spanX: actualNx1 - actualNx0,
        spanY: actualNy1 - actualNy0
      };
      this._cachedHdPatch = patch;
      return patch;
    } catch (err) {
      return null;
    }
  },

  /**
   * Segment hold using 1:1 native-resolution local patch when zoomed in (with automatic fallback
   * to full 1280px _workImageData if the hold extends beyond the local zoomed patch).
   */
  _segmentAdaptive(posPoints, negPoints, opts) {
    if (!this._workImageData) return { contour: [], controlPoints: [], areaPx: 0 };
    const allPts = (posPoints || []).concat(negPoints || []);
    const patch = this._getNativeZoomPatch(allPts);

    if (patch) {
      const toLocal = (pts) => (pts || []).map(([x, y]) => [
        Math.max(0, Math.min(1, (x - patch.nx0) / patch.spanX)),
        Math.max(0, Math.min(1, (y - patch.ny0) / patch.spanY))
      ]);
      const globalWall = this._globalWall || holdSeg.estimateGlobalWall(
        this._workImageData.data,
        this._workImageData.width,
        this._workImageData.height
      );
      const pRes = holdSeg.segmentHoldDetailed(
        patch.data,
        patch.width,
        patch.height,
        toLocal(posPoints),
        toLocal(negPoints),
        { ...opts, globalWall }
      );
      if (pRes.contour && pRes.contour.length >= 3) {
        let hitInternalPatchEdge = false;
        for (const [lx, ly] of pRes.contour) {
          if (
            (lx <= 0.008 && patch.nx0 > 0.002) ||
            (lx >= 0.992 && patch.nx1 < 0.998) ||
            (ly <= 0.008 && patch.ny0 > 0.002) ||
            (ly >= 0.992 && patch.ny1 < 0.998)
          ) {
            hitInternalPatchEdge = true;
            break;
          }
        }
        if (!hitInternalPatchEdge) {
          const toFull = (pts) => pts.map(([lx, ly]) => [
            Number(Math.max(0, Math.min(1, patch.nx0 + lx * patch.spanX)).toFixed(5)),
            Number(Math.max(0, Math.min(1, patch.ny0 + ly * patch.spanY)).toFixed(5))
          ]);
          return {
            contour: toFull(pRes.contour),
            controlPoints: toFull(pRes.controlPoints),
            areaPx: pRes.areaPx
          };
        }
      }
    }

    return holdSeg.segmentHoldDetailed(
      this._workImageData.data,
      this._workImageData.width,
      this._workImageData.height,
      posPoints,
      negPoints,
      opts
    );
  },

  /**
   * Build manual contour with optional Magnetic Edge-Snapping (using 1:1 native patch when zoomed in).
   */
  _buildManualContour(rawPts, shapeMode, isFreehand, enableMagnetic) {
    const useSnap = Boolean(enableMagnetic && this._workImageData);
    if (useSnap) {
      const patch = this._getNativeZoomPatch(rawPts);
      if (patch) {
        const localRaw = rawPts.map(([x, y]) => [
          Math.max(0, Math.min(1, (x - patch.nx0) / patch.spanX)),
          Math.max(0, Math.min(1, (y - patch.ny0) / patch.spanY))
        ]);
        const radiusPx = Math.max(5, Math.min(16, Math.round(Math.max(patch.width, patch.height) * 0.022)));
        const pRes = holdSeg.buildManualHoldContour(
          localRaw,
          shapeMode,
          patch.width,
          patch.height,
          isFreehand,
          { enabled: true, data: patch.data, width: patch.width, height: patch.height, radiusPx }
        );
        if (pRes.contour && pRes.contour.length >= 3) {
          const toFull = (pts) => pts.map(([lx, ly]) => [
            Number(Math.max(0, Math.min(1, patch.nx0 + lx * patch.spanX)).toFixed(5)),
            Number(Math.max(0, Math.min(1, patch.ny0 + ly * patch.spanY)).toFixed(5))
          ]);
          return { contour: toFull(pRes.contour), controlPoints: toFull(pRes.controlPoints) };
        }
      }

      const w = this._workImageData.width;
      const h = this._workImageData.height;
      const scale = this._viewScale || 1;
      const radiusPx = Math.max(4, Math.min(14, Math.round((Math.max(w, h) * 0.016) / Math.sqrt(scale))));
      return holdSeg.buildManualHoldContour(
        rawPts,
        shapeMode,
        w,
        h,
        isFreehand,
        { enabled: true, data: this._workImageData.data, width: w, height: h, radiusPx }
      );
    }

    const refW = (this._workImageData && this._workImageData.width) || this.data.workW || 1280;
    const refH = (this._workImageData && this._workImageData.height) || this.data.workH || 1280;
    return holdSeg.buildManualHoldContour(rawPts, shapeMode, refW, refH, isFreehand, { enabled: false });
  },

  _commitManualPoints(rawPts, isFreehand) {
    const useMagnetic = Boolean(this.data.magneticSnap);
    const res = this._buildManualContour(rawPts, this.data.shapeMode, isFreehand, useMagnetic);
    if (!res.contour || res.contour.length < 3) {
      wx.showToast({ title: '勾画区域过小，请放大重画', icon: 'none' });
      this._scheduleRender();
      return false;
    }

    this._pushHistory();
    const newHold = {
      id: `h_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
      isManual: true,
      isFreehand: Boolean(isFreehand),
      magneticSnap: useMagnetic,
      rawPoints: rawPts.map(([x, y]) => [Number(x.toFixed(5)), Number(y.toFixed(5))]),
      contour: res.contour,
      controlPoints: res.controlPoints,
      posPoints: [],
      negPoints: [],
      shapeMode: this.data.shapeMode
    };
    this._manualDraftPts = [];
    const nextHolds = this.data.holds.concat([newHold]);
    this.setData({
      holds: nextHolds,
      selectedId: newHold.id,
      manualDraftCount: 0
    }, () => this._scheduleRender());
    return true;
  },

  finishManualDraft() {
    if (!this._manualDraftPts || this._manualDraftPts.length < 3) {
      wx.showToast({ title: '至少点选 3 个角点再闭合', icon: 'none' });
      return;
    }
    const pts = this._manualDraftPts.slice();
    this._commitManualPoints(pts, false);
  },

  undoManualDraftPoint() {
    if (!this._manualDraftPts || !this._manualDraftPts.length) return;
    this._manualDraftPts.pop();
    this.setData({ manualDraftCount: this._manualDraftPts.length }, () => this._scheduleRender());
  },

  cancelManualDraft() {
    this._manualDraftPts = [];
    this._freehandSession = null;
    this.setData({ manualDraftCount: 0 }, () => this._scheduleRender());
  },

  _handleTapAtPoint(pt) {
    if (!pt || !this._workImageData) return;
    const [nx, ny] = pt;
    const mode = this.data.mode;

    if (mode === 'vertex') {
      return;
    }

    if (mode === 'refine') {
      const selected = this.data.holds.find((h) => h.id === this.data.selectedId);
      if (!selected) {
        wx.showToast({ title: '请先点选一个岩点', icon: 'none' });
        return;
      }
      const holds = this.data.holds.slice();
      const idx = holds.findIndex((h) => h.id === selected.id);
      const copy = {
        ...holds[idx],
        posPoints: (holds[idx].posPoints || []).slice(),
        negPoints: (holds[idx].negPoints || []).slice()
      };
      if (this.data.refineKind === 'neg') {
        copy.negPoints.push(pt);
      } else {
        copy.posPoints.push(pt);
      }
      const res = this._segmentAdaptive(
        copy.posPoints,
        copy.negPoints,
        { tolerance: this.data.tolerance, shapeMode: copy.shapeMode || this.data.shapeMode }
      );
      if (res.contour.length >= 3) {
        this._pushHistory();
        copy.contour = res.contour;
        copy.controlPoints = res.controlPoints;
        holds[idx] = copy;
        this.setData({ holds }, () => this._scheduleRender());
      } else {
        wx.showToast({ title: '该处未识别到有效边缘', icon: 'none' });
      }
      return;
    }

    // Mode === 'select': check existing holds containing tap point (innermost / smallest area first)
    const containing = [];
    for (let i = 0; i < this.data.holds.length; i++) {
      const h = this.data.holds[i];
      if (holdSeg.pointInPoly(nx, ny, h.contour)) {
        containing.push({ hold: h, areaNorm: holdSeg.polygonArea(h.contour) });
      }
    }
    containing.sort((a, b) => a.areaNorm - b.areaNorm);

    if (containing.length > 0) {
      const smallestHit = containing[0];

      // If tapped inside a medium/large volume (>= 0.15% of image area), check if user tapped an unmarked sub-hold bolted onto it
      if (smallestHit.areaNorm >= 0.0015) {
        const cand = this._segmentAdaptive(
          [pt],
          [],
          { tolerance: this.data.tolerance, shapeMode: this.data.shapeMode }
        );
        if (cand.contour.length >= 3) {
          const candAreaNorm = holdSeg.polygonArea(cand.contour);
          if (candAreaNorm > 0 && candAreaNorm < smallestHit.areaNorm * 0.52) {
            const isDup = this.data.holds.some((h) => holdSeg.polygonIoU(cand.contour, h.contour) > 0.55);
            if (!isDup) {
              this._createNewHold(pt, cand);
              return;
            }
          }
        }
      }

      if (this.data.selectedId !== smallestHit.hold.id) {
        this.setData({ selectedId: smallestHit.hold.id }, () => this._scheduleRender());
      }
      return;
    }

    // Outside existing holds: segment new hold
    const res = this._segmentAdaptive(
      [pt],
      [],
      { tolerance: this.data.tolerance, shapeMode: this.data.shapeMode }
    );
    if (res.contour.length < 3) {
      if (this.data.selectedId) {
        this.setData({ selectedId: '' }, () => this._scheduleRender());
      } else {
        wx.showToast({ title: '未识别到岩点，可放大或调高容差', icon: 'none' });
      }
      return;
    }

    // Avoid stacking duplicate outlines if tapped 1px outside an already-marked hold's simplified boundary
    const dup = this.data.holds.find((h) => holdSeg.polygonIoU(res.contour, h.contour) > 0.75);
    if (dup) {
      this.setData({ selectedId: dup.id }, () => this._scheduleRender());
      return;
    }

    this._createNewHold(pt, res);
  },

  _createNewHold(pt, segRes) {
    this._pushHistory();
    const newHold = {
      id: `h_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
      contour: segRes.contour,
      controlPoints: segRes.controlPoints,
      posPoints: [pt],
      negPoints: [],
      shapeMode: this.data.shapeMode
    };
    const nextHolds = this.data.holds.concat([newHold]);
    this.setData({ holds: nextHolds, selectedId: newHold.id }, () => this._scheduleRender());
  },

  /**
   * Pre-warm the magnetic edge-snapping JIT on a tiny synthetic hold so the user's first real stroke
   * snaps in ~20ms instead of ~300ms cold interpreter time.
   */
  _warmupMagnetic() {
    if (this._magWarmed) return;
    this._magWarmed = true;
    setTimeout(() => {
      try {
        const S = 72;
        const buf = new Uint8ClampedArray(S * S * 4);
        for (let y = 0; y < S; y++) {
          for (let x = 0; x < S; x++) {
            const i = (y * S + x) * 4;
            const inside = (x - 36) * (x - 36) + (y - 36) * (y - 36) < 400;
            buf[i] = inside ? 210 : 130;
            buf[i + 1] = inside ? 200 : 118;
            buf[i + 2] = inside ? 60 : 92;
            buf[i + 3] = 255;
          }
        }
        const loop = [];
        for (let k = 0; k < 16; k++) {
          const a = (k / 16) * Math.PI * 2;
          loop.push([0.5 + 0.38 * Math.cos(a), 0.5 + 0.38 * Math.sin(a)]);
        }
        for (let r = 0; r < 4; r++) {
          holdSeg.buildManualHoldContour(loop, 'smooth', S, S, true, { enabled: true, data: buf, width: S, height: S });
        }
      } catch (err) {}
    }, 60);
  },

  setMode(e) {
    const mode = e.currentTarget.dataset.mode;
    if (mode === 'draw') this._warmupMagnetic();
    if (mode !== 'draw' && (this._manualDraftPts.length > 0 || this._freehandSession)) {
      this._manualDraftPts = [];
      this._freehandSession = null;
      this.setData({ mode, manualDraftCount: 0 }, () => this._scheduleRender());
      return;
    }
    this.setData({ mode }, () => this._scheduleRender());
  },

  setRefineKind(e) {
    const selected = this.data.holds.find((h) => h.id === this.data.selectedId);
    if (selected && selected.isManual) {
      wx.showToast({ title: '手绘岩点可用“顶点微调”调整', icon: 'none' });
    }
    this.setData({ refineKind: e.currentTarget.dataset.kind });
  },

  setShapeMode(e) {
    const shapeMode = e.currentTarget.dataset.shape;
    this.setData({ shapeMode });
    if (!this.data.selectedId) return;

    const idx = this.data.holds.findIndex((h) => h.id === this.data.selectedId);
    if (idx < 0) return;
    const cur = this.data.holds[idx];

    // Reshape manual hold from preserved rawPoints (respecting its magneticSnap setting)
    if (cur.isManual && Array.isArray(cur.rawPoints) && cur.rawPoints.length >= 3) {
      const res = this._buildManualContour(
        cur.rawPoints,
        shapeMode,
        Boolean(cur.isFreehand),
        Boolean(cur.magneticSnap)
      );
      if (res.contour.length >= 3) {
        this._pushHistory();
        const holds = this.data.holds.slice();
        holds[idx] = { ...cur, shapeMode, contour: res.contour, controlPoints: res.controlPoints };
        this.setData({ holds }, () => this._scheduleRender());
      }
      return;
    }

    // Re-segment auto hold
    if (this._workImageData && cur.posPoints && cur.posPoints.length) {
      this._pushHistory();
      const holds = this.data.holds.slice();
      const h = { ...cur, shapeMode };
      const res = this._segmentAdaptive(
        h.posPoints,
        h.negPoints,
        { tolerance: this.data.tolerance, shapeMode }
      );
      if (res.contour.length >= 3) {
        h.contour = res.contour;
        h.controlPoints = res.controlPoints;
      }
      holds[idx] = h;
      this.setData({ holds }, () => this._scheduleRender());
    }
  },

  selectHold(e) {
    this.setData({ selectedId: e.currentTarget.dataset.id }, () => this._scheduleRender());
  },

  deleteHold(e) {
    const id = e.currentTarget.dataset.id;
    this._pushHistory();
    const holds = this.data.holds.filter((h) => h.id !== id);
    const selectedId = this.data.selectedId === id
      ? (holds.length ? holds[holds.length - 1].id : '')
      : this.data.selectedId;
    this.setData({ holds, selectedId }, () => this._scheduleRender());
  },

  undo() {
    if (this._manualDraftPts && this._manualDraftPts.length > 0) {
      this.undoManualDraftPoint();
      return;
    }
    if (!this._history.length) return;
    const holds = JSON.parse(this._history.pop());
    const selectedId = holds.find((h) => h.id === this.data.selectedId)
      ? this.data.selectedId
      : (holds.length ? holds[holds.length - 1].id : '');
    this.setData({ holds, selectedId, historyCount: this._history.length }, () => this._scheduleRender());
  },

  clearAll() {
    if (!this.data.holds.length && (!this._manualDraftPts || !this._manualDraftPts.length)) return;
    const doClear = () => {
      if (this.data.holds.length > 0) {
        this._pushHistory();
      }
      this._manualDraftPts = [];
      this._freehandSession = null;
      this.setData({ holds: [], selectedId: '', manualDraftCount: 0 }, () => this._scheduleRender());
    };
    if (typeof wx !== 'undefined' && typeof wx.showModal === 'function') {
      wx.showModal({
        title: '清空全部勾画',
        content: '确定清空当前已勾画的所有岩点吗？（清空后仍可点“撤销”恢复）',
        confirmText: '清空',
        confirmColor: '#DC2626',
        cancelText: '取消',
        success: (res) => {
          if (res && res.confirm) doClear();
        }
      });
    } else {
      doClear();
    }
  },

  onBgChanging(e) {
    const val = Number(e.detail.value);
    if (this.data.bgBrightnessPct === val) return;
    this.setData({ bgBrightnessPct: val });
    this._scheduleRender();
  },

  onWidthChanging(e) {
    const val = Number(e.detail.value);
    if (this.data.strokeWidth === val) return;
    this.setData({ strokeWidth: val });
    this._scheduleRender();
  },

  onGlowChanging(e) {
    const val = Number(e.detail.value);
    if (this.data.glowPct === val) return;
    this.setData({ glowPct: val });
    this._scheduleRender();
  },

  _resegmentSelectedWithTolerance(tolerance, commitHistory) {
    if (!this.data.selectedId || !this._workImageData) {
      this.setData({ tolerance });
      return;
    }
    const idx = this.data.holds.findIndex((h) => h.id === this.data.selectedId);
    if (idx < 0 || !this.data.holds[idx].posPoints || !this.data.holds[idx].posPoints.length) {
      this.setData({ tolerance });
      return;
    }

    if (!this._tolBeforeSnapshot) {
      this._tolBeforeSnapshot = JSON.stringify(this.data.holds);
    }

    const holds = this.data.holds.slice();
    const target = { ...holds[idx] };
    const shapeMode = target.shapeMode || this.data.shapeMode;
    const res = this._segmentAdaptive(
      target.posPoints,
      target.negPoints,
      { tolerance, shapeMode }
    );
    if (res.contour.length >= 3) {
      target.contour = res.contour;
      target.controlPoints = res.controlPoints;
      holds[idx] = target;
    }

    if (commitHistory) {
      const afterStr = JSON.stringify(holds);
      if (this._tolBeforeSnapshot && this._tolBeforeSnapshot !== afterStr) {
        this._pushHistorySnapshot(this._tolBeforeSnapshot);
      }
      this._tolBeforeSnapshot = null;
    }

    this.setData({ tolerance, holds }, () => this._scheduleRender());
  },

  onToleranceChanging(e) {
    const tol = Number(e.detail.value);
    const now = Date.now();
    if (now - this._lastTolSegTime < 45) {
      this.setData({ tolerance: tol });
      return;
    }
    this._lastTolSegTime = now;
    this._resegmentSelectedWithTolerance(tol, false);
  },

  onToleranceChange(e) {
    const tol = Number(e.detail.value);
    this._resegmentSelectedWithTolerance(tol, true);
  },

  setColor(e) {
    this.setData({ strokeColor: e.currentTarget.dataset.color }, () => this._scheduleRender());
  },

  _canvasExportJpg(canvas, width, height, quality) {
    return new Promise((resolve, reject) => {
      wx.canvasToTempFilePath({
        canvas,
        width,
        height,
        destWidth: width,
        destHeight: height,
        fileType: 'jpg',
        quality,
        success: (res) => resolve(res.tempFilePath),
        fail: reject
      });
    });
  },

  _getFileSize(filePath) {
    return new Promise((resolve) => {
      wx.getFileSystemManager().getFileInfo({
        filePath,
        success: (res) => resolve(res.size || 0),
        fail: () => resolve(0)
      });
    });
  },

  async exportAndSave() {
    if (!this.data.imagePath) {
      wx.showToast({ title: '请先选择岩壁照片', icon: 'none' });
      return;
    }
    wx.showLoading({ title: '正在生成图片...', mask: true });
    try {
      const exportCanvas = await this._getCanvasNode('#hmExportCanvas');
      const w = this.data.exportW;
      const h = this.data.exportH;
      exportCanvas.width = w;
      exportCanvas.height = h;
      const ctx = exportCanvas.getContext('2d');
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      const img = await this._loadImageObj(exportCanvas, this.data.imagePath);

      holdSeg.renderHighlightedScene(
        ctx,
        img,
        w,
        h,
        this.data.holds,
        this._getSettings(),
        { pixelScale: 1, viewScale: 1 }
      );

      const qualities = [0.92, 0.84, 0.75, 0.65, 0.55];
      let finalPath = '';
      for (const q of qualities) {
        finalPath = await this._canvasExportJpg(exportCanvas, w, h, q);
        const size = await this._getFileSize(finalPath);
        if (size === 0 || size <= MAX_EXPORT_BYTES) break;
      }

      wx.hideLoading();
      await poster.saveImageToAlbum(finalPath);
    } catch (err) {
      console.error('[hold-marker] exportAndSave failed:', err);
      wx.hideLoading();
      wx.showToast({ title: '导出失败，请重试', icon: 'none' });
    }
  }
});
