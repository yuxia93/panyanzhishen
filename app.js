const cloud = require('./utils/cloud');
const storage = require('./utils/storage');

App({
  onLaunch() {
    this.initUpdateManager();
    cloud.initCloud();
    storage.syncAllFromCloud().catch((err) => {
      console.warn('[app] initial cloud sync failed:', err);
    });
  },

  onShow() {
    if (this._updateReady && this._updateManager && !this._updateModalOpen) {
      this.promptForceUpdate();
    }
  },

  initUpdateManager() {
    if (typeof wx.getUpdateManager !== 'function') return;

    const updateManager = wx.getUpdateManager();
    this._updateManager = updateManager;
    this._updateReady = false;
    this._updateModalOpen = false;

    updateManager.onCheckForUpdate((res) => {
      if (res && res.hasUpdate) {
        console.log('[app] new version detected, downloading...');
      }
    });

    updateManager.onUpdateReady(() => {
      this._updateReady = true;
      this.promptForceUpdate();
    });

    updateManager.onUpdateFailed(() => {
      wx.showModal({
        title: '版本更新失败',
        content: '新版本下载失败，请检查网络或删除当前小程序后重新搜索打开',
        showCancel: false,
        confirmText: '我知道了'
      });
    });
  },

  promptForceUpdate() {
    if (!this._updateManager || this._updateModalOpen) return;
    this._updateModalOpen = true;

    wx.showModal({
      title: '发现新版本',
      content: '新版本已准备好，请立即更新以使用最新功能',
      showCancel: false,
      confirmText: '立即更新',
      success: (res) => {
        if (res.confirm) {
          this._updateManager.applyUpdate();
        } else if (this._updateReady) {
          // 防止安卓物理返回键误关弹窗，重新提示强制更新
          setTimeout(() => this.promptForceUpdate(), 150);
        }
      },
      fail: () => {
        if (this._updateReady) {
          setTimeout(() => this.promptForceUpdate(), 300);
        }
      },
      complete: () => {
        this._updateModalOpen = false;
      }
    });
  },

  globalData: {
    appName: '攀岩之神'
  }
});
