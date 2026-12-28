/**
 * 岩圈关注关系、专属 ID 查询与文本安全审核前端封装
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

const MAX_FOLLOWING = 10;
const MAX_SAVED_ROUTES = 100;

module.exports = {
  MAX_FOLLOWING,
  MAX_SAVED_ROUTES,
  ensureMyId: () => callSocial('ensureMyId'),
  regenerateMyId: () => callSocial('regenerateMyId'),
  searchUserById: (climberId) => callSocial('searchUserById', { climberId }),
  followUser: (targetOpenid) => callSocial('followUser', { targetOpenid }),
  unfollowUser: (targetOpenid) => callSocial('unfollowUser', { targetOpenid }),
  listFollowing: () => callSocial('listFollowing'),
  listFollowers: () => callSocial('listFollowers'),
  removeFollower: (followerOpenid) => callSocial('removeFollower', { followerOpenid }),
  getUserDetail: (targetOpenid) => callSocial('getUserDetail', { targetOpenid }),
  saveRouteCard: (route) => callSocial('saveRouteCard', { route }),
  listMyRoutes: () => callSocial('listMyRoutes'),
  updateSavedRouteStatus: (routeId, completed) => callSocial('updateSavedRouteStatus', { routeId, completed }),
  updateSavedRouteNotes: (routeId, notes) => callSocial('updateSavedRouteNotes', { routeId, notes }),
  deleteSavedRoute: (routeId) => callSocial('deleteSavedRoute', { routeId }),
  getSharedRoute: (routeId) => callSocial('getSharedRoute', { routeId }),
  getStickerBoard: () => callSocial('getStickerBoard'),
  placeSticker: (stickerKey, page) => callSocial('placeSticker', { stickerKey, page }),
  getGymAdminStatus: () => callSocial('getGymAdminStatus'),
  applyGymAdmin: (gym, reason) => callSocial('applyGymAdmin', { gym, reason }),
  listGymAdminApplications: () => callSocial('listGymAdminApplications'),
  reviewGymAdminApplication: (appId, decision) => callSocial('reviewGymAdminApplication', { appId, decision }),
  listGymRoutes: (gym) => callSocial('listGymRoutes', { gym }),
  addGymRoute: (route) => callSocial('addGymRoute', { route }),
  updateGymRoute: (gymRouteId, route) => callSocial('updateGymRoute', { gymRouteId, route }),
  removeGymRoute: (gymRouteId) => callSocial('removeGymRoute', { gymRouteId }),
  joinGymRouteToSphere: (gymRouteId) => callSocial('joinGymRouteToSphere', { gymRouteId }),
  getVisionConfig: () => callSocial('getVisionConfig'),
  recognizeRouteImage: (fileID, gym, routeType = 'boulder', imageUrl = '') =>
    callSocial('recognizeRouteImage', { fileID, gym, routeType, imageUrl }),
  checkText: (content, scene = 2) => callSocial('checkText', { content, scene })
};
