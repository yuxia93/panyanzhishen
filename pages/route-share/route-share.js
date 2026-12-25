const social = require('../../utils/social');
const cloud = require('../../utils/cloud');

Page({
  data: {
    loading: true,
    errorMsg: '',
    route: null,
    saving: false,
    saved: false
  },

  async onLoad(options = {}) {
    if (options.routeId) {
      await this.loadByRouteId(decodeURIComponent(options.routeId));
      return;
    }

    if (options.shareRoute) {
      try {
        const parsed = JSON.parse(decodeURIComponent(options.shareRoute));
        if (parsed && (parsed.gym || parsed.grade || parsed.colorName)) {
          const routeType = parsed.routeType === 'lead' ? 'lead' : 'boulder';
          const creatorNickname = parsed.creatorNickname || parsed.authorNickname || '攀岩岩友';
          const creatorAvatar = parsed.creatorAvatar || parsed.authorAvatar || '/images/default-avatar.png';
          this.setData({
            loading: false,
            route: {
              id: '',
              routeUid: parsed.routeUid || '',
              routeType,
              routeTypeLabel: routeType === 'lead' ? '难度' : '抱石',
              gym: parsed.gym || '未命名岩馆',
              grade: parsed.grade || '',
              colorName: parsed.colorName || '',
              colorHex: parsed.colorHex || '#14B8A6',
              colorBorder: parsed.colorBorder || '#0D9488',
              images: Array.isArray(parsed.images) ? parsed.images : [],
              routeDesc: typeof parsed.routeDesc === 'string' ? parsed.routeDesc : (parsed.notes || ''),
              date: parsed.date || '',
              creatorNickname,
              creatorAvatar
            }
          });
          return;
        }
      } catch (e) {
        // fallback error below
      }
    }

    this.setData({
      loading: false,
      errorMsg: '未找到有效的线路分享信息'
    });
  },

  async loadByRouteId(routeId) {
    this.setData({ loading: true, errorMsg: '' });
    try {
      const res = await social.getSharedRoute(routeId);
      const rt = res.route || null;
      if (rt) {
        const routeType = rt.routeType === 'lead' ? 'lead' : 'boulder';
        rt.routeType = routeType;
        rt.routeTypeLabel = rt.routeTypeLabel || (routeType === 'lead' ? '难度' : '抱石');
        rt.routeDesc = typeof rt.routeDesc === 'string' ? rt.routeDesc : (rt.notes || '');
        rt.creatorNickname = rt.creatorNickname || rt.authorNickname || '攀岩岩友';
        rt.creatorAvatar = rt.creatorAvatar || rt.authorAvatar || '/images/default-avatar.png';
      }
      this.setData({
        loading: false,
        route: rt
      });
    } catch (err) {
      this.setData({
        loading: false,
        errorMsg: (err && err.message) || '该分享线路已不存在'
      });
    }
  },

  async previewImage(e) {
    const rt = this.data.route;
    const rawUrls = (rt && rt.images) || [];
    const currentRaw = e.currentTarget.dataset.url;
    if (!rawUrls.length) return;
    const idx = Math.max(0, rawUrls.indexOf(currentRaw));
    const resolved = await cloud.resolveImageUrls(rawUrls);
    wx.previewImage({
      current: resolved[idx] || currentRaw,
      urls: resolved
    });
  },

  async joinMySphere() {
    const rt = this.data.route;
    if (!rt || this.data.saving || this.data.saved) return;

    this.setData({ saving: true });
    wx.showLoading({ title: '加入中...', mask: true });
    let ok = false;
    let errText = '加入失败，请重试';
    try {
      await social.saveRouteCard({
        routeUid: rt.routeUid || '',
        routeType: rt.routeType || 'boulder',
        gym: rt.gym,
        grade: rt.grade,
        colorName: rt.colorName,
        colorHex: rt.colorHex,
        colorBorder: rt.colorBorder,
        images: rt.images || [],
        routeDesc: rt.routeDesc || '',
        notes: '',
        date: rt.date || '',
        completed: false,
        fromSharedRouteId: rt.id || '',
        preserveCreator: true,
        creatorNickname: rt.creatorNickname,
        creatorAvatar: rt.creatorAvatar
      });
      this.setData({ saved: true });
      ok = true;
    } catch (err) {
      console.error('[route-share] joinMySphere failed:', err);
      if (err && err.message) errText = err.message;
    } finally {
      this.setData({ saving: false });
      wx.hideLoading();
    }
    wx.showToast({
      title: ok ? '已加入星球' : errText,
      icon: ok ? 'success' : 'none',
      duration: ok ? 1600 : 2600
    });
  },

  goMySphere() {
    wx.navigateTo({ url: '/pages/route-sphere/route-sphere' });
  },

  goHome() {
    wx.switchTab({ url: '/pages/friends/friends' });
  },

  onShareAppMessage() {
    const rt = this.data.route;
    if (rt) {
      const typeLabel = rt.routeType === 'lead' ? '难度' : '抱石';
      const shareTitle = `【线路星球】${typeLabel} ${rt.grade} · ${rt.gym}`;
      if (rt.id) {
        return {
          title: shareTitle,
          path: `/pages/route-share/route-share?routeId=${encodeURIComponent(rt.id)}`,
          imageUrl: '/images/share-route.jpg'
        };
      }
      const payload = encodeURIComponent(JSON.stringify({
        routeUid: rt.routeUid || '',
        routeType: rt.routeType || 'boulder',
        gym: rt.gym,
        grade: rt.grade,
        colorName: rt.colorName,
        colorHex: rt.colorHex,
        colorBorder: rt.colorBorder,
        images: (rt.images || []).slice(0, 6),
        routeDesc: (rt.routeDesc || '').slice(0, 200),
        date: rt.date || '',
        creatorNickname: rt.creatorNickname || '攀岩岩友',
        creatorAvatar: rt.creatorAvatar || '/images/default-avatar.png'
      }));
      return {
        title: shareTitle,
        path: `/pages/route-share/route-share?shareRoute=${payload}`,
        imageUrl: '/images/share-route.jpg'
      };
    }
    return {
      title: '攀岩之神 · 线路星球分享',
      path: '/pages/friends/friends',
      imageUrl: '/images/share-route.jpg'
    };
  }
});
