const storage = require('../../utils/storage');
const poster = require('../../utils/poster');
const social = require('../../utils/social');

Page({
  data: {
    profile: {},
    cityText: '未设置城市',
    apeInfo: { display: '--', label: '未计算' },
    career: {
      climbDays: 0,
      gymCount: 0,
      totalRoutes: 0,
      bestHangStr: '--'
    },
    savingSetting: false,
    cardCanvasH: 1060,
    cardPreviewUrl: ''
  },

  onShow() {
    this.loadProfile();
    storage.syncAllFromCloud().then(() => {
      this.loadProfile();
      this.ensureClimberId();
    });
  },

  async ensureClimberId() {
    const p = storage.getProfile();
    if (p && p.climberId) return;
    try {
      const res = await social.ensureMyId();
      if (res && res.climberId) {
        storage.setLocalClimberId(res.climberId);
        this.setData({ 'profile.climberId': res.climberId });
      }
    } catch (e) {
      console.warn('[profile] ensureMyId failed:', e);
    }
  },

  copyMyId() {
    const id = this.data.profile && this.data.profile.climberId;
    if (!id) {
      wx.showToast({ title: 'ID 生成中，请稍候', icon: 'none' });
      return;
    }
    wx.setClipboardData({
      data: id,
      success: () => {
        wx.showToast({ title: '已复制我的 ID', icon: 'success' });
      }
    });
  },

  async toggleCalendarPublic() {
    if (this.data.savingSetting) return;
    const prev = this.data.profile.calendarPublic !== false;
    const next = !prev;
    this.setData({
      savingSetting: true,
      'profile.calendarPublic': next
    });
    try {
      await storage.saveProfile({
        ...storage.getProfile(),
        calendarPublic: next
      });
      wx.showToast({
        title: next ? '攀岩日历已设为公开' : '攀岩日历已设为不公开',
        icon: 'success'
      });
    } catch (err) {
      console.error('[profile] toggleCalendarPublic failed:', err);
      this.setData({ 'profile.calendarPublic': prev });
      wx.showToast({ title: '设置保存失败，请重试', icon: 'none' });
    } finally {
      this.setData({ savingSetting: false });
    }
  },

  loadProfile() {
    const profile = storage.getProfile();
    const apeInfo = storage.calcApeIndex(profile.height, profile.wingspan);
    const cityText = profile.city && profile.city.length > 0
      ? `📍 ${profile.city.slice(0, 2).join(' · ')}`
      : '📍 未设置城市';

    this.setData({
      profile,
      cityText,
      apeInfo,
      career: storage.getCareerStats()
    });
  },

  goEdit() {
    wx.navigateTo({ url: '/pages/profile-edit/profile-edit' });
  },

  // ================= 生成岩友名片 =================
  async generateClimberCard() {
    wx.showLoading({ title: '正在生成岩友名片...', mask: true });
    try {
      const targetH = poster.calcClimberCardHeight(this.data.profile, this.data.apeInfo);
      if (targetH !== this.data.cardCanvasH) {
        await new Promise((resolve) => this.setData({ cardCanvasH: targetH }, resolve));
      }
      const canvas = await new Promise((resolve, reject) => {
        wx.createSelectorQuery()
          .in(this)
          .select('#climberCardCanvas')
          .fields({ node: true, size: true })
          .exec((res) => {
            const node = res && res[0] && res[0].node;
            if (node) resolve(node);
            else reject(new Error('无法获取 Canvas 节点'));
          });
      });

      const ctx = canvas.getContext('2d');
      const { width, height, dpr } = await poster.drawClimberCardPoster(canvas, ctx, {
        profile: this.data.profile,
        cityText: this.data.cityText,
        apeInfo: this.data.apeInfo,
        career: this.data.career
      });
      const tempFilePath = await poster.exportCanvasToTempFile(canvas, width, height, dpr);

      this.setData({ cardPreviewUrl: tempFilePath });
    } catch (err) {
      console.error('[profile] generateClimberCard failed:', err);
      wx.hideLoading();
      wx.showToast({ title: '名片生成失败，请重试', icon: 'none' });
      return;
    }
    wx.hideLoading();
  },

  async saveCardToAlbum() {
    if (!this.data.cardPreviewUrl) return;
    await poster.saveImageToAlbum(this.data.cardPreviewUrl);
  },

  previewCardFull() {
    if (!this.data.cardPreviewUrl) return;
    wx.previewImage({
      current: this.data.cardPreviewUrl,
      urls: [this.data.cardPreviewUrl]
    });
  },

  noop() {},

  closeCardModal() {
    this.setData({ cardPreviewUrl: '' });
  }
});
