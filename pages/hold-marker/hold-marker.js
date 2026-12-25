const holdSeg = require('../../utils/hold-segment');
const poster = require('../../utils/poster');

const MAX_EXPORT_BYTES = 1950000; // Strictly under 2MB
const MAX_WORK_SIDE = 680;        // Fast on-device segmentation (~60ms)
const MAX_EXPORT_SIDE = 1800;     // Crisp JPG under 2MB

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

    mode: 'select',        // 'select' | 'refine' | 'vertex'
    refineKind: 'pos',     // 'pos' | 'neg'
    shapeMode: 'smooth',   // 'smooth' | 'triangle' | 'polygon'

    holds: [],
    selectedId: '',
    historyCount: 0,

    bgBrightnessPct: 80,
    strokeWidth: 6,
    glowPct: 50,
    tolerance: 24,
    strokeColor: '#7ef775',
    colorOptions: ['#7ef775', '#4ef2e8', '#ffe156', '#ff6b6b', '#ffffff']
  },

  onLoad() {
    this._history = [];
    this._previewCanvas = null;
    this._previewCtx = null;
    this._previewImg = null;
    this._workImageData = null;
    this._dragVertex = null;
    this._canvasRect = null;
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

  _loadImageObj(canvas, src) {
    return new Promise((resolve, reject) => {
      const img = canvas.createImage();
      img.onload = () => resolve(img);
      img.onerror = (err) => reject(err || new Error('图片加载失败'));
      img.src = src;
    });
  },

  _pushHistory() {
    this._history.push(JSON.stringify(this.data.holds));
    if (this._history.length > 25) this._history.shift();
    this.setData({ historyCount: this._history.length });
  },

  _getSettings() {
    return {
      bgBrightness: this.data.bgBrightnessPct / 100,
      strokeColor: this.data.strokeColor,
      strokeWidth: this.data.strokeWidth,
      glowIntensity: this.data.glowPct / 100
    };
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
      const imgW = info.width;
      const imgH = info.height;

      const sys = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
      const maxStageW = Math.max(240, sys.windowWidth - 16);
      const maxStageH = Math.max(220, Math.floor(sys.windowHeight * 0.48));
      const scaleStage = Math.min(maxStageW / imgW, maxStageH / imgH);
      const stageW = Math.max(120, Math.round(imgW * scaleStage));
      const stageH = Math.max(120, Math.round(imgH * scaleStage));

      const scaleWork = Math.min(1, MAX_WORK_SIDE / Math.max(imgW, imgH));
      const workW = Math.max(100, Math.round(imgW * scaleWork));
      const workH = Math.max(100, Math.round(imgH * scaleWork));

      const scaleExport = Math.min(1, MAX_EXPORT_SIDE / Math.max(imgW, imgH));
      const exportW = Math.max(200, Math.round(imgW * scaleExport));
      const exportH = Math.max(200, Math.round(imgH * scaleExport));

      this._history = [];
      await new Promise((resolve) => {
        this.setData({
          imagePath: tempPath,
          imgW,
          imgH,
          stageW,
          stageH,
          workW,
          workH,
          exportW,
          exportH,
          holds: [],
          selectedId: '',
          historyCount: 0
        }, resolve);
      });

      await new Promise((r) => setTimeout(r, 60));

      const previewCanvas = await this._getCanvasNode('#hmCanvas');
      const dpr = Math.min(2, sys.pixelRatio || 2);
      previewCanvas.width = Math.round(stageW * dpr);
      previewCanvas.height = Math.round(stageH * dpr);
      const previewCtx = previewCanvas.getContext('2d');
      previewCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const previewImg = await this._loadImageObj(previewCanvas, tempPath);

      this._previewCanvas = previewCanvas;
      this._previewCtx = previewCtx;
      this._previewImg = previewImg;

      const workCanvas = await this._getCanvasNode('#hmWorkCanvas');
      workCanvas.width = workW;
      workCanvas.height = workH;
      const wCtx = workCanvas.getContext('2d');
      const wImg = await this._loadImageObj(workCanvas, tempPath);
      wCtx.clearRect(0, 0, workW, workH);
      wCtx.drawImage(wImg, 0, 0, workW, workH);
      this._workImageData = wCtx.getImageData(0, 0, workW, workH);

      this._renderPreview();
      wx.hideLoading();
      wx.showToast({ title: '轻点岩点即可描边', icon: 'none', duration: 1800 });
    } catch (err) {
      console.error('[hold-marker] initPhoto failed:', err);
      wx.hideLoading();
      wx.showToast({ title: '加载失败，请重试', icon: 'none' });
    }
  },

  _renderPreview() {
    if (!this._previewCtx || !this._previewImg) return;
    const selectedHold = this.data.holds.find((h) => h.id === this.data.selectedId) || null;
    holdSeg.renderHighlightedScene(
      this._previewCtx,
      this._previewImg,
      this.data.stageW,
      this.data.stageH,
      this.data.holds,
      this._getSettings(),
      { mode: this.data.mode, selectedHold }
    );
  },

  _getNormPoint(touch) {
    if (!this._canvasRect || !this._canvasRect.width || !this._canvasRect.height) return null;
    const nx = (touch.clientX - this._canvasRect.left) / this._canvasRect.width;
    const ny = (touch.clientY - this._canvasRect.top) / this._canvasRect.height;
    return [
      Math.max(0, Math.min(1, nx)),
      Math.max(0, Math.min(1, ny))
    ];
  },

  _refreshCanvasRect() {
    return new Promise((resolve) => {
      wx.createSelectorQuery()
        .in(this)
        .select('#hmCanvas')
        .boundingClientRect((rect) => {
          this._canvasRect = rect || null;
          resolve(rect);
        })
        .exec();
    });
  },

  async onTouchStart(e) {
    if (!this.data.imagePath || !this._workImageData) return;
    const touch = e.touches && e.touches[0];
    if (!touch) return;
    await this._refreshCanvasRect();
    const pt = this._getNormPoint(touch);
    if (!pt) return;

    const [nx, ny] = pt;
    const mode = this.data.mode;

    if (mode === 'vertex') {
      const selected = this.data.holds.find((h) => h.id === this.data.selectedId);
      if (!selected || !selected.contour) return;
      const threshX = 18 / this.data.stageW;
      const threshY = 18 / this.data.stageH;
      let bestIdx = -1;
      let bestDist = 1;
      for (let i = 0; i < selected.contour.length; i++) {
        const [vx, vy] = selected.contour[i];
        const dx = (vx - nx) / threshX;
        const dy = (vy - ny) / threshY;
        const d = Math.hypot(dx, dy);
        if (d < 1.2 && d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
      if (bestIdx >= 0) {
        this._pushHistory();
        this._dragVertex = { holdId: selected.id, idx: bestIdx };
      }
      return;
    }

    if (mode === 'refine') {
      const selected = this.data.holds.find((h) => h.id === this.data.selectedId);
      if (!selected) {
        wx.showToast({ title: '请先点选一个岩点', icon: 'none' });
        return;
      }
      this._pushHistory();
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
      const contour = holdSeg.segmentHoldFromPixels(
        this._workImageData.data,
        this._workImageData.width,
        this._workImageData.height,
        copy.posPoints,
        copy.negPoints,
        { tolerance: this.data.tolerance, shapeMode: copy.shapeMode || this.data.shapeMode }
      );
      if (contour.length >= 3) copy.contour = contour;
      holds[idx] = copy;
      this.setData({ holds }, () => this._renderPreview());
      return;
    }

    for (let i = this.data.holds.length - 1; i >= 0; i--) {
      if (holdSeg.pointInPoly(nx, ny, this.data.holds[i].contour)) {
        this.setData({ selectedId: this.data.holds[i].id }, () => this._renderPreview());
        return;
      }
    }

    const posPoints = [pt];
    const contour = holdSeg.segmentHoldFromPixels(
      this._workImageData.data,
      this._workImageData.width,
      this._workImageData.height,
      posPoints,
      [],
      { tolerance: this.data.tolerance, shapeMode: this.data.shapeMode }
    );
    if (contour.length < 3) {
      wx.showToast({ title: '未识别到边缘，可调大容差', icon: 'none' });
      return;
    }

    this._pushHistory();
    const newHold = {
      id: `h_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
      contour,
      posPoints,
      negPoints: [],
      shapeMode: this.data.shapeMode
    };
    const nextHolds = this.data.holds.concat([newHold]);
    this.setData({ holds: nextHolds, selectedId: newHold.id }, () => this._renderPreview());
  },

  onTouchMove(e) {
    if (!this._dragVertex) return;
    const touch = e.touches && e.touches[0];
    if (!touch) return;
    const pt = this._getNormPoint(touch);
    if (!pt) return;
    const { holdId, idx } = this._dragVertex;
    const hold = this.data.holds.find((h) => h.id === holdId);
    if (!hold || !hold.contour) return;
    hold.contour[idx] = [Number(pt[0].toFixed(5)), Number(pt[1].toFixed(5))];
    this._renderPreview();
  },

  onTouchEnd() {
    if (this._dragVertex) {
      this._dragVertex = null;
      this.setData({ holds: this.data.holds });
    }
  },

  setMode(e) {
    const mode = e.currentTarget.dataset.mode;
    this.setData({ mode }, () => this._renderPreview());
  },

  setRefineKind(e) {
    this.setData({ refineKind: e.currentTarget.dataset.kind });
  },

  setShapeMode(e) {
    const shapeMode = e.currentTarget.dataset.shape;
    this.setData({ shapeMode });
    if (this.data.selectedId && this._workImageData) {
      const idx = this.data.holds.findIndex((h) => h.id === this.data.selectedId);
      if (idx >= 0 && this.data.holds[idx].posPoints && this.data.holds[idx].posPoints.length) {
        this._pushHistory();
        const holds = this.data.holds.slice();
        const h = { ...holds[idx], shapeMode };
        const contour = holdSeg.segmentHoldFromPixels(
          this._workImageData.data,
          this._workImageData.width,
          this._workImageData.height,
          h.posPoints,
          h.negPoints,
          { tolerance: this.data.tolerance, shapeMode }
        );
        if (contour.length >= 3) h.contour = contour;
        holds[idx] = h;
        this.setData({ holds }, () => this._renderPreview());
      }
    }
  },

  selectHold(e) {
    this.setData({ selectedId: e.currentTarget.dataset.id }, () => this._renderPreview());
  },

  deleteHold(e) {
    const id = e.currentTarget.dataset.id;
    this._pushHistory();
    const holds = this.data.holds.filter((h) => h.id !== id);
    const selectedId = this.data.selectedId === id
      ? (holds.length ? holds[holds.length - 1].id : '')
      : this.data.selectedId;
    this.setData({ holds, selectedId }, () => this._renderPreview());
  },

  undo() {
    if (!this._history.length) return;
    const holds = JSON.parse(this._history.pop());
    const selectedId = holds.find((h) => h.id === this.data.selectedId)
      ? this.data.selectedId
      : (holds.length ? holds[holds.length - 1].id : '');
    this.setData({ holds, selectedId, historyCount: this._history.length }, () => this._renderPreview());
  },

  clearAll() {
    if (!this.data.holds.length) return;
    this._pushHistory();
    this.setData({ holds: [], selectedId: '' }, () => this._renderPreview());
  },

  onBgChanging(e) {
    this.setData({ bgBrightnessPct: e.detail.value }, () => this._renderPreview());
  },

  onWidthChanging(e) {
    this.setData({ strokeWidth: e.detail.value }, () => this._renderPreview());
  },

  onGlowChanging(e) {
    this.setData({ glowPct: e.detail.value }, () => this._renderPreview());
  },

  onToleranceChange(e) {
    this.setData({ tolerance: e.detail.value });
  },

  setColor(e) {
    this.setData({ strokeColor: e.currentTarget.dataset.color }, () => this._renderPreview());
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
      const img = await this._loadImageObj(exportCanvas, this.data.imagePath);

      holdSeg.renderHighlightedScene(
        ctx,
        img,
        w,
        h,
        this.data.holds,
        this._getSettings(),
        null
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
