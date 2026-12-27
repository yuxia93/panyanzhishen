const storage = require('../../utils/storage');
const cloud = require('../../utils/cloud');
const poster = require('../../utils/poster');
const social = require('../../utils/social');

const ALL_GRADES = [...storage.BOULDER_GRADES, ...storage.ROUTE_GRADES];

function createEmptyPlanForm(isSecret = false) {
  return {
    id: '',
    _id: '',
    fromFriend: '',
    isSecret: Boolean(isSecret),
    gym: '',
    startTime: '19:00',
    endTime: '21:30',
    timeSlot: '19:00 - 21:30',
    goal: ''
  };
}

function createEmptyLogForm(isSecret = false) {
  return {
    id: '',
    _id: '',
    fromPlanId: '',
    isSecret: Boolean(isSecret),
    gym: '',
    routes: [],
    images: [],
    notes: ''
  };
}

function parsePlanTimeSlot(slot) {
  const match = String(slot || '').match(/(\d{1,2}):(\d{2})\s*[-~至—]\s*(\d{1,2}):(\d{2})/);
  if (!match) {
    return { startTime: '19:00', endTime: '21:30' };
  }
  const pad = (v) => String(v).padStart(2, '0');
  const startTime = `${pad(match[1])}:${match[2]}`;
  const endTime = `${pad(match[3])}:${match[4]}`;
  if (endTime <= startTime) {
    return { startTime: '19:00', endTime: '21:30' };
  }
  return { startTime, endTime };
}

Page({
  data: {
    weekDays: ['一', '二', '三', '四', '五', '六', '日'],
    year: 2026,
    month: 1,
    todayStr: '',
    selectedDate: '',
    calendarDays: [],
    monthLogDays: 0,
    monthRouteCount: 0,

    dayPlans: [],
    dayLogs: [],
    dayHangTests: [],
    imageUrlMap: {},
    gymOptions: storage.PRESET_GYMS,

    showPlanForm: false,
    showLogForm: false,
    canAddPlan: true,
    canAddLog: true,

    planForm: createEmptyPlanForm(),
    editingPlanId: '',
    editingPlanDate: '',

    holdColors: storage.HOLD_COLORS,
    allGrades: ALL_GRADES,
    routeStatuses: storage.ROUTE_STATUSES,
    draftGradeIndex: 3,
    draftStatusIndex: 1,
    draftRoute: {
      colorName: storage.HOLD_COLORS[3].name,
      colorHex: storage.HOLD_COLORS[3].hex,
      colorBorder: storage.HOLD_COLORS[3].border,
      grade: ALL_GRADES[3],
      status: storage.ROUTE_STATUSES[1]
    },

    logForm: createEmptyLogForm(false),
    editingLogId: '',
    editingLogDate: '',
    editingOriginalImages: [],
    draftNewUploadedImages: [],

    incomingPlan: null,

    // 表格图生成与预览状态
    posterCanvasW: 750,
    posterCanvasH: 900,
    posterPreviewUrl: '',
    posterTitle: ''
  },

  onLoad(options) {
    const now = new Date();
    const todayStr = storage.formatDate(now);
    this.setData({
      year: now.getFullYear(),
      month: now.getMonth() + 1,
      todayStr,
      selectedDate: todayStr
    });

    // 解析从微信提醒通知点击进入的日期参数
    if (options && options.date && /^\d{4}-\d{2}-\d{2}$/.test(options.date)) {
      const [y, m] = options.date.split('-').map(Number);
      this.setData({
        year: y || now.getFullYear(),
        month: m || now.getMonth() + 1,
        selectedDate: options.date,
        canAddPlan: options.date >= todayStr,
        canAddLog: options.date <= todayStr
      });
    }

    // 解析好友分享的攀岩计划参数
    if (options && options.sharePlan) {
      try {
        const decoded = JSON.parse(decodeURIComponent(options.sharePlan));
        if (decoded && decoded.date && decoded.gym) {
          const [y, m] = decoded.date.split('-').map(Number);
          this.setData({
            year: y || now.getFullYear(),
            month: m || now.getMonth() + 1,
            selectedDate: decoded.date,
            canAddPlan: decoded.date >= todayStr,
            canAddLog: decoded.date <= todayStr,
            incomingPlan: decoded
          });
        }
      } catch (e) {
        // Invalid share payload
      }
    }
  },

  onShow() {
    this.refreshAll();
    storage.syncAllFromCloud().then(async (ok) => {
      if (ok) {
        this.refreshAll();
      } else {
        const converted = await storage.autoConvertExpiredPlans();
        if (converted > 0) this.refreshAll();
      }
    });
  },

  refreshAll() {
    this.buildCalendar();
    this.loadSelectedDay();
    this.syncDatePermissions();
    const mergedGyms = [...storage.PRESET_GYMS];
    storage.getRecentGyms().forEach((g) => {
      if (g && !mergedGyms.includes(g)) mergedGyms.push(g);
    });
    this.setData({ gymOptions: mergedGyms });
  },

  syncDatePermissions() {
    const todayStr = storage.formatDate();
    const sel = this.data.selectedDate || todayStr;
    const canAddPlan = sel >= todayStr;
    const canAddLog = sel <= todayStr;
    const patch = { todayStr, canAddPlan, canAddLog };
    if (!canAddPlan && this.data.showPlanForm) patch.showPlanForm = false;
    if (!canAddLog && this.data.showLogForm) patch.showLogForm = false;
    this.setData(patch);
  },

  buildCalendar() {
    const { year, month, todayStr } = this.data;
    const logsMap = storage.getAllCalendarLogs();
    const plansMap = storage.getAllCalendarPlans();
    const hangDateSet = {};
    storage.getHangTests().forEach((t) => {
      if (t && t.date) hangDateSet[t.date] = true;
    });

    const firstDay = new Date(year, month - 1, 1);
    const startWeekday = (firstDay.getDay() + 6) % 7; // Monday = 0
    const daysInMonth = new Date(year, month, 0).getDate();
    const prevMonthDays = new Date(year, month - 1, 0).getDate();

    const cells = [];

    // 上月补位
    for (let i = startWeekday - 1; i >= 0; i--) {
      const d = new Date(year, month - 2, prevMonthDays - i);
      const ds = storage.formatDate(d);
      cells.push({
        day: d.getDate(),
        dateStr: ds,
        isCurrentMonth: false,
        isToday: ds === todayStr,
        hasLog: (logsMap[ds] || []).length > 0,
        hasPlan: (plansMap[ds] || []).length > 0,
        hasHangTest: !!hangDateSet[ds]
      });
    }

    // 当月
    let monthLogDays = 0;
    let monthRouteCount = 0;
    for (let day = 1; day <= daysInMonth; day++) {
      const d = new Date(year, month - 1, day);
      const ds = storage.formatDate(d);
      const dayLogs = logsMap[ds] || [];
      if (dayLogs.length > 0) {
        monthLogDays += 1;
        dayLogs.forEach((s) => { monthRouteCount += (s.routes || []).length; });
      }
      cells.push({
        day,
        dateStr: ds,
        isCurrentMonth: true,
        isToday: ds === todayStr,
        hasLog: dayLogs.length > 0,
        hasPlan: (plansMap[ds] || []).length > 0,
        hasHangTest: !!hangDateSet[ds]
      });
    }

    // 下月补齐到 42 格（或 35 格）
    const targetLen = cells.length <= 35 ? 35 : 42;
    let nextDay = 1;
    while (cells.length < targetLen) {
      const d = new Date(year, month, nextDay++);
      const ds = storage.formatDate(d);
      cells.push({
        day: d.getDate(),
        dateStr: ds,
        isCurrentMonth: false,
        isToday: ds === todayStr,
        hasLog: (logsMap[ds] || []).length > 0,
        hasPlan: (plansMap[ds] || []).length > 0,
        hasHangTest: !!hangDateSet[ds]
      });
    }

    this.setData({
      calendarDays: cells,
      monthLogDays,
      monthRouteCount
    });
  },

  loadSelectedDay() {
    const ds = this.data.selectedDate;
    const dayLogs = storage.getLogsByDate(ds);
    this.setData({
      dayPlans: storage.getPlansByDate(ds),
      dayLogs,
      dayHangTests: storage.getHangTestsByDate(ds)
    });
    this._hydrateLogImageUrls(dayLogs);
  },

  async _hydrateLogImageUrls(logs) {
    const urls = [];
    (logs || []).forEach((log) => {
      if (log && Array.isArray(log.images)) {
        log.images.forEach((u) => { if (u) urls.push(u); });
      }
    });
    if (urls.length === 0) return;
    const resolvedMap = await cloud.resolveImageUrlMap(urls);
    if (Object.keys(resolvedMap).length > 0) {
      this.setData({ imageUrlMap: { ...this.data.imageUrlMap, ...resolvedMap } });
    }
  },

  deleteDayHangTest(e) {
    const id = e.currentTarget.dataset.id;
    wx.showModal({
      title: '删除测验记录',
      content: '确认从云端删除这条指力测验记录吗？',
      success: async (res) => {
        if (res.confirm) {
          try {
            await storage.deleteHangTest(id);
            this.refreshAll();
            wx.showToast({ title: '已删除', icon: 'success' });
          } catch (err) {
            console.error('[calendar] deleteHangTest failed:', err);
            wx.showToast({ title: '云端删除失败', icon: 'none' });
          }
        }
      }
    });
  },

  prevMonth() {
    let { year, month } = this.data;
    month -= 1;
    if (month < 1) {
      month = 12;
      year -= 1;
    }
    this.setData({ year, month });
    this.buildCalendar();
  },

  nextMonth() {
    let { year, month } = this.data;
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
    this.setData({ year, month });
    this.buildCalendar();
  },

  jumpToday() {
    const now = new Date();
    const todayStr = storage.formatDate(now);
    this.setData({
      year: now.getFullYear(),
      month: now.getMonth() + 1,
      selectedDate: todayStr
    });
    this.refreshAll();
  },

  selectDate(e) {
    const ds = e.currentTarget.dataset.date;
    const [y, m] = ds.split('-').map(Number);
    this.setData({
      year: y,
      month: m,
      selectedDate: ds
    });
    this.refreshAll();
  },

  // ================= 攀岩计划 =================
  noop() {},

  closeFormModals() {
    // 取消编辑/新建时，仅清理本次尚未保存的新上传云图，绝不误删原记录已有云图
    if (this.data.draftNewUploadedImages.length > 0) {
      cloud.deleteCloudFiles(this.data.draftNewUploadedImages);
    }
    this.setData({
      showPlanForm: false,
      showLogForm: false,
      editingPlanId: '',
      editingPlanDate: '',
      planForm: createEmptyPlanForm(false),
      editingLogId: '',
      editingLogDate: '',
      editingOriginalImages: [],
      draftNewUploadedImages: [],
      logForm: createEmptyLogForm(false)
    });
  },

  togglePlanForm(e) {
    if (!this.data.canAddPlan) {
      wx.showToast({ title: '攀岩计划只能添加到当天或未来日期', icon: 'none' });
      return;
    }
    const isSecret = Boolean(e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.secret === '1');
    if (this.data.showPlanForm && !this.data.editingPlanId && Boolean(this.data.planForm.isSecret) === isSecret) {
      this.closeFormModals();
      return;
    }
    this.setData({
      showPlanForm: true,
      showLogForm: false,
      editingPlanId: '',
      editingPlanDate: this.data.selectedDate,
      planForm: createEmptyPlanForm(isSecret)
    });
  },

  editPlan(e) {
    const id = e.currentTarget.dataset.id;
    const target = (this.data.dayPlans || []).find((x) => x.id === id);
    if (!target) return;
    const { startTime, endTime } = parsePlanTimeSlot(target.timeSlot);
    this.setData({
      showPlanForm: true,
      showLogForm: false,
      editingPlanId: target.id,
      editingPlanDate: target.date || this.data.selectedDate,
      planForm: {
        id: target.id,
        _id: target._id || target.id,
        fromFriend: target.fromFriend || '',
        isSecret: Boolean(target.isSecret),
        gym: target.gym && target.gym !== '待定岩馆' ? target.gym : '',
        startTime,
        endTime,
        timeSlot: `${startTime} - ${endTime}`,
        goal: target.goal || ''
      }
    });
  },

  onPlanGymInput(e) {
    this.setData({ 'planForm.gym': e.detail.value });
  },

  pickPlanGym(e) {
    this.setData({ 'planForm.gym': e.currentTarget.dataset.gym });
  },

  onPlanStartTimeChange(e) {
    const startTime = e.detail.value;
    let endTime = this.data.planForm.endTime;
    if (startTime >= endTime) {
      const [h, m] = startTime.split(':').map(Number);
      const nextMins = Math.min(23 * 60 + 59, h * 60 + m + 120);
      const nh = String(Math.floor(nextMins / 60)).padStart(2, '0');
      const nm = String(nextMins % 60).padStart(2, '0');
      endTime = `${nh}:${nm}`;
    }
    this.setData({
      'planForm.startTime': startTime,
      'planForm.endTime': endTime,
      'planForm.timeSlot': `${startTime} - ${endTime}`
    });
  },

  onPlanEndTimeChange(e) {
    const endTime = e.detail.value;
    const startTime = this.data.planForm.startTime;
    if (endTime <= startTime) {
      wx.showToast({ title: '结束时间需晚于开始时间', icon: 'none' });
      return;
    }
    this.setData({
      'planForm.endTime': endTime,
      'planForm.timeSlot': `${startTime} - ${endTime}`
    });
  },

  onPlanGoalInput(e) {
    this.setData({ 'planForm.goal': e.detail.value });
  },

  async submitPlan() {
    const { selectedDate, editingPlanId, editingPlanDate, planForm } = this.data;
    const targetDate = editingPlanDate || selectedDate;
    const todayStr = storage.formatDate();
    if (targetDate < todayStr) {
      wx.showToast({ title: '攀岩计划只能添加到当天或未来日期', icon: 'none' });
      return;
    }
    if (!planForm.gym.trim()) {
      wx.showToast({ title: '请填写目标岩馆', icon: 'none' });
      return;
    }
    if (planForm.endTime <= planForm.startTime) {
      wx.showToast({ title: '结束时间需晚于开始时间', icon: 'none' });
      return;
    }

    wx.showLoading({ title: editingPlanId ? '保存修改...' : '保存中...', mask: true });
    let saved = false;
    let errText = '';
    try {
      await social.checkText(`${planForm.gym} ${planForm.goal || ''}`, 4);
      await storage.savePlanForDate(targetDate, {
        ...planForm,
        timeSlot: `${planForm.startTime} - ${planForm.endTime}`
      });
      this.setData({
        showPlanForm: false,
        editingPlanId: '',
        editingPlanDate: '',
        planForm: createEmptyPlanForm()
      });
      this.refreshAll();
      saved = true;
    } catch (err) {
      console.error('[calendar] savePlanForDate failed:', err);
      errText = (err && err.message && err.message.includes('违规'))
        ? err.message
        : cloud.formatCloudError(err, '云端保存失败，请检查网络');
    } finally {
      wx.hideLoading();
    }
    wx.showToast({
      title: saved ? (editingPlanId ? '计划已更新' : '计划已存云端') : errText,
      icon: saved ? 'success' : 'none'
    });
  },

  deletePlan(e) {
    const id = e.currentTarget.dataset.id;
    wx.showModal({
      title: '删除计划',
      content: '确认从云端删除这条攀岩计划吗？',
      success: async (res) => {
        if (res.confirm) {
          try {
            await storage.deletePlanByDate(this.data.selectedDate, id);
            this.refreshAll();
            wx.showToast({ title: '已删除', icon: 'success' });
          } catch (err) {
            console.error('[calendar] deletePlanByDate failed:', err);
            wx.showToast({ title: '云端删除失败', icon: 'none' });
          }
        }
      }
    });
  },

  // 微信好友分享：将约攀计划发送给好友，对方点击即可一键加入
  onShareAppMessage(res) {
    const profile = storage.getProfile();
    const sender = profile.nickname || '岩友';
    let targetPlan = null;

    if (res && res.from === 'button' && res.target && res.target.dataset.plan) {
      const candidate = res.target.dataset.plan;
      if (!candidate.isSecret) targetPlan = candidate;
    } else if (this.data.dayPlans.length > 0) {
      targetPlan = this.data.dayPlans.find((p) => !p.isSecret) || null;
    }

    if (targetPlan) {
      const payload = encodeURIComponent(JSON.stringify({
        date: targetPlan.date || this.data.selectedDate,
        gym: targetPlan.gym,
        timeSlot: targetPlan.timeSlot,
        goal: targetPlan.goal || '',
        fromFriend: sender
      }));
      return {
        title: `一起攀岩！${targetPlan.date || this.data.selectedDate} 去 ${targetPlan.gym}`,
        path: `/pages/calendar/calendar?sharePlan=${payload}`,
        imageUrl: '/images/share-plan.jpg'
      };
    }

    return {
      title: '攀岩之神 · 记录你的每一次攀爬与进步',
      path: '/pages/calendar/calendar',
      imageUrl: '/images/share-plan.jpg'
    };
  },

  dismissIncomingPlan() {
    this.setData({ incomingPlan: null });
  },

  async acceptIncomingPlan() {
    const p = this.data.incomingPlan;
    if (!p) return;
    const todayStr = storage.formatDate();
    if (p.date < todayStr) {
      this.setData({ incomingPlan: null });
      wx.showToast({ title: '该攀岩计划日期已过期，无法加入', icon: 'none' });
      return;
    }
    wx.showLoading({ title: '加入中...', mask: true });
    let ok = false;
    try {
      await storage.savePlanForDate(p.date, {
        gym: p.gym,
        timeSlot: p.timeSlot,
        goal: p.goal,
        fromFriend: p.fromFriend
      });
      this.setData({ incomingPlan: null });
      this.refreshAll();
      ok = true;
    } catch (err) {
      console.error('[calendar] acceptIncomingPlan failed:', err);
    } finally {
      wx.hideLoading();
    }
    wx.showToast({
      title: ok ? '已加入计划' : '加入云端失败，请重试',
      icon: ok ? 'success' : 'none'
    });
  },

  // ================= 攀爬打卡 =================
  toggleLogForm(e) {
    if (!this.data.canAddLog) {
      wx.showToast({ title: '攀岩记录只能记录到当天或之前的日期', icon: 'none' });
      return;
    }
    const isSecret = Boolean(e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.secret === '1');
    if (this.data.showLogForm && !this.data.editingLogId && Boolean(this.data.logForm.isSecret) === isSecret) {
      this.closeFormModals();
      return;
    }
    this.setData({
      showLogForm: true,
      showPlanForm: false,
      editingLogId: '',
      editingLogDate: this.data.selectedDate,
      editingOriginalImages: [],
      draftNewUploadedImages: [],
      logForm: createEmptyLogForm(isSecret)
    });
  },

  editLog(e) {
    const id = e.currentTarget.dataset.id;
    const target = (this.data.dayLogs || []).find((item) => item.id === id);
    if (!target) return;

    this.setData({
      showLogForm: true,
      showPlanForm: false,
      editingLogId: target.id,
      editingLogDate: target.date || this.data.selectedDate,
      editingOriginalImages: [...(target.images || [])],
      draftNewUploadedImages: [],
      logForm: {
        id: target.id,
        _id: target._id || target.id,
        fromPlanId: target.fromPlanId || '',
        isSecret: Boolean(target.isSecret),
        gym: target.gym || '',
        routes: (target.routes || []).map((r) => ({ ...r })),
        images: [...(target.images || [])],
        notes: target.notes || ''
      }
    });
  },

  onLogGymInput(e) {
    this.setData({ 'logForm.gym': e.detail.value });
  },

  pickLogGym(e) {
    this.setData({ 'logForm.gym': e.currentTarget.dataset.gym });
  },

  selectRouteColor(e) {
    const idx = Number(e.currentTarget.dataset.idx);
    const c = this.data.holdColors[idx];
    this.setData({
      'draftRoute.colorName': c.name,
      'draftRoute.colorHex': c.hex,
      'draftRoute.colorBorder': c.border
    });
  },

  onDraftGradeChange(e) {
    const idx = Number(e.detail.value);
    this.setData({
      draftGradeIndex: idx,
      'draftRoute.grade': this.data.allGrades[idx]
    });
  },

  onDraftStatusChange(e) {
    const idx = Number(e.detail.value);
    this.setData({
      draftStatusIndex: idx,
      'draftRoute.status': this.data.routeStatuses[idx]
    });
  },

  addRouteToDraft() {
    const r = this.data.draftRoute;
    const nextRoutes = [
      ...this.data.logForm.routes,
      {
        id: `rt_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
        ...r
      }
    ];
    this.setData({ 'logForm.routes': nextRoutes });
  },

  removeDraftRoute(e) {
    const id = e.currentTarget.dataset.id;
    const next = this.data.logForm.routes.filter((x) => x.id !== id);
    this.setData({ 'logForm.routes': next });
  },

  chooseImages() {
    const remain = 6 - this.data.logForm.images.length;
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
              const fileID = await cloud.uploadImage(f.tempFilePath, 'calendar');
              if (fileID && f.tempFilePath) {
                cloud.primeImageUrlCache(fileID, f.tempFilePath);
                localMapPatch[fileID] = f.tempFilePath;
              }
              return fileID;
            })
          );
          const validUrls = uploaded.filter(Boolean);
          this.setData({
            'logForm.images': [...this.data.logForm.images, ...validUrls],
            draftNewUploadedImages: [...this.data.draftNewUploadedImages, ...validUrls],
            imageUrlMap: { ...this.data.imageUrlMap, ...localMapPatch }
          });
        } catch (err) {
          console.error('[calendar] uploadImage failed:', err);
          errText = cloud.formatCloudError(err, '图片上传云存储失败');
        } finally {
          wx.hideLoading();
        }
        if (errText) {
          wx.showToast({ title: errText, icon: 'none', duration: 3000 });
        }
      },
      fail: (err) => {
        const msg = String((err && err.errMsg) || '');
        if (msg.includes('cancel')) return;
        console.error('[calendar] chooseMedia failed:', err);
        wx.showToast({
          title: cloud.formatCloudError(err, '无法打开相册，请检查权限'),
          icon: 'none',
          duration: 3000
        });
      }
    });
  },

  removeDraftImage(e) {
    const idx = Number(e.currentTarget.dataset.idx);
    const next = [...this.data.logForm.images];
    const [removed] = next.splice(idx, 1);
    const patch = { 'logForm.images': next };
    // 若是本次草稿刚上传的图则立即清理；若属于原记录已保存的图，留待点击「保存修改」时再清理
    if (removed && this.data.draftNewUploadedImages.includes(removed)) {
      cloud.deleteCloudFiles([removed]);
      patch.draftNewUploadedImages = this.data.draftNewUploadedImages.filter((u) => u !== removed);
    }
    this.setData(patch);
  },

  async previewDraftImage(e) {
    const rawUrls = this.data.logForm.images || [];
    const currentRaw = e.currentTarget.dataset.url;
    const idx = Math.max(0, rawUrls.indexOf(currentRaw));
    const resolved = await cloud.resolveImageUrls(rawUrls);
    wx.previewImage({
      current: resolved[idx] || currentRaw,
      urls: resolved
    });
  },

  async previewLogImage(e) {
    const rawUrls = e.currentTarget.dataset.urls || [];
    const currentRaw = e.currentTarget.dataset.current;
    const idx = Math.max(0, rawUrls.indexOf(currentRaw));
    const resolved = await cloud.resolveImageUrls(rawUrls);
    wx.previewImage({
      current: resolved[idx] || currentRaw,
      urls: resolved
    });
  },

  onLogNotesInput(e) {
    this.setData({ 'logForm.notes': e.detail.value });
  },

  async submitLog() {
    const { selectedDate, editingLogId, editingLogDate, editingOriginalImages, logForm } = this.data;
    const targetDate = editingLogId ? (editingLogDate || selectedDate) : selectedDate;
    const todayStr = storage.formatDate();
    if (targetDate > todayStr) {
      wx.showToast({ title: '攀岩记录只能记录到当天或之前的日期', icon: 'none' });
      return;
    }
    if (!logForm.gym.trim()) {
      wx.showToast({ title: '请填写打卡岩馆', icon: 'none' });
      return;
    }
    wx.showLoading({ title: editingLogId ? '保存修改中...' : '打卡保存中...', mask: true });
    let saved = false;
    let errText = '';
    try {
      await social.checkText(`${logForm.gym} ${logForm.notes || ''}`, 4);
      await storage.saveLogForDate(targetDate, logForm);
      // 编辑提交成功后，清理本次被用户删掉的原云端图片
      if (editingLogId && editingOriginalImages.length > 0) {
        const removedOld = editingOriginalImages.filter((u) => !(logForm.images || []).includes(u));
        if (removedOld.length > 0) {
          cloud.deleteCloudFiles(removedOld);
        }
      }
      this.setData({
        showLogForm: false,
        editingLogId: '',
        editingLogDate: '',
        editingOriginalImages: [],
        draftNewUploadedImages: [],
        logForm: createEmptyLogForm(false)
      });
      this.refreshAll();
      saved = true;
    } catch (err) {
      console.error('[calendar] saveLogForDate failed:', err);
      errText = (err && err.message && err.message.includes('违规'))
        ? err.message
        : cloud.formatCloudError(err, '云端保存失败，请检查网络');
    } finally {
      wx.hideLoading();
    }
    wx.showToast({
      title: saved ? (editingLogId ? '修改已存云端！' : '打卡已存云端！') : errText,
      icon: saved ? 'success' : 'none'
    });
  },

  deleteLog(e) {
    const id = e.currentTarget.dataset.id;
    wx.showModal({
      title: '删除打卡记录',
      content: '确认从云端删除这场攀爬记录吗？',
      success: async (res) => {
        if (res.confirm) {
          try {
            await storage.deleteLogByDate(this.data.selectedDate, id);
            this.refreshAll();
            wx.showToast({ title: '已删除', icon: 'success' });
          } catch (err) {
            console.error('[calendar] deleteLogByDate failed:', err);
            wx.showToast({ title: '云端删除失败', icon: 'none' });
          }
        }
      }
    });
  },

  // ================= 一键生成本周 / 本月记录表格图 =================
  async generateTableImage(e) {
    const range = e.currentTarget.dataset.range || 'week';
    wx.showLoading({ title: '正在生成表格图...', mask: true });

    try {
      const logsMap = storage.getAllCalendarLogs();
      const plansMap = storage.getAllCalendarPlans();
      const hangTests = storage.getHangTests();
      const profile = storage.getProfile();
      const tableData = range === 'month'
        ? poster.buildMonthTableData(this.data.year, this.data.month, logsMap, plansMap, hangTests)
        : poster.buildWeekTableData(this.data.selectedDate, logsMap, plansMap, hangTests);

      const layout = poster.layoutClimbingTable(tableData);
      await new Promise((resolve) => {
        this.setData(
          { posterCanvasW: layout.W, posterCanvasH: layout.totalH },
          () => setTimeout(resolve, 60)
        );
      });

      const canvas = await new Promise((resolve, reject) => {
        wx.createSelectorQuery()
          .in(this)
          .select('#logTableCanvas')
          .fields({ node: true, size: true })
          .exec((res) => {
            const node = res && res[0] && res[0].node;
            if (node) resolve(node);
            else reject(new Error('无法获取 Canvas 节点'));
          });
      });

      const ctx = canvas.getContext('2d');
      const { width, height, dpr } = poster.drawClimbingTablePoster(canvas, ctx, tableData, profile);
      const tempFilePath = await poster.exportCanvasToTempFile(canvas, width, height, dpr);

      this.setData({
        posterPreviewUrl: tempFilePath,
        posterTitle: tableData.title
      });
    } catch (err) {
      console.error('[calendar] generateTableImage failed:', err);
      wx.hideLoading();
      wx.showToast({ title: '图片生成失败，请重试', icon: 'none' });
      return;
    }

    wx.hideLoading();
  },

  async savePosterToAlbum() {
    if (!this.data.posterPreviewUrl) return;
    await poster.saveImageToAlbum(this.data.posterPreviewUrl);
  },

  previewPosterFull() {
    if (!this.data.posterPreviewUrl) return;
    wx.previewImage({
      current: this.data.posterPreviewUrl,
      urls: [this.data.posterPreviewUrl]
    });
  },

  closePosterModal() {
    this.setData({ posterPreviewUrl: '' });
  }
});
