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
    regeneratingId: false,
    followers: [],
    followersLoaded: false,
    followersLoading: false,
    removingFollowerId: '',
    cardCanvasH: 1060,
    cardPreviewUrl: ''
  },

  onShow() {
    this.loadProfile();
    this.loadFollowers(!this.data.followersLoaded);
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

  async loadFollowers(showLoadingState = false) {
    if (showLoadingState) {
      this.setData({ followersLoading: true });
    }
    try {
      const res = await social.listFollowers();
      const list = (res.followers || []).map((u) => ({
        openid: u.openid,
        avatarUrl: u.avatarUrl || '/images/default-avatar.png',
        nickname: u.nickname || '攀岩岩友'
      }));
      this.setData({
        followers: list,
        followersLoaded: true
      });
    } catch (err) {
      console.warn('[profile] listFollowers failed:', err);
    } finally {
      if (showLoadingState) {
        this.setData({ followersLoading: false });
      }
    }
  },

  confirmRemoveFollower(e) {
    const openid = e.currentTarget.dataset.openid;
    const nickname = e.currentTarget.dataset.nickname || '该岩友';
    if (!openid || this.data.removingFollowerId) return;

    wx.showModal({
      title: '取消对方关注',
      content: `确认取消 ${nickname} 对你的关注吗？操作后对方将无法看到你，且不会收到通知。`,
      confirmText: '确认取消',
      confirmColor: '#DC2626',
      success: async (res) => {
        if (!res.confirm) return;
        this.setData({ removingFollowerId: openid });
        wx.showLoading({ title: '处理中...', mask: true });
        let ok = false;
        try {
          await social.removeFollower(openid);
          const next = (this.data.followers || []).filter((item) => item.openid !== openid);
          this.setData({ followers: next });
          ok = true;
        } catch (err) {
          console.error('[profile] removeFollower failed:', err);
        } finally {
          this.setData({ removingFollowerId: '' });
          wx.hideLoading();
        }
        wx.showToast({
          title: ok ? '已取消对方关注' : '操作失败，请重试',
          icon: ok ? 'success' : 'none'
        });
      }
    });
  },

  confirmRegenerateId() {
    if (this.data.regeneratingId) return;
    wx.showModal({
      title: '重新生成 ID',
      content: '重新生成后，已关注你的人将无法看到你，需要通过新 ID 重新搜索并关注。确认重新生成吗？',
      confirmText: '重新生成',
      confirmColor: '#DC2626',
      success: async (res) => {
        if (!res.confirm) return;
        this.setData({ regeneratingId: true });
        wx.showLoading({ title: '重新生成中...', mask: true });
        let newId = '';
        try {
          const result = await social.regenerateMyId();
          if (result && result.climberId) {
            newId = result.climberId;
            storage.setLocalClimberId(newId);
            this.setData({
              'profile.climberId': newId,
              followers: [],
              followersLoaded: true
            });
          }
        } catch (err) {
          console.error('[profile] regenerateMyId failed:', err);
        } finally {
          this.setData({ regeneratingId: false });
          wx.hideLoading();
        }
        wx.showToast({
          title: newId ? 'ID 已重新生成' : '生成失败，请重试',
          icon: newId ? 'success' : 'none'
        });
      }
    });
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

  // ================= 生成岩友资料卡 =================
  async generateClimberCard() {
    wx.showLoading({ title: '正在生成岩友资料卡...', mask: true });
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
      wx.showToast({ title: '资料卡生成失败，请重试', icon: 'none' });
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
