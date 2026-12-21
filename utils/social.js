/**
 * 好友关系、只读好友档案与私密留言前端调用封装
 * 全部通过已部署的云函数 dbOps 在服务端基于 wxContext.OPENID 校验权限
 */
const cloud = require('./cloud');

async function callSocial(action, payload = {}) {
  if (!cloud.isCloudReady()) {
    throw new Error('微信云开发未初始化');
  }

  const res = await wx.cloud.callFunction({
    name: 'dbOps',
    data: { action, ...payload }
  });
  const result = (res && res.result) || {};
  if (result.code !== 0) {
    throw new Error(result.message || '请求失败');
  }
  return result;
}

function formatMsgTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${m}-${day} ${hh}:${mm}`;
}

module.exports = {
  listFriends: () => callSocial('listFriends'),
  getInviteInfo: (fromOpenid) => callSocial('getInviteInfo', { fromOpenid }),
  acceptInvite: (fromOpenid) => callSocial('acceptInvite', { fromOpenid }),
  removeFriend: (friendOpenid) => callSocial('removeFriend', { friendOpenid }),
  getFriendDetail: (friendOpenid) => callSocial('getFriendDetail', { friendOpenid }),
  sendMessage: (toOpenid, content) => callSocial('sendMessage', { toOpenid, content }),
  listMyMessages: () => callSocial('listMyMessages'),
  deleteMessage: (messageId) => callSocial('deleteMessage', { messageId }),
  checkText: (content, scene = 2) => callSocial('checkText', { content, scene }),
  formatMsgTime
};
