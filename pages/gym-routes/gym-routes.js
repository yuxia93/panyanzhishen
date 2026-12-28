const social = require('../../utils/social');
const cloud = require('../../utils/cloud');
const storage = require('../../utils/storage');
const routePoints = require('../../utils/route-points');
const routeVision = require('../../utils/route-vision');

function createDefaultAddForm() {
  const defaultColor = storage.HOLD_COLORS[3] || storage.HOLD_COLORS[0];
  const defaultGrade = storage.BOULDER_GRADES[3] || storage.BOULDER_GRADES[0];
  return {
    routeType: 'boulder',
    grade: defaultGrade,
    colorName: defaultColor.name,
    colorHex: defaultColor.hex,
    colorBorder: defaultColor.border,
    images: [],
    routeDesc: ''
  };
}

Page({
  data: {
    gymList: storage.PRESET_GYMS.map((name) => ({ name, isAdmin: false })),
    selectedGym: storage.PRESET_GYMS[0],
    approvedGyms: [],
    canAddCurrentGym: false,

    typeFilter: 'all', // 'all' | 'boulder' | 'lead'
    gradeFilter: '', // '' 表示全部难度
    gradeFilterIndex: 0,
    gradeFilterValues: [''],
    gradeFilterLabels: ['全部难度'],
    loading: true,
    routes: [],
    filteredRoutes: [],
    imageUrlMap: {},
    joiningId: '',

    // 岩馆管理员发布 / 编辑线路弹窗
    showAddModal: false,
    editingRouteId: '',
    submittingAdd: false,
    recognizingImage: false,
    recognizeHint: '',
    holdColors: storage.HOLD_COLORS,
    currentGradeOptions: storage.BOULDER_GRADES,
    currentTapeGradeMap: storage.getGymTapeGradeMap(storage.PRESET_GYMS[0]),
    addGradeIndex: 3,
    addForm: createDefaultAddForm()
  },

  _draftUploadedImages: [],
  _userTouchedColor: false,
  _userTouchedGrade: false,
  _recognizeSeq: 0,

  onShow() {
    this.loadGymRoutes();
  },

  onUnload() {
    if (this._draftUploadedImages.length > 0) {
      cloud.deleteCloudFiles(this._draftUploadedImages);
      this._draftUploadedImages = [];
    }
  },

  async onPullDownRefresh() {
    await this.loadGymRoutes();
    wx.stopPullDownRefresh();
  },

  applyFilteredRoutes(routes, typeFilter, gradeFilter) {
    const list = Array.isArray(routes) ? routes : [];
    const f = typeFilter !== undefined ? typeFilter : (this.data.typeFilter || 'all');
    const byType = f === 'boulder'
      ? list.filter((r) => r.routeType !== 'lead')
      : f === 'lead'
        ? list.filter((r) => r.routeType === 'lead')
        : list;

    // 统计当前类型下各难度的线路数并按标准等级顺序排列
    const gradeOrder = [...storage.BOULDER_GRADES, ...storage.ROUTE_GRADES];
    const countMap = {};
    byType.forEach((r) => {
      const g = String((r && r.grade) || '').trim();
      if (g) countMap[g] = (countMap[g] || 0) + 1;
    });
    const presentGrades = Object.keys(countMap).sort((a, b) => {
      const ia = gradeOrder.indexOf(a);
      const ib = gradeOrder.indexOf(b);
      if (ia >= 0 && ib >= 0) return ia - ib;
      if (ia >= 0) return -1;
      if (ib >= 0) return 1;
      return a.localeCompare(b);
    });

    const gradeFilterValues = [''].concat(presentGrades);
    const gradeFilterLabels = [`全部难度 (${byType.length})`].concat(
      presentGrades.map((g) => `${g} (${countMap[g]})`)
    );

    const reqGrade = gradeFilter !== undefined ? gradeFilter : (this.data.gradeFilter || '');
    const activeGrade = reqGrade && countMap[reqGrade] ? reqGrade : '';
    const gradeFilterIndex = activeGrade ? Math.max(0, gradeFilterValues.indexOf(activeGrade)) : 0;
    const filtered = activeGrade
      ? byType.filter((r) => String((r && r.grade) || '').trim() === activeGrade)
      : byType;

    this.setData({
      routes: list,
      typeFilter: f,
      gradeFilter: activeGrade,
      gradeFilterIndex,
      gradeFilterValues,
      gradeFilterLabels,
      filteredRoutes: filtered
    });
  },

  async loadGymRoutes() {
    const gym = this.data.selectedGym;
    this.setData({ loading: true });
    try {
      const res = await social.listGymRoutes(gym);
      const approvedGyms = Array.isArray(res.approvedGyms) ? res.approvedGyms : [];
      const gymList = storage.PRESET_GYMS.map((name) => ({
        name,
        isAdmin: approvedGyms.includes(name)
      }));
      const routes = (res.routes || []).map((r) => ({
        ...r,
        routePoints: routePoints.calcRoutePoints(r)
      }));
      this.setData({
        gymList,
        approvedGyms,
        canAddCurrentGym: approvedGyms.includes(gym),
        loading: false
      });
      this.applyFilteredRoutes(routes, this.data.typeFilter);
      this._hydrateRouteImageUrls(routes);
    } catch (err) {
      console.warn('[gym-routes] loadGymRoutes failed:', err);
      this.setData({ loading: false });
      wx.showToast({ title: (err && err.message) || '加载失败，请重试', icon: 'none' });
    }
  },

  selectGym(e) {
    const gym = e.currentTarget.dataset.gym;
    if (!gym || gym === this.data.selectedGym) return;
    this.setData({
      selectedGym: gym,
      canAddCurrentGym: this.data.approvedGyms.includes(gym),
      typeFilter: 'all',
      gradeFilter: '',
      gradeFilterIndex: 0
    });
    this.loadGymRoutes();
  },

  setTypeFilter(e) {
    const type = e.currentTarget.dataset.type || 'all';
    this.applyFilteredRoutes(this.data.routes, type, this.data.gradeFilter);
  },

  onGradeFilterChange(e) {
    const idx = Number(e.detail.value) || 0;
    const val = (this.data.gradeFilterValues || [''])[idx] || '';
    this.applyFilteredRoutes(this.data.routes, this.data.typeFilter, val);
  },

  async previewRouteImage(e) {
    const rawUrls = e.currentTarget.dataset.urls || [];
    const currentRaw = e.currentTarget.dataset.current;
    if (!rawUrls.length) return;
    const idx = Math.max(0, rawUrls.indexOf(currentRaw));
    const resolved = await cloud.resolveImageUrls(rawUrls);
    wx.previewImage({
      current: resolved[idx] || currentRaw,
      urls: resolved
    });
  },

  async joinToMySphere(e) {
    const id = e.currentTarget.dataset.id;
    if (!id || this.data.joiningId) return;

    this.setData({ joiningId: id });
    wx.showLoading({ title: '加入星球中...', mask: true });
    let ok = false;
    let errText = '加入失败，请重试';
    try {
      await social.joinGymRouteToSphere(id);
      const next = this.data.routes.map((r) => (r.id === id ? { ...r, joined: true } : r));
      this.applyFilteredRoutes(next, this.data.typeFilter);
      ok = true;
    } catch (err) {
      console.error('[gym-routes] joinGymRouteToSphere failed:', err);
      if (err && err.message) errText = err.message;
      if (errText.includes('已经在')) {
        const next = this.data.routes.map((r) => (r.id === id ? { ...r, joined: true } : r));
        this.applyFilteredRoutes(next, this.data.typeFilter);
      }
    } finally {
      this.setData({ joiningId: '' });
      wx.hideLoading();
    }
    wx.showToast({
      title: ok ? '已加入星球' : errText,
      icon: ok ? 'success' : 'none',
      duration: ok ? 1600 : 2400
    });
  },

  confirmRemoveRoute(e) {
    const id = e.currentTarget.dataset.id;
    if (!id || !this.data.canAddCurrentGym) return;
    wx.showModal({
      title: '下架认证线路',
      content: '确认从岩馆线路库下架这条线路吗？已加入用户星球的记录与积分不受影响。',
      confirmColor: '#DC2626',
      success: async (res) => {
        if (!res.confirm) return;
        wx.showLoading({ title: '下架中...', mask: true });
        let ok = false;
        let errText = '操作失败，请重试';
        try {
          await social.removeGymRoute(id);
          const next = this.data.routes.filter((r) => r.id !== id);
          this.applyFilteredRoutes(next, this.data.typeFilter);
          ok = true;
        } catch (err) {
          console.error('[gym-routes] removeGymRoute failed:', err);
          if (err && err.message) errText = err.message;
        } finally {
          wx.hideLoading();
        }
        wx.showToast({
          title: ok ? '已下架' : errText,
          icon: ok ? 'success' : 'none'
        });
      }
    });
  },

  // ================= 岩馆管理员发布 / 编辑认证线路 =================
  openAddModal() {
    if (!this.data.canAddCurrentGym) return;
    this._draftUploadedImages = [];
    this._userTouchedColor = false;
    this._userTouchedGrade = false;
    this._recognizeSeq += 1;
    this.setData({
      showAddModal: true,
      editingRouteId: '',
      recognizingImage: false,
      recognizeHint: '',
      currentGradeOptions: storage.BOULDER_GRADES,
      currentTapeGradeMap: storage.getGymTapeGradeMap(this.data.selectedGym),
      addGradeIndex: 3,
      addForm: createDefaultAddForm()
    });
  },

  openEditModal(e) {
    if (!this.data.canAddCurrentGym) return;
    const id = e.currentTarget.dataset.id;
    const target = (this.data.routes || []).find((r) => r.id === id);
    if (!target) return;

    const routeType = target.routeType === 'lead' ? 'lead' : 'boulder';
    const options = routeType === 'lead' ? storage.ROUTE_GRADES : storage.BOULDER_GRADES;
    const foundIdx = options.indexOf(target.grade);
    const gradeIdx = foundIdx >= 0 ? foundIdx : 0;
    const defaultColor = storage.HOLD_COLORS[3] || storage.HOLD_COLORS[0];

    this._draftUploadedImages = [];
    this._userTouchedColor = true;
    this._userTouchedGrade = true;
    this._recognizeSeq += 1;
    this.setData({
      showAddModal: true,
      editingRouteId: id,
      recognizingImage: false,
      recognizeHint: '',
      currentGradeOptions: options,
      currentTapeGradeMap: storage.getGymTapeGradeMap(this.data.selectedGym),
      addGradeIndex: gradeIdx,
      addForm: {
        routeType,
        grade: target.grade || options[gradeIdx] || '',
        colorName: target.colorName || defaultColor.name,
        colorHex: target.colorHex || defaultColor.hex,
        colorBorder: target.colorBorder || defaultColor.border,
        images: Array.isArray(target.images) ? [...target.images] : [],
        routeDesc: target.routeDesc || ''
      }
    });
  },

  closeAddModal() {
    this._recognizeSeq += 1;
    if (this._draftUploadedImages.length > 0) {
      cloud.deleteCloudFiles(this._draftUploadedImages);
      this._draftUploadedImages = [];
    }
    this.setData({ showAddModal: false, editingRouteId: '', recognizingImage: false, recognizeHint: '' });
  },

  selectAddRouteType(e) {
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
    if (!localFilePath || this.data.editingRouteId) return;
    const seq = ++this._recognizeSeq;
    this.setData({ recognizingImage: true, recognizeHint: '正在自动识别画圈岩点颜色与贴条难度...' });
    try {
      const res = await routeVision.recognizeLocalRouteImage(
        localFilePath,
        this.data.selectedGym,
        this.data.addForm.routeType
      );
      if (seq !== this._recognizeSeq || !this.data.showAddModal) return;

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
        console.warn('[gym-routes] recognizeLocalRouteImage reason:', res.reason);
      }
      this.setData(patch);
    } catch (err) {
      if (seq !== this._recognizeSeq || !this.data.showAddModal) return;
      console.warn('[gym-routes] recognizeLocalRouteImage failed:', err);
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
              const fileID = await cloud.uploadImage(f.tempFilePath, 'gym-route');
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
          if (!hadImagesBefore && files[0] && files[0].tempFilePath && !this.data.editingRouteId) {
            this._autoRecognizeUploadedImage(files[0].tempFilePath);
          }
        } catch (err) {
          console.error('[gym-routes] uploadImage failed:', err);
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

  async submitAddGymRoute() {
    if (this.data.submittingAdd || !this.data.canAddCurrentGym) return;
    const form = this.data.addForm;
    const editingId = this.data.editingRouteId;
    const isEdit = Boolean(editingId);
    this.setData({ submittingAdd: true });
    wx.showLoading({ title: isEdit ? '保存中...' : '发布中...', mask: true });
    let ok = false;
    let errText = isEdit ? '保存失败，请重试' : '发布失败，请重试';
    try {
      const payload = {
        gym: this.data.selectedGym,
        routeType: form.routeType,
        grade: form.grade,
        colorName: form.colorName,
        colorHex: form.colorHex,
        colorBorder: form.colorBorder,
        images: form.images,
        routeDesc: form.routeDesc,
        date: storage.formatDate()
      };
      const res = isEdit
        ? await social.updateGymRoute(editingId, payload)
        : await social.addGymRoute(payload);
      this._draftUploadedImages = [];
      this.setData({ showAddModal: false, editingRouteId: '' });
      if (res && res.route) {
        const updated = { ...res.route, routePoints: routePoints.calcRoutePoints(res.route) };
        if (isEdit) {
          const next = this.data.routes.map((r) => (r.id === editingId ? updated : r));
          this.applyFilteredRoutes(next, this.data.typeFilter);
        } else {
          this.applyFilteredRoutes([updated, ...this.data.routes], this.data.typeFilter);
        }
      } else {
        await this.loadGymRoutes();
      }
      ok = true;
    } catch (err) {
      console.error(`[gym-routes] ${isEdit ? 'updateGymRoute' : 'addGymRoute'} failed:`, err);
      if (err && err.message) errText = err.message;
    } finally {
      this.setData({ submittingAdd: false });
      wx.hideLoading();
    }
    wx.showToast({
      title: ok ? (isEdit ? '修改已保存' : '认证线路已发布') : errText,
      icon: ok ? 'success' : 'none',
      duration: ok ? 1600 : 2600
    });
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
