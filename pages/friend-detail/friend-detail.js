const storage = require('../../utils/storage');
const cloud = require('../../utils/cloud');
const social = require('../../utils/social');

Page({
  data: {
    friendOpenid: '',
    loading: true,
    errorMsg: '',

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
    dayLogs: [],
    dayPlans: [],

    messages: [],
    draftMessage: '',
    sendingMsg: false
  },

  logsMap: {},
  plansMap: {},

  onLoad(options) {
    const now = new Date();
    const todayStr = storage.formatDate(now);
    const openid = options && options.openid ? decodeURIComponent(options.openid) : '';

    this.setData({
      friendOpenid: openid,
      year: now.getFullYear(),
      month: now.getMonth() + 1,
      todayStr,
      selectedDate: todayStr
    });

    if (openid) {
      this.loadFriendDetail();
    } else {
      this.setData({ loading: false, errorMsg: '缺少好友信息' });
    }
  },

  async loadFriendDetail() {
    this.setData({ loading: true, errorMsg: '' });
    try {
      const res = await social.getFriendDetail(this.data.friendOpenid);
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

      this.logsMap = res.logsMap || {};
      this.plansMap = res.plansMap || {};

      const messages = (res.messages || []).map((m) => ({
        ...m,
        timeText: social.formatMsgTime(m.createdAt)
      }));

      wx.setNavigationBarTitle({ title: profile.nickname || '好友档案' });

      this.setData({
        loading: false,
        profile,
        cityText,
        apeInfo,
        showApe,
        showAnyBody,
        career: res.career || { climbDays: 0, gymCount: 0, totalRoutes: 0, bestHangStr: '--' },
        messages
      });

      this.buildCalendar();
      this.loadSelectedDay();
    } catch (err) {
      console.error('[friend-detail] load failed:', err);
      this.setData({
        loading: false,
        errorMsg: (err && err.message) || '加载好友信息失败'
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
        hasPlan: (plansMap[ds] || []).length > 0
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
        hasPlan: (plansMap[ds] || []).length > 0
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
      dayLogs: (this.logsMap && this.logsMap[ds]) || [],
      dayPlans: (this.plansMap && this.plansMap[ds]) || []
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

  // ================= 双向私密留言 =================
  onDraftMessageInput(e) {
    this.setData({ draftMessage: e.detail.value });
  },

  async submitMessage() {
    const content = (this.data.draftMessage || '').trim();
    if (!content) {
      wx.showToast({ title: '请先输入留言内容', icon: 'none' });
      return;
    }
    if (this.data.sendingMsg) return;

    this.setData({ sendingMsg: true });
    wx.showLoading({ title: '发送中...', mask: true });
    let ok = false;
    let errMsg = '留言发送失败';
    try {
      const res = await social.sendMessage(this.data.friendOpenid, content);
      const item = {
        ...res.message,
        timeText: social.formatMsgTime(res.message.createdAt)
      };
      this.setData({
        draftMessage: '',
        messages: [item, ...this.data.messages]
      });
      ok = true;
    } catch (err) {
      console.error('[friend-detail] sendMessage failed:', err);
      if (err && err.message) errMsg = err.message;
    } finally {
      this.setData({ sendingMsg: false });
      wx.hideLoading();
    }
    wx.showToast({
      title: ok ? '留言已发送' : errMsg,
      icon: ok ? 'success' : 'none',
      duration: ok ? 1500 : 2500
    });
  },

  deleteMessage(e) {
    const id = e.currentTarget.dataset.id;
    wx.showModal({
      title: '删除留言',
      content: '确认删除这条留言吗？',
      success: async (res) => {
        if (!res.confirm) return;
        try {
          await social.deleteMessage(id);
          this.setData({
            messages: this.data.messages.filter((m) => m.id !== id)
          });
          wx.showToast({ title: '已删除', icon: 'success' });
        } catch (err) {
          wx.showToast({ title: '删除失败', icon: 'none' });
        }
      }
    });
  },

  removeFriend() {
    wx.showModal({
      title: '删除好友',
      content: `确认与 ${this.data.profile.nickname || '该岩友'} 解除好友关系吗？解除后双方将无法互看档案与日历。`,
      confirmColor: '#DC2626',
      success: async (res) => {
        if (!res.confirm) return;
        wx.showLoading({ title: '处理中...', mask: true });
        let ok = false;
        try {
          await social.removeFriend(this.data.friendOpenid);
          ok = true;
        } catch (err) {
          console.error('[friend-detail] removeFriend failed:', err);
        } finally {
          wx.hideLoading();
        }
        if (ok) {
          wx.showToast({ title: '已解除好友', icon: 'success' });
          setTimeout(() => wx.navigateBack(), 450);
        } else {
          wx.showToast({ title: '操作失败', icon: 'none' });
        }
      }
    });
  }
});
