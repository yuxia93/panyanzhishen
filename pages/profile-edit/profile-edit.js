const storage = require('../../utils/storage');
const cloud = require('../../utils/cloud');
const social = require('../../utils/social');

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
      wingspan: '',
      publicFields: { ...storage.DEFAULT_PUBLIC_FIELDS }
    },
    apeInfo: { display: '--', label: '未计算' }
  },

  async onLoad() {
    if (!storage.getSyncStatus().synced) {
      await storage.syncAllFromCloud();
    }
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

  async onChooseAvatar(e) {
    const tempUrl = e.detail && e.detail.avatarUrl;
    if (!tempUrl) return;
    wx.showLoading({ title: '上传至云存储...', mask: true });
    let errText = '';
    try {
      const uploadedUrl = await cloud.uploadImage(tempUrl, 'avatars');
      this.setData({ 'form.avatarUrl': uploadedUrl });
    } catch (err) {
      console.error('[profile-edit] upload avatar failed:', err);
      errText = cloud.formatCloudError(err, '头像上传云存储失败');
    } finally {
      wx.hideLoading();
    }
    if (errText) {
      wx.showToast({ title: errText, icon: 'none', duration: 3000 });
    }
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

  togglePublicField(e) {
    const field = e.currentTarget.dataset.field;
    if (!field) return;
    const cur = (this.data.form && this.data.form.publicFields) || { ...storage.DEFAULT_PUBLIC_FIELDS };
    const nextVal = !(cur[field] !== false);
    this.setData({
      [`form.publicFields.${field}`]: nextVal
    });
  },

  async saveProfile() {
    const form = { ...this.data.form };
    if (!form.nickname || !form.nickname.trim()) {
      form.nickname = '攀岩之神';
    }
    wx.showLoading({ title: '保存到云端...', mask: true });
    let saved = false;
    let errText = '';
    try {
      await social.checkText(form.nickname, 1);
      await storage.saveProfile(form);
      saved = true;
    } catch (err) {
      console.error('[profile-edit] saveProfile failed:', err);
      errText = (err && err.message && err.message.includes('违规'))
        ? err.message
        : cloud.formatCloudError(err, '云端保存失败，请检查网络');
    } finally {
      wx.hideLoading();
    }
    if (saved) {
      wx.showToast({ title: '资料已存云端', icon: 'success' });
      setTimeout(() => {
        wx.navigateBack();
      }, 450);
    } else {
      wx.showToast({ title: errText, icon: 'none' });
    }
  }
});
