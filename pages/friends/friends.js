const social = require('../../utils/social');

Page({
  data: {
    loading: true,
    following: [],

    searchKeyword: '',
    searching: false,
    searchResult: null, // { user, isSelf, isFollowed }
    searchNotFound: false,
    followingAction: false
  },

  onShow() {
    // 顺手确保当前用户已生成唯一 ID（仅存云端，不在岩圈展示他人 ID）
    social.ensureMyId().catch(() => {});
    this.loadFollowing();
  },

  async onPullDownRefresh() {
    await this.loadFollowing();
    wx.stopPullDownRefresh();
  },

  formatCity(city) {
    return Array.isArray(city) && city.length > 0 ? city.slice(0, 2).join(' · ') : '';
  },

  async loadFollowing() {
    this.setData({ loading: true });
    try {
      const res = await social.listFollowing();
      const list = (res.following || []).map((u) => ({
        ...u,
        cityText: this.formatCity(u.city)
      }));
      this.setData({ following: list });
    } catch (err) {
      console.warn('[yanquan] listFollowing failed:', err);
    } finally {
      this.setData({ loading: false });
    }
  },

  onSearchInput(e) {
    const val = (e.detail.value || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
    this.setData({
      searchKeyword: val,
      searchNotFound: false,
      searchResult: val ? this.data.searchResult : null
    });
  },

  clearSearch() {
    this.setData({
      searchKeyword: '',
      searchResult: null,
      searchNotFound: false
    });
  },

  async onSearchId() {
    const id = (this.data.searchKeyword || '').trim().toUpperCase();
    if (!id) {
      wx.showToast({ title: '请输入岩友 ID', icon: 'none' });
      return;
    }
    if (this.data.searching) return;

    this.setData({ searching: true, searchNotFound: false, searchResult: null });
    try {
      const res = await social.searchUserById(id);
      if (!res.found || !res.user) {
        this.setData({ searchNotFound: true, searchResult: null });
      } else {
        this.setData({
          searchNotFound: false,
          searchResult: {
            isSelf: Boolean(res.isSelf),
            isFollowed: Boolean(res.isFollowed),
            user: {
              ...res.user,
              cityText: this.formatCity(res.user.city)
            }
          }
        });
      }
    } catch (err) {
      wx.showToast({ title: (err && err.message) || '搜索失败，请重试', icon: 'none' });
    } finally {
      this.setData({ searching: false });
    }
  },

  async followSearchedUser() {
    const sr = this.data.searchResult;
    if (!sr || !sr.user || sr.isSelf || sr.isFollowed || this.data.followingAction) return;

    this.setData({ followingAction: true });
    wx.showLoading({ title: '关注中...', mask: true });
    let ok = false;
    try {
      await social.followUser(sr.user.openid);
      this.setData({ 'searchResult.isFollowed': true });
      await this.loadFollowing();
      ok = true;
    } catch (err) {
      console.error('[yanquan] followUser failed:', err);
    } finally {
      this.setData({ followingAction: false });
      wx.hideLoading();
    }
    wx.showToast({
      title: ok ? '已关注该岩友' : '关注失败，请重试',
      icon: ok ? 'success' : 'none'
    });
  },

  openUserDetail(e) {
    const openid = e.currentTarget.dataset.openid;
    if (!openid) return;
    wx.navigateTo({
      url: `/pages/friend-detail/friend-detail?openid=${encodeURIComponent(openid)}`
    });
  }
});
