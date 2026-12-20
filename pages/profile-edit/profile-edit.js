const storage = require('../../utils/storage');

Page({
  data: {
    boulderGrades: storage.BOULDER_GRADES,
    routeGrades: storage.ROUTE_GRADES,
    boulderIdx: 3,
    leadIdx: 5,
    topRopeIdx: 6,
    form: {
      avatarUrl: '/images/default-avatar.png',
      nickname: '',
      city: [],
      boulderLevel: 'V3',
      leadLevel: '5.10d',
      topRopeLevel: '5.11a',
      height: '',
      weight: '',
      wingspan: ''
    },
    apeInfo: { display: '--', label: '未计算' }
  },

  onLoad() {
    const p = storage.getProfile();
    const bIdx = Math.max(0, storage.BOULDER_GRADES.indexOf(p.boulderLevel));
    const lIdx = Math.max(0, storage.ROUTE_GRADES.indexOf(p.leadLevel));
    const tIdx = Math.max(0, storage.ROUTE_GRADES.indexOf(p.topRopeLevel));

    this.setData({
      form: p,
      boulderIdx: bIdx,
      leadIdx: lIdx,
      topRopeIdx: tIdx,
      apeInfo: storage.calcApeIndex(p.height, p.wingspan)
    });
  },

  onChooseAvatar(e) {
    const tempUrl = e.detail && e.detail.avatarUrl;
    if (!tempUrl) return;
    const fs = wx.getFileSystemManager();
    fs.saveFile({
      tempFilePath: tempUrl,
      success: (res) => {
        this.setData({ 'form.avatarUrl': res.savedFilePath });
      },
      fail: () => {
        this.setData({ 'form.avatarUrl': tempUrl });
      }
    });
  },

  onNicknameInput(e) {
    this.setData({ 'form.nickname': e.detail.value });
  },

  onCityChange(e) {
    this.setData({ 'form.city': e.detail.value || [] });
  },

  onBoulderChange(e) {
    const idx = Number(e.detail.value);
    this.setData({
      boulderIdx: idx,
      'form.boulderLevel': this.data.boulderGrades[idx]
    });
  },

  onLeadChange(e) {
    const idx = Number(e.detail.value);
    this.setData({
      leadIdx: idx,
      'form.leadLevel': this.data.routeGrades[idx]
    });
  },

  onTopRopeChange(e) {
    const idx = Number(e.detail.value);
    this.setData({
      topRopeIdx: idx,
      'form.topRopeLevel': this.data.routeGrades[idx]
    });
  },

  onBodyInput(e) {
    const field = e.currentTarget.dataset.field;
    const val = e.detail.value;
    const nextForm = { ...this.data.form, [field]: val };
    const apeInfo = storage.calcApeIndex(nextForm.height, nextForm.wingspan);
    this.setData({
      form: nextForm,
      apeInfo
    });
  },

  saveProfile() {
    const form = { ...this.data.form };
    if (!form.nickname || !form.nickname.trim()) {
      form.nickname = '攀岩之神';
    }
    storage.saveProfile(form);
    wx.showToast({ title: '资料已保存', icon: 'success' });
    setTimeout(() => {
      wx.navigateBack();
    }, 500);
  }
});
