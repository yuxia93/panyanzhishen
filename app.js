const cloud = require('./utils/cloud');
const storage = require('./utils/storage');

App({
  onLaunch() {
    cloud.initCloud();
    storage.syncAllFromCloud().catch((err) => {
      console.warn('[app] initial cloud sync failed:', err);
    });
  },
  globalData: {
    appName: '攀岩之神'
  }
});
