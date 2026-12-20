const storage = require('../../utils/storage');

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
    }
  },

  onShow() {
    this.loadProfile();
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

  exportBackup() {
    const json = JSON.stringify(storage.exportAllData(), null, 2);
    wx.setClipboardData({
      data: json,
      success: () => {
        wx.showToast({ title: '已复制到剪贴板', icon: 'success' });
      }
    });
  },

  resetAllData() {
    wx.showModal({
      title: '清空全部数据',
      content: '将清空个人档案、日历打卡、计划与指力测验记录，且无法恢复，确认继续？',
      confirmColor: '#DC2626',
      success: (res) => {
        if (res.confirm) {
          storage.clearAllData();
          this.loadProfile();
          wx.showToast({ title: '已重置', icon: 'success' });
        }
      }
    });
  }
});
