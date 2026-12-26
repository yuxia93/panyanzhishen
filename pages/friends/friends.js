const social = require('../../utils/social');

Page({
  data: {
    loading: true,
    following: [],
    savedRouteCount: 0,
    maxFollowing: social.MAX_FOLLOWING,
    maxSavedRoutes: social.MAX_SAVED_ROUTES,

    searchKeyword: '',
    searching: false,
    searchResult: null, // { user, isSelf, isFollowed }
    searchNotFound: false,
    followingAction: false
  },

  onShow() {
    social.ensureMyId().catch(() => {});
    this.loadAll();
  },

  async onPullDownRefresh() {
    await this.loadAll();
    wx.stopPullDownRefresh();
  },

  formatCity(city) {
    return Array.isArray(city) && city.length > 0 ? city.slice(0, 2).join(' · ') : '';
  },

  async loadAll() {
    this.setData({ loading: true });
    try {
      const [followRes, routesRes] = await Promise.all([
        social.listFollowing().catch(() => ({ following: [] })),
        social.listMyRoutes().catch(() => ({ routes: [] }))
      ]);
      const following = (followRes.following || []).map((u) => ({
        ...u,
        cityText: this.formatCity(u.city)
      }));
      const savedRouteCount = (routesRes.routes || []).length;
      this.setData({ following, savedRouteCount });
    } catch (err) {
      console.warn('[yanquan] loadAll failed:', err);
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
    if (this.data.following.length >= this.data.maxFollowing) {
      wx.showToast({ title: `最多只能关注 ${this.data.maxFollowing} 位岩友`, icon: 'none' });
      return;
    }

    this.setData({ followingAction: true });
    wx.showLoading({ title: '关注中...', mask: true });
    let ok = false;
    let errMsg = '关注失败，请重试';
    try {
      await social.followUser(sr.user.openid);
      this.setData({ 'searchResult.isFollowed': true });
      await this.loadAll();
      ok = true;
    } catch (err) {
      console.error('[yanquan] followUser failed:', err);
      if (err && err.message) errMsg = err.message;
    } finally {
      this.setData({ followingAction: false });
      wx.hideLoading();
    }
    wx.showToast({
      title: ok ? '已关注该岩友' : errMsg,
      icon: ok ? 'success' : 'none'
    });
  },

  openUserDetail(e) {
    const openid = e.currentTarget.dataset.openid;
    if (!openid) return;
    wx.navigateTo({
      url: `/pages/friend-detail/friend-detail?openid=${encodeURIComponent(openid)}`
    });
  },

  openRouteSphere() {
    wx.navigateTo({
      url: '/pages/route-sphere/route-sphere'
    });
  },

  openBoulderGame() {
    wx.navigateTo({
      url: '/pages/boulder-game/boulder-game'
    });
  },

  openMore(e) {
    const type = e.currentTarget.dataset.type || 'following';
    wx.navigateTo({
      url: `/pages/yanquan-more/yanquan-more?type=${encodeURIComponent(type)}`
    });
  }
});
