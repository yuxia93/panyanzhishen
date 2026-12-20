const storage = require('../../utils/storage');

const ALL_GRADES = [...storage.BOULDER_GRADES, ...storage.ROUTE_GRADES];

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
    recentGyms: [],

    showPlanForm: false,
    showLogForm: false,

    planForm: {
      gym: '',
      timeSlot: '19:00 - 21:30',
      goal: ''
    },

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

    logForm: {
      gym: '',
      routes: [],
      images: [],
      notes: ''
    },

    incomingPlan: null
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
  },

  refreshAll() {
    this.buildCalendar();
    this.loadSelectedDay();
    this.setData({ recentGyms: storage.getRecentGyms() });
  },

  buildCalendar() {
    const { year, month, todayStr } = this.data;
    const logsMap = storage.getAllCalendarLogs();
    const plansMap = storage.getAllCalendarPlans();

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
        hasPlan: (plansMap[ds] || []).length > 0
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
        hasPlan: (plansMap[ds] || []).length > 0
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
        hasPlan: (plansMap[ds] || []).length > 0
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
    this.setData({
      dayPlans: storage.getPlansByDate(ds),
      dayLogs: storage.getLogsByDate(ds)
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
  togglePlanForm() {
    this.setData({
      showPlanForm: !this.data.showPlanForm,
      showLogForm: false
    });
  },

  onPlanGymInput(e) {
    this.setData({ 'planForm.gym': e.detail.value });
  },

  pickPlanGym(e) {
    this.setData({ 'planForm.gym': e.currentTarget.dataset.gym });
  },

  onPlanTimeInput(e) {
    this.setData({ 'planForm.timeSlot': e.detail.value });
  },

  onPlanGoalInput(e) {
    this.setData({ 'planForm.goal': e.detail.value });
  },

  submitPlan() {
    const { selectedDate, planForm } = this.data;
    if (!planForm.gym.trim()) {
      wx.showToast({ title: '请填写目标岩馆', icon: 'none' });
      return;
    }
    storage.savePlanForDate(selectedDate, planForm);
    this.setData({
      showPlanForm: false,
      planForm: { gym: '', timeSlot: '19:00 - 21:30', goal: '' }
    });
    this.refreshAll();
    wx.showToast({ title: '计划已保存', icon: 'success' });
  },

  deletePlan(e) {
    const id = e.currentTarget.dataset.id;
    wx.showModal({
      title: '删除计划',
      content: '确认删除这条攀岩计划吗？',
      success: (res) => {
        if (res.confirm) {
          storage.deletePlanByDate(this.data.selectedDate, id);
          this.refreshAll();
        }
      }
    });
  },

  // 微信好友分享当天计划
  onShareAppMessage(res) {
    const profile = storage.getProfile();
    const sender = profile.nickname || '岩友';
    let targetPlan = null;

    if (res && res.from === 'button' && res.target && res.target.dataset.plan) {
      targetPlan = res.target.dataset.plan;
    } else if (this.data.dayPlans.length > 0) {
      targetPlan = this.data.dayPlans[0];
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
        title: `一起爬岩！${targetPlan.date || this.data.selectedDate} 去 ${targetPlan.gym}`,
        path: `/pages/calendar/calendar?sharePlan=${payload}`
      };
    }

    return {
      title: '攀岩之神 · 记录你的每一次攀爬与进步',
      path: '/pages/calendar/calendar'
    };
  },

  dismissIncomingPlan() {
    this.setData({ incomingPlan: null });
  },

  acceptIncomingPlan() {
    const p = this.data.incomingPlan;
    if (!p) return;
    storage.savePlanForDate(p.date, {
      gym: p.gym,
      timeSlot: p.timeSlot,
      goal: p.goal,
      fromFriend: p.fromFriend
    });
    this.setData({ incomingPlan: null });
    this.refreshAll();
    wx.showToast({ title: '已加入我的攀岩计划', icon: 'success' });
  },

  // ================= 攀爬打卡 =================
  toggleLogForm() {
    this.setData({
      showLogForm: !this.data.showLogForm,
      showPlanForm: false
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
    wx.vibrateShort({ type: 'light' });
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
      sourceType: ['album', 'camera'],
      success: (res) => {
        const files = res.tempFiles || [];
        const fs = wx.getFileSystemManager();
        const savedList = [];
        let doneCount = 0;

        files.forEach((f) => {
          fs.saveFile({
            tempFilePath: f.tempFilePath,
            success: (sRes) => {
              savedList.push(sRes.savedFilePath);
            },
            fail: () => {
              savedList.push(f.tempFilePath);
            },
            complete: () => {
              doneCount += 1;
              if (doneCount === files.length) {
                this.setData({
                  'logForm.images': [...this.data.logForm.images, ...savedList]
                });
              }
            }
          });
        });
      }
    });
  },

  removeDraftImage(e) {
    const idx = Number(e.currentTarget.dataset.idx);
    const next = [...this.data.logForm.images];
    next.splice(idx, 1);
    this.setData({ 'logForm.images': next });
  },

  previewDraftImage(e) {
    wx.previewImage({
      current: e.currentTarget.dataset.url,
      urls: this.data.logForm.images
    });
  },

  previewLogImage(e) {
    wx.previewImage({
      current: e.currentTarget.dataset.current,
      urls: e.currentTarget.dataset.urls
    });
  },

  onLogNotesInput(e) {
    this.setData({ 'logForm.notes': e.detail.value });
  },

  submitLog() {
    const { selectedDate, logForm } = this.data;
    if (!logForm.gym.trim()) {
      wx.showToast({ title: '请填写打卡岩馆', icon: 'none' });
      return;
    }
    storage.saveLogForDate(selectedDate, logForm);
    this.setData({
      showLogForm: false,
      logForm: { gym: '', routes: [], images: [], notes: '' }
    });
    this.refreshAll();
    wx.showToast({ title: '打卡成功！', icon: 'success' });
  },

  deleteLog(e) {
    const id = e.currentTarget.dataset.id;
    wx.showModal({
      title: '删除打卡记录',
      content: '确认删除这场攀爬记录吗？',
      success: (res) => {
        if (res.confirm) {
          storage.deleteLogByDate(this.data.selectedDate, id);
          this.refreshAll();
        }
      }
    });
  }
});
