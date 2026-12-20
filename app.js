const storage = require('./utils/storage');

App({
  onLaunch() {
    storage.initDefaults();
  },
  globalData: {
    appName: '攀岩之神'
  }
});
