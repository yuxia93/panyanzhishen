const storage = require('../../utils/storage');
const cloud = require('../../utils/cloud');
const social = require('../../utils/social');

Page({
  data: {
    targetOpenid: '',
    loading: true,
    errorMsg: '',
    isSelf: false,
    isFollowed: false,
    followBusy: false,
    calendarPublic: true,

    profile: {},
    cityText: '未设置城市',
    apeInfo: { display: '--', label: '未计算' },
    showApe: true,
    showAnyBody: true,
    career: {
      climbDays: 0,
      gymCount: 0,
      totalRoutes: 0,
      bestHangStr: '--'
    },

    weekDays: ['一', '二', '三', '四', '五', '六', '日'],
    year: 2026,
    month: 1,
    todayStr: '',
    selectedDate: '',
    calendarDays: [],
    monthLogDays: 0,
    monthRouteCount: 0,
    dayPlans: [],
    dayLogs: []
  },

  logsMap: {},
  plansMap: {},

  onLoad(options) {
    const now = new Date();
    const todayStr = storage.formatDate(now);
    const openid = options && options.openid ? decodeURIComponent(options.openid) : '';

    this.setData({
      targetOpenid: openid,
      year: now.getFullYear(),
      month: now.getMonth() + 1,
      todayStr,
      selectedDate: todayStr
    });

    if (!openid) {
      this.setData({ loading: false, errorMsg: '缺少岩友信息' });
      return;
    }

    this.loadUserDetail();
  },

  async loadUserDetail() {
    this.setData({ loading: true, errorMsg: '' });
    try {
      const res = await social.getUserDetail(this.data.targetOpenid);
      const profile = res.profile || {};
      const pub = profile.publicFields || {};
      const showHeight = pub.height !== false;
      const showWeight = pub.weight !== false;
      const showWingspan = pub.wingspan !== false;
      const showApe = showHeight && showWingspan;
      const showAnyBody = showHeight || showWeight || showWingspan;
      const apeInfo = showApe ? storage.calcApeIndex(profile.height, profile.wingspan) : { display: '--', label: '未公开' };
      const cityText = profile.city && profile.city.length > 0
        ? `📍 ${profile.city.slice(0, 2).join(' · ')}`
        : '📍 未设置城市';

      const calendarPublic = res.calendarPublic !== false;
      this.logsMap = calendarPublic ? (res.logsMap || {}) : {};
      this.plansMap = calendarPublic ? (res.plansMap || {}) : {};

      wx.setNavigationBarTitle({ title: profile.nickname || '岩友主页' });

      this.setData({
        loading: false,
        isSelf: Boolean(res.isSelf),
        isFollowed: Boolean(res.isFollowed),
        calendarPublic,
        profile,
        cityText,
        apeInfo,
        showApe,
        showAnyBody,
        career: res.career || { climbDays: 0, gymCount: 0, totalRoutes: 0, bestHangStr: '--' }
      });

      if (calendarPublic) {
        this.buildCalendar();
        this.loadSelectedDay();
      }
    } catch (err) {
      console.error('[friend-detail] load failed:', err);
      this.setData({
        loading: false,
        errorMsg: (err && err.message) || '加载岩友主页失败'
      });
    }
  },

  buildCalendar() {
    const { year, month, todayStr } = this.data;
    const logsMap = this.logsMap || {};
    const plansMap = this.plansMap || {};

    const firstDay = new Date(year, month - 1, 1);
    const startWeekday = (firstDay.getDay() + 6) % 7;
    const daysInMonth = new Date(year, month, 0).getDate();
    const prevMonthDays = new Date(year, month - 1, 0).getDate();

    const cells = [];

    for (let i = startWeekday - 1; i >= 0; i--) {
      const d = new Date(year, month - 2, prevMonthDays - i);
      const ds = storage.formatDate(d);
      cells.push({
        day: d.getDate(),
        dateStr: ds,
        isCurrentMonth: false,
        isToday: ds === todayStr,
        hasLog: (logsMap[ds] || []).length > 0,
        hasPlan: ds >= todayStr && (plansMap[ds] || []).length > 0
      });
    }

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
        hasPlan: ds >= todayStr && (plansMap[ds] || []).length > 0
      });
    }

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
        hasPlan: ds >= todayStr && (plansMap[ds] || []).length > 0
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
    const todayStr = this.data.todayStr || storage.formatDate();
    this.setData({
      dayPlans: ds >= todayStr ? ((this.plansMap && this.plansMap[ds]) || []) : [],
      dayLogs: (this.logsMap && this.logsMap[ds]) || []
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
    this.buildCalendar();
    this.loadSelectedDay();
  },

  selectDate(e) {
    const ds = e.currentTarget.dataset.date;
    const [y, m] = ds.split('-').map(Number);
    this.setData({
      year: y,
      month: m,
      selectedDate: ds
    });
    this.buildCalendar();
    this.loadSelectedDay();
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

  async followCurrentUser() {
    if (this.data.isSelf || this.data.isFollowed || this.data.followBusy) return;
    this.setData({ followBusy: true });
    wx.showLoading({ title: '关注中...', mask: true });
    let ok = false;
    let errMsg = '';
    try {
      await social.followUser(this.data.targetOpenid);
      this.setData({ isFollowed: true });
      ok = true;
    } catch (err) {
      console.error('[friend-detail] followUser failed:', err);
      errMsg = (err && err.message) || '';
    } finally {
      this.setData({ followBusy: false });
      wx.hideLoading();
    }
    wx.showToast({
      title: ok ? '已关注' : (errMsg || '关注失败，请重试'),
      icon: ok ? 'success' : 'none'
    });
  },

  unfollowCurrentUser() {
    if (this.data.isSelf || !this.data.isFollowed || this.data.followBusy) return;
    wx.showModal({
      title: '取消关注',
      content: `确认取消关注 ${this.data.profile.nickname || '该岩友'} 吗？`,
      confirmColor: '#DC2626',
      success: async (res) => {
        if (!res.confirm) return;
        this.setData({ followBusy: true });
        wx.showLoading({ title: '处理中...', mask: true });
        let ok = false;
        try {
          await social.unfollowUser(this.data.targetOpenid);
          this.setData({ isFollowed: false });
          ok = true;
        } catch (err) {
          console.error('[friend-detail] unfollowUser failed:', err);
        } finally {
          this.setData({ followBusy: false });
          wx.hideLoading();
        }
        if (ok) {
          wx.showToast({ title: '已取消关注', icon: 'success' });
          setTimeout(() => wx.navigateBack(), 450);
        } else {
          wx.showToast({ title: '操作失败，请重试', icon: 'none' });
        }
      }
    });
  }
});
