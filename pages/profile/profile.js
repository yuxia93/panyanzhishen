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
    cardPreviewUrl: '',

    // 岩馆管理员申请 & 开发超管审核
    presetGyms: storage.PRESET_GYMS,
    isSuperAdmin: false,
    approvedGyms: [],
    myGymApplications: [],
    pendingAdminCount: 0,
    gymAdminSummary: '申请成为岩馆管理员，发布岩馆官方认证线路',
    showGymApplyModal: false,
    applyGym: storage.PRESET_GYMS[0],
    applyReason: '',
    submittingGymApply: false,
    showAdminReviewModal: false,
    reviewLoading: false,
    reviewApplications: []
  },

  onShow() {
    this.loadProfile();
    this.loadFollowers(!this.data.followersLoaded);
    this.loadGymAdminStatus();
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
        title: next ? '已设为公开' : '已设为不公开',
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

  goHoldMarker() {
    wx.navigateTo({ url: '/pages/hold-marker/hold-marker' });
  },

  goBoulderGame() {
    wx.navigateTo({ url: '/pages/boulder-game/boulder-game' });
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
  },

  // ================= 岩馆管理员申请 & 开发超级管理员审核 =================
  async loadGymAdminStatus() {
    try {
      const res = await social.getGymAdminStatus();
      const isSuperAdmin = Boolean(res && res.isSuperAdmin);
      const approvedGyms = (res && res.approvedGyms) || [];
      const myGymApplications = (res && res.myApplications) || [];
      const pendingMine = myGymApplications.filter((a) => a.status === 'pending').length;

      let gymAdminSummary = '申请成为岩馆管理员，发布岩馆官方认证线路';
      if (approvedGyms.length > 0) {
        gymAdminSummary = `已认证管理：${approvedGyms.join('、')}`;
      } else if (pendingMine > 0) {
        gymAdminSummary = `已有 ${pendingMine} 条岩馆管理员申请审核中`;
      }

      this.setData({
        isSuperAdmin,
        approvedGyms,
        myGymApplications,
        pendingAdminCount: Number((res && res.pendingCountForSuperAdmin) || 0),
        gymAdminSummary
      });
    } catch (e) {
      console.warn('[profile] loadGymAdminStatus failed:', e);
    }
  },

  openGymApplyModal() {
    this.setData({
      showGymApplyModal: true,
      applyGym: this.data.applyGym || storage.PRESET_GYMS[0],
      applyReason: ''
    });
    this.loadGymAdminStatus();
  },

  closeGymApplyModal() {
    this.setData({ showGymApplyModal: false });
  },

  pickApplyGym(e) {
    const gym = e.currentTarget.dataset.gym;
    if (gym) this.setData({ applyGym: gym });
  },

  onApplyReasonInput(e) {
    this.setData({ applyReason: e.detail.value });
  },

  async submitGymAdminApply() {
    if (this.data.submittingGymApply) return;
    const reason = String(this.data.applyReason || '').trim();
    if (!reason) {
      wx.showToast({ title: '请填写申请说明', icon: 'none' });
      return;
    }

    this.setData({ submittingGymApply: true });
    wx.showLoading({ title: '提交申请中...', mask: true });
    let ok = false;
    let errText = '提交失败，请重试';
    try {
      await social.applyGymAdmin(this.data.applyGym, reason);
      this.setData({ applyReason: '' });
      await this.loadGymAdminStatus();
      ok = true;
    } catch (err) {
      console.error('[profile] applyGymAdmin failed:', err);
      if (err && err.message) errText = err.message;
    } finally {
      this.setData({ submittingGymApply: false });
      wx.hideLoading();
    }
    wx.showToast({
      title: ok ? '已提交审核' : errText,
      icon: ok ? 'success' : 'none',
      duration: ok ? 1600 : 2400
    });
  },

  async openAdminReviewModal() {
    if (!this.data.isSuperAdmin) return;
    this.setData({
      showAdminReviewModal: true,
      reviewLoading: true
    });
    try {
      const res = await social.listGymAdminApplications();
      this.setData({
        reviewApplications: (res && res.applications) || [],
        reviewLoading: false
      });
    } catch (err) {
      console.error('[profile] listGymAdminApplications failed:', err);
      this.setData({ reviewLoading: false });
      wx.showToast({ title: (err && err.message) || '加载失败', icon: 'none' });
    }
  },

  closeAdminReviewModal() {
    this.setData({ showAdminReviewModal: false });
  },

  async handleReviewDecision(e) {
    const id = e.currentTarget.dataset.id;
    const decision = e.currentTarget.dataset.decision;
    if (!id || !decision) return;
    wx.showLoading({ title: '处理中...', mask: true });
    let ok = false;
    let errText = '操作失败，请重试';
    try {
      await social.reviewGymAdminApplication(id, decision);
      const next = (this.data.reviewApplications || []).map((item) => (
        item.id === id ? { ...item, status: decision } : item
      ));
      this.setData({ reviewApplications: next });
      await this.loadGymAdminStatus();
      ok = true;
    } catch (err) {
      console.error('[profile] reviewGymAdminApplication failed:', err);
      if (err && err.message) errText = err.message;
    } finally {
      wx.hideLoading();
    }
    wx.showToast({
      title: ok ? (decision === 'approved' ? '已通过认证' : '已更新状态') : errText,
      icon: ok ? 'success' : 'none'
    });
  }
});
