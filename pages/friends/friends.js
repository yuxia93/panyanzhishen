const storage = require('../../utils/storage');
const social = require('../../utils/social');

Page({
  data: {
    activeTab: 'friends', // friends | messages
    myOpenid: '',
    loading: false,
    friends: [],
    myMessages: [],
    incomingInvite: null,
    accepting: false
  },

  pendingInviteFrom: '',

  onLoad(options) {
    if (options && options.inviteFrom) {
      this.pendingInviteFrom = decodeURIComponent(options.inviteFrom);
    }
  },

  onShow() {
    this.loadData();
    if (this.pendingInviteFrom) {
      const inviterId = this.pendingInviteFrom;
      this.pendingInviteFrom = '';
      this.checkIncomingInvite(inviterId);
    }
  },

  onPullDownRefresh() {
    this.loadData().finally(() => {
      wx.stopPullDownRefresh();
    });
  },

  switchTab(e) {
    const tab = e.currentTarget.dataset.tab;
    if (tab === this.data.activeTab) return;
    this.setData({ activeTab: tab });
    if (tab === 'messages') {
      this.loadMyMessages();
    }
  },

  async loadData() {
    this.setData({ loading: true });
    try {
      const res = await social.listFriends();
      const friends = (res.friends || []).map((f) => ({
        ...f,
        cityText: f.city && f.city.length > 0 ? f.city.slice(0, 2).join(' · ') : '',
        latestMsgText: f.latestMessage
          ? `${f.latestMessage.fromMe ? '我：' : ''}${f.latestMessage.content}`
          : '',
        latestMsgTime: f.latestMessage ? social.formatMsgTime(f.latestMessage.createdAt) : ''
      }));
      this.setData({
        myOpenid: res.myOpenid || '',
        friends
      });

      if (this.data.activeTab === 'messages') {
        await this.loadMyMessages();
      }
    } catch (err) {
      console.warn('[friends] listFriends failed:', err);
    } finally {
      this.setData({ loading: false });
    }
  },

  async loadMyMessages() {
    try {
      const res = await social.listMyMessages();
      const list = (res.messages || []).map((m) => ({
        ...m,
        timeText: social.formatMsgTime(m.createdAt)
      }));
      this.setData({
        myOpenid: res.myOpenid || this.data.myOpenid,
        myMessages: list
      });
    } catch (err) {
      console.warn('[friends] listMyMessages failed:', err);
    }
  },

  async checkIncomingInvite(fromOpenid) {
    try {
      const res = await social.getInviteInfo(fromOpenid);
      if (res.status === 'self') {
        wx.showToast({ title: '这是你自己的邀请链接', icon: 'none' });
        return;
      }
      if (res.status === 'already_friends') {
        wx.showToast({ title: `与 ${res.inviter.nickname} 已是好友`, icon: 'none' });
        return;
      }
      if (res.status === 'pending' && res.inviter) {
        this.setData({
          incomingInvite: {
            ...res.inviter,
            cityText: res.inviter.city && res.inviter.city.length > 0
              ? res.inviter.city.slice(0, 2).join(' · ')
              : '未设置城市'
          }
        });
      }
    } catch (err) {
      console.warn('[friends] checkIncomingInvite failed:', err);
    }
  },

  dismissInvite() {
    this.setData({ incomingInvite: null });
  },

  async acceptIncomingInvite() {
    const inv = this.data.incomingInvite;
    if (!inv || this.data.accepting) return;

    this.setData({ accepting: true });
    wx.showLoading({ title: '正在添加好友...', mask: true });
    let ok = false;
    try {
      await social.acceptInvite(inv.openid);
      this.setData({ incomingInvite: null });
      await this.loadData();
      ok = true;
    } catch (err) {
      console.error('[friends] acceptInvite failed:', err);
    } finally {
      this.setData({ accepting: false });
      wx.hideLoading();
    }
    wx.showToast({
      title: ok ? '已互加为岩友！' : '添加失败，请重试',
      icon: ok ? 'success' : 'none'
    });
  },

  noop() {},

  openFriendDetail(e) {
    const openid = e.currentTarget.dataset.openid;
    if (!openid) return;
    wx.navigateTo({
      url: `/pages/friend-detail/friend-detail?openid=${encodeURIComponent(openid)}`
    });
  },

  // 唯一添加好友方式：发送微信邀请链接
  onShareAppMessage() {
    const profile = storage.getProfile();
    const nickname = profile.nickname || '攀岩岩友';
    const myOpenid = this.data.myOpenid;

    if (myOpenid) {
      return {
        title: `${nickname} 邀请你成为攀岩好友，一起看彼此攀爬日历！`,
        path: `/pages/friends/friends?inviteFrom=${encodeURIComponent(myOpenid)}`,
        imageUrl: '/images/share-invite.jpg'
      };
    }

    return {
      title: '攀岩之神 · 来和我一起记录攀岩成长',
      path: '/pages/friends/friends',
      imageUrl: '/images/share-invite.jpg'
    };
  }
});
