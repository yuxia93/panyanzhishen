const social = require('../../utils/social');
const cloud = require('../../utils/cloud');

Page({
  data: {
    type: 'following', // 'following' | 'routes'
    loading: true,
    following: [],
    routes: [],
    maxFollowing: social.MAX_FOLLOWING,
    maxSavedRoutes: social.MAX_SAVED_ROUTES
  },

  onLoad(options) {
    const type = options && options.type === 'routes' ? 'routes' : 'following';
    this.setData({ type });
    wx.setNavigationBarTitle({
      title: type === 'routes' ? '我的线路' : '我的关注'
    });
  },

  onShow() {
    this.loadData();
  },

  async onPullDownRefresh() {
    await this.loadData();
    wx.stopPullDownRefresh();
  },

  formatCity(city) {
    return Array.isArray(city) && city.length > 0 ? city.slice(0, 2).join(' · ') : '';
  },

  async loadData() {
    this.setData({ loading: true });
    try {
      if (this.data.type === 'routes') {
        const res = await social.listMyRoutes();
        this.setData({ routes: res.routes || [] });
      } else {
        const res = await social.listFollowing();
        const following = (res.following || []).map((u) => ({
          ...u,
          cityText: this.formatCity(u.city)
        }));
        this.setData({ following });
      }
    } catch (err) {
      console.warn('[yanquan-more] loadData failed:', err);
    } finally {
      this.setData({ loading: false });
    }
  },

  openUserDetail(e) {
    const openid = e.currentTarget.dataset.openid;
    if (!openid) return;
    wx.navigateTo({
      url: `/pages/friend-detail/friend-detail?openid=${encodeURIComponent(openid)}`
    });
  },

  unfollowItem(e) {
    const openid = e.currentTarget.dataset.openid;
    const nickname = e.currentTarget.dataset.nickname || '该岩友';
    if (!openid) return;
    wx.showModal({
      title: '取消关注',
      content: `确认取消关注 ${nickname} 吗？`,
      confirmColor: '#DC2626',
      success: async (res) => {
        if (!res.confirm) return;
        wx.showLoading({ title: '处理中...', mask: true });
        let ok = false;
        try {
          await social.unfollowUser(openid);
          this.setData({
            following: this.data.following.filter((u) => u.openid !== openid)
          });
          ok = true;
        } catch (err) {
          console.error('[yanquan-more] unfollow failed:', err);
        } finally {
          wx.hideLoading();
        }
        wx.showToast({
          title: ok ? '已取消关注' : '操作失败，请重试',
          icon: ok ? 'success' : 'none'
        });
      }
    });
  },

  openRouteDetail(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    wx.navigateTo({
      url: `/pages/route-share/route-share?routeId=${encodeURIComponent(id)}&fromMine=1`
    });
  },

  async previewRouteImage(e) {
    const rawUrls = e.currentTarget.dataset.urls || [];
    const currentRaw = e.currentTarget.dataset.current;
    const idx = Math.max(0, rawUrls.indexOf(currentRaw));
    const resolved = await cloud.resolveImageUrls(rawUrls);
    wx.previewImage({
      current: resolved[idx] || currentRaw,
      urls: resolved
    });
  },

  deleteRouteItem(e) {
    const id = e.currentTarget.dataset.id;
    if (!id) return;
    wx.showModal({
      title: '删除线路',
      content: '确认从「我的线路」中删除这条线路吗？',
      confirmColor: '#DC2626',
      success: async (res) => {
        if (!res.confirm) return;
        wx.showLoading({ title: '删除中...', mask: true });
        let ok = false;
        try {
          await social.deleteSavedRoute(id);
          this.setData({
            routes: this.data.routes.filter((r) => r.id !== id)
          });
          ok = true;
        } catch (err) {
          console.error('[yanquan-more] deleteSavedRoute failed:', err);
        } finally {
          wx.hideLoading();
        }
        wx.showToast({
          title: ok ? '已删除' : '删除失败，请重试',
          icon: ok ? 'success' : 'none'
        });
      }
    });
  },

  noop() {},

  onShareAppMessage(res) {
    if (res && res.from === 'button' && res.target && res.target.dataset.route) {
      const rt = res.target.dataset.route;
      return {
        title: `【线路分享】${rt.gym} · ${rt.colorName}${rt.grade}`,
        path: `/pages/route-share/route-share?routeId=${encodeURIComponent(rt.id)}`,
        imageUrl: '/images/share-route.jpg'
      };
    }
    return {
      title: '攀岩之神 · 宝藏线路分享',
      path: '/pages/friends/friends',
      imageUrl: '/images/share-route.jpg'
    };
  }
});
