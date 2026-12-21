// 云函数入口文件：负责集合初始化、岩圈专属 ID 生成/搜索、关注关系、只读岩友主页及文本内容安全检测
const cloud = require('wx-server-sdk');
const crypto = require('crypto');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const COLLECTIONS = [
  'pyzs_profiles',
  'pyzs_hang_tests',
  'pyzs_calendar_logs',
  'pyzs_calendar_plans',
  'pyzs_follows'
];

const ID_LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ'; // 去掉易混淆的 I / L / O
const ID_DIGITS = '23456789';                 // 去掉易混淆的 0 / 1
const ID_ALL = ID_LETTERS + ID_DIGITS;

const DEFAULT_PUBLIC_FIELDS = {
  boulderLevel: true,
  leadLevel: true,
  topRopeLevel: true,
  height: true,
  weight: true,
  wingspan: true
};

const ensuredSet = new Set();

async function ensureCollection(db, name) {
  if (ensuredSet.has(name)) return;
  try {
    await db.createCollection(name);
  } catch (e) {
    // 集合已存在时忽略
  }
  ensuredSet.add(name);
}

function getBeijingTodayStr() {
  const now = new Date(Date.now() + 8 * 3600 * 1000);
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function makeFollowKey(followerOpenid, targetOpenid) {
  return `${followerOpenid}__${targetOpenid}`;
}

function randomChar(alphabet) {
  return alphabet[crypto.randomInt(0, alphabet.length)];
}

/**
 * 生成 8 位由大写英文字母 + 数字组成的唯一岩友 ID（至少含 2 个字母和 2 个数字）
 */
function generateClimberId() {
  const chars = [
    randomChar(ID_LETTERS),
    randomChar(ID_LETTERS),
    randomChar(ID_DIGITS),
    randomChar(ID_DIGITS),
    randomChar(ID_ALL),
    randomChar(ID_ALL),
    randomChar(ID_ALL),
    randomChar(ID_ALL)
  ];
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }
  return chars.join('');
}

async function fetchAllWhere(db, collectionName, whereCond, orderField = '', orderDir = 'desc') {
  const pageSize = 100;
  let skip = 0;
  const all = [];

  while (true) {
    let query = db.collection(collectionName).where(whereCond);
    if (orderField) {
      query = query.orderBy(orderField, orderDir);
    }
    const res = await query.skip(skip).limit(pageSize).get();
    const batch = (res && res.data) || [];
    all.push(...batch);
    if (batch.length < pageSize) break;
    skip += pageSize;
  }
  return all;
}

function normalizePublicFields(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    boulderLevel: src.boulderLevel !== false,
    leadLevel: src.leadLevel !== false,
    topRopeLevel: src.topRopeLevel !== false,
    height: src.height !== false,
    weight: src.weight !== false,
    wingspan: src.wingspan !== false
  };
}

/**
 * 构建对外公开的用户资料视图：
 * 1. 严格隐藏未公开的攀岩能力与身体数据；
 * 2. 严格不返回 climberId（任何他人视角均无法获取用户 ID）。
 */
function buildPublicProfile(openid, doc) {
  const publicFields = normalizePublicFields(doc && doc.publicFields);
  const calendarPublic = doc ? doc.calendarPublic !== false : true;

  return {
    openid,
    avatarUrl: (doc && doc.avatarUrl) || '/images/default-avatar.png',
    nickname: (doc && doc.nickname) || '攀岩岩友',
    city: (doc && Array.isArray(doc.city)) ? doc.city : [],
    boulderLevel: publicFields.boulderLevel ? ((doc && doc.boulderLevel) || 'V3') : '',
    leadLevel: publicFields.leadLevel ? ((doc && doc.leadLevel) || '5.10d') : '',
    topRopeLevel: publicFields.topRopeLevel ? ((doc && doc.topRopeLevel) || '5.11a') : '',
    height: publicFields.height ? ((doc && doc.height) || '') : '',
    weight: publicFields.weight ? ((doc && doc.weight) || '') : '',
    wingspan: publicFields.wingspan ? ((doc && doc.wingspan) || '') : '',
    publicFields,
    calendarPublic
  };
}

async function getRawProfileDoc(db, openid) {
  try {
    const res = await db
      .collection('pyzs_profiles')
      .where({ _openid: openid })
      .limit(1)
      .get();
    return (res && res.data && res.data[0]) || null;
  } catch (e) {
    return null;
  }
}

async function getPublicProfileByOpenid(db, openid) {
  const doc = await getRawProfileDoc(db, openid);
  return buildPublicProfile(openid, doc);
}

async function allocateUniqueClimberId(db, excludeId = '') {
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const candidate = generateClimberId();
    if (excludeId && candidate === excludeId) continue;
    try {
      const check = await db
        .collection('pyzs_profiles')
        .where({ climberId: candidate })
        .limit(1)
        .get();
      if (!check || !check.data || check.data.length === 0) {
        return candidate;
      }
    } catch (e) {
      return candidate;
    }
  }
  let fallback = generateClimberId();
  while (excludeId && fallback === excludeId) {
    fallback = generateClimberId();
  }
  return fallback;
}

/**
 * 为当前登录用户确保存在唯一的数字+英文 ID（仅返回给自己）
 */
async function ensureMyId(myOpenid) {
  const db = cloud.database();
  await ensureCollection(db, 'pyzs_profiles');

  const existing = await getRawProfileDoc(db, myOpenid);
  if (existing && existing.climberId) {
    return {
      code: 0,
      myOpenid,
      climberId: existing.climberId
    };
  }

  const climberId = await allocateUniqueClimberId(db);
  const now = Date.now();

  if (existing && existing._id) {
    await db.collection('pyzs_profiles').doc(existing._id).update({
      data: {
        climberId,
        updatedAt: now
      }
    });
  } else {
    await db.collection('pyzs_profiles').add({
      data: {
        _openid: myOpenid,
        climberId,
        avatarUrl: '/images/default-avatar.png',
        nickname: '攀岩之神',
        city: [],
        boulderLevel: 'V3',
        leadLevel: '5.10d',
        topRopeLevel: '5.11a',
        height: '',
        weight: '',
        wingspan: '',
        publicFields: { ...DEFAULT_PUBLIC_FIELDS },
        calendarPublic: true,
        recentGyms: [],
        createdAt: now,
        updatedAt: now
      }
    });
  }

  return {
    code: 0,
    myOpenid,
    climberId
  };
}

/**
 * 重新生成当前用户的专属 ID，并静默清空所有已关注自己的人（对方需重新搜索并关注）
 */
async function regenerateMyId(myOpenid) {
  const db = cloud.database();
  await Promise.all([
    ensureCollection(db, 'pyzs_profiles'),
    ensureCollection(db, 'pyzs_follows')
  ]);

  const existing = await getRawProfileDoc(db, myOpenid);
  const oldClimberId = (existing && existing.climberId) || '';
  const climberId = await allocateUniqueClimberId(db, oldClimberId);
  const now = Date.now();

  if (existing && existing._id) {
    await db.collection('pyzs_profiles').doc(existing._id).update({
      data: {
        climberId,
        updatedAt: now
      }
    });
  } else {
    await db.collection('pyzs_profiles').add({
      data: {
        _openid: myOpenid,
        climberId,
        avatarUrl: '/images/default-avatar.png',
        nickname: '攀岩之神',
        city: [],
        boulderLevel: 'V3',
        leadLevel: '5.10d',
        topRopeLevel: '5.11a',
        height: '',
        weight: '',
        wingspan: '',
        publicFields: { ...DEFAULT_PUBLIC_FIELDS },
        calendarPublic: true,
        recentGyms: [],
        createdAt: now,
        updatedAt: now
      }
    });
  }

  // 清空所有已关注当前用户的关注记录（静默处理，不发送任何通知）
  let removedFollowers = 0;
  for (let i = 0; i < 50; i += 1) {
    const rmRes = await db
      .collection('pyzs_follows')
      .where({ targetOpenid: myOpenid })
      .remove();
    const removed = (rmRes && rmRes.stats && rmRes.stats.removed) || 0;
    removedFollowers += removed;
    if (removed === 0) break;
  }

  return {
    code: 0,
    myOpenid,
    climberId,
    removedFollowers
  };
}

async function findFollow(db, followerOpenid, targetOpenid) {
  await ensureCollection(db, 'pyzs_follows');
  const pairKey = makeFollowKey(followerOpenid, targetOpenid);
  const res = await db.collection('pyzs_follows').where({ pairKey }).limit(1).get();
  return (res && res.data && res.data[0]) || null;
}

async function initCollections() {
  const db = cloud.database();
  const results = {};
  for (const name of COLLECTIONS) {
    try {
      await db.createCollection(name);
      ensuredSet.add(name);
      results[name] = 'created';
    } catch (e) {
      const msg = String((e && (e.errMsg || e.message)) || e || '');
      if (msg.includes('exist') || msg.includes('-501001')) {
        ensuredSet.add(name);
        results[name] = 'exists';
      } else {
        results[name] = `error: ${msg}`;
      }
    }
  }
  return { code: 0, results };
}

async function clearUserData(openid) {
  if (!openid) return { code: 401, message: '无法获取用户身份' };
  const db = cloud.database();
  const deleted = {};
  const userTables = ['pyzs_profiles', 'pyzs_hang_tests', 'pyzs_calendar_logs', 'pyzs_calendar_plans'];
  for (const name of userTables) {
    try {
      const res = await db.collection(name).where({ _openid: openid }).remove();
      deleted[name] = (res && res.stats && res.stats.removed) || 0;
    } catch (e) {
      deleted[name] = 0;
    }
  }
  return { code: 0, deleted };
}

/**
 * 通过数字+英文 ID 精确搜索岩友（返回公开档案，不暴露目标用户 ID）
 */
async function searchUserById(myOpenid, rawId) {
  const normalized = String(rawId || '').trim().toUpperCase();
  if (!normalized || !/^[A-Z0-9]{4,16}$/.test(normalized)) {
    return { code: 400, message: '请输入正确的字母+数字 ID' };
  }

  const db = cloud.database();
  await ensureCollection(db, 'pyzs_profiles');

  const res = await db
    .collection('pyzs_profiles')
    .where({ climberId: normalized })
    .limit(1)
    .get();
  const doc = res && res.data && res.data[0];

  if (!doc || !doc._openid) {
    return { code: 0, found: false };
  }

  const targetOpenid = doc._openid;
  const isSelf = targetOpenid === myOpenid;
  const existingFollow = isSelf ? null : await findFollow(db, myOpenid, targetOpenid);

  return {
    code: 0,
    found: true,
    isSelf,
    isFollowed: Boolean(existingFollow),
    user: buildPublicProfile(targetOpenid, doc)
  };
}

async function followUser(myOpenid, targetOpenid) {
  const targetId = String(targetOpenid || '').trim();
  if (!targetId) {
    return { code: 400, message: '缺少目标用户标识' };
  }
  if (targetId === myOpenid) {
    return { code: 400, message: '不能关注自己' };
  }

  const db = cloud.database();
  await ensureCollection(db, 'pyzs_follows');

  const existing = await findFollow(db, myOpenid, targetId);
  if (!existing) {
    await db.collection('pyzs_follows').add({
      data: {
        pairKey: makeFollowKey(myOpenid, targetId),
        followerOpenid: myOpenid,
        targetOpenid: targetId,
        createdAt: Date.now()
      }
    });
  }

  const user = await getPublicProfileByOpenid(db, targetId);
  return {
    code: 0,
    alreadyFollowed: Boolean(existing),
    user
  };
}

async function unfollowUser(myOpenid, targetOpenid) {
  const targetId = String(targetOpenid || '').trim();
  if (!targetId) return { code: 400, message: '缺少目标用户标识' };

  const db = cloud.database();
  await ensureCollection(db, 'pyzs_follows');
  const pairKey = makeFollowKey(myOpenid, targetId);
  const res = await db.collection('pyzs_follows').where({ pairKey }).get();
  const docs = (res && res.data) || [];

  await Promise.all(
    docs.map((d) => db.collection('pyzs_follows').doc(d._id).remove().catch(() => {}))
  );
  return { code: 0 };
}

async function listFollowing(myOpenid) {
  const db = cloud.database();
  await ensureCollection(db, 'pyzs_follows');

  const followDocs = await fetchAllWhere(db, 'pyzs_follows', { followerOpenid: myOpenid }, 'createdAt', 'desc');

  const seen = new Set();
  const uniqueFollows = [];
  followDocs.forEach((doc) => {
    if (!doc || !doc.targetOpenid || seen.has(doc.targetOpenid)) return;
    seen.add(doc.targetOpenid);
    uniqueFollows.push(doc);
  });

  const following = await Promise.all(
    uniqueFollows.map(async (f) => {
      const profile = await getPublicProfileByOpenid(db, f.targetOpenid);
      return {
        ...profile,
        followedAt: f.createdAt || 0
      };
    })
  );

  return {
    code: 0,
    myOpenid,
    following
  };
}

/**
 * 获取关注当前用户的岩友列表（不暴露对方 ID）
 */
async function listFollowers(myOpenid) {
  const db = cloud.database();
  await ensureCollection(db, 'pyzs_follows');

  const followDocs = await fetchAllWhere(db, 'pyzs_follows', { targetOpenid: myOpenid }, 'createdAt', 'desc');

  const seen = new Set();
  const uniqueFollowers = [];
  followDocs.forEach((doc) => {
    if (!doc || !doc.followerOpenid || doc.followerOpenid === myOpenid || seen.has(doc.followerOpenid)) return;
    seen.add(doc.followerOpenid);
    uniqueFollowers.push(doc);
  });

  const followers = await Promise.all(
    uniqueFollowers.map(async (f) => {
      const doc = await getRawProfileDoc(db, f.followerOpenid);
      return {
        openid: f.followerOpenid,
        avatarUrl: (doc && doc.avatarUrl) || '/images/default-avatar.png',
        nickname: (doc && doc.nickname) || '攀岩岩友',
        followedAt: f.createdAt || 0
      };
    })
  );

  return {
    code: 0,
    myOpenid,
    followers
  };
}

/**
 * 手动静默移除某个关注自己的岩友（不会通知对方）
 */
async function removeFollower(myOpenid, followerOpenid) {
  const followerId = String(followerOpenid || '').trim();
  if (!followerId) return { code: 400, message: '缺少目标用户标识' };

  const db = cloud.database();
  await ensureCollection(db, 'pyzs_follows');

  const rmRes = await db
    .collection('pyzs_follows')
    .where({ followerOpenid: followerId, targetOpenid: myOpenid })
    .remove();

  return {
    code: 0,
    removed: (rmRes && rmRes.stats && rmRes.stats.removed) || 0
  };
}

async function getUserDetail(myOpenid, targetOpenid) {
  const targetId = String(targetOpenid || '').trim();
  if (!targetId) return { code: 400, message: '缺少岩友标识' };

  const db = cloud.database();
  const [followRel, rawDoc, hangDocs] = await Promise.all([
    targetId === myOpenid ? Promise.resolve(null) : findFollow(db, myOpenid, targetId),
    getRawProfileDoc(db, targetId),
    fetchAllWhere(db, 'pyzs_hang_tests', { _openid: targetId }, 'createdAt', 'desc').catch(() => [])
  ]);

  const profile = buildPublicProfile(targetId, rawDoc);
  const calendarPublic = profile.calendarPublic !== false;

  const logsMap = {};
  const plansMap = {};
  const gymSet = new Set();
  let totalRoutes = 0;

  // 仅当对方将攀岩日历设为公开时，才读取并返回非秘密的打卡与计划
  if (calendarPublic) {
    const [logDocs, planDocs] = await Promise.all([
      fetchAllWhere(db, 'pyzs_calendar_logs', { _openid: targetId }, 'createdAt', 'desc').catch(() => []),
      fetchAllWhere(db, 'pyzs_calendar_plans', { _openid: targetId }, 'createdAt', 'desc').catch(() => [])
    ]);

    logDocs.forEach((d) => {
      if (d.isSecret) return;
      const dateKey = d.date;
      if (!dateKey) return;
      if (!logsMap[dateKey]) logsMap[dateKey] = [];
      if (d.gym) gymSet.add(d.gym);
      const routes = Array.isArray(d.routes) ? d.routes : [];
      totalRoutes += routes.length;
      logsMap[dateKey].push({
        id: d._id,
        date: dateKey,
        gym: d.gym || '未命名岩馆',
        routes,
        images: Array.isArray(d.images) ? d.images : [],
        notes: d.notes || ''
      });
    });

    const todayStr = getBeijingTodayStr();
    planDocs.forEach((d) => {
      if (d.isSecret) return;
      const dateKey = d.date;
      if (!dateKey || dateKey < todayStr) return;
      if (!plansMap[dateKey]) plansMap[dateKey] = [];
      plansMap[dateKey].push({
        id: d._id,
        date: dateKey,
        gym: d.gym || '待定岩馆',
        timeSlot: d.timeSlot || '时间待定',
        goal: d.goal || ''
      });
    });
  }

  // 最长悬挂：仅统计任意抓握方式 20mm 自重悬挂的最长测验记录（排除 120mm / 200mm / 1.20mm / 20mmm 等）
  const bestHang = hangDocs
    .filter((t) => {
      if (!t) return false;
      const load = String(t.load || '自重').trim();
      if (load !== '自重') return false;
      const normalized = String(t.grip || '').replace(/[\uFF01-\uFF5E]/g, (ch) =>
        String.fromCharCode(ch.charCodeAt(0) - 0xFEE0)
      );
      return /(?:^|[^\d.])20\s*(?:mm(?=$|[^a-zA-Z\d])|毫米)/i.test(normalized);
    })
    .reduce((m, t) => Math.max(m, Number(t.durationSec) || 0), 0);

  return {
    code: 0,
    myOpenid,
    isSelf: targetId === myOpenid,
    isFollowed: Boolean(followRel),
    calendarPublic,
    profile,
    career: {
      climbDays: calendarPublic ? Object.keys(logsMap).length : null,
      gymCount: calendarPublic ? gymSet.size : null,
      totalRoutes: calendarPublic ? totalRoutes : null,
      bestHangStr: bestHang > 0 ? `${bestHang.toFixed(1)}s` : '--'
    },
    logsMap,
    plansMap
  };
}

async function checkTextSecurity(openid, content, scene = 2) {
  const text = String(content || '').trim();
  if (!text) return { pass: true };

  try {
    const res = await cloud.openapi.security.msgSecCheck({
      openid,
      scene: Number(scene) || 2,
      version: 2,
      content: text
    });
    const suggest = res && res.result && res.result.suggest;
    if (suggest && suggest !== 'pass') {
      return {
        pass: false,
        suggest,
        message: '内容包含违规或敏感信息，请修改后重试'
      };
    }
    return { pass: true, suggest: suggest || 'pass' };
  } catch (err) {
    const errCode = err && err.errCode;
    const errMsg = String((err && err.errMsg) || '');
    if (errCode === 87014 || errMsg.includes('87014') || errMsg.includes('risky')) {
      return {
        pass: false,
        suggest: 'risky',
        message: '内容包含违规或敏感信息，请修改后重试'
      };
    }
    console.warn('[dbOps] msgSecCheck error:', errCode, errMsg);
    return { pass: true, skipped: true };
  }
}

// 云函数入口函数
exports.main = async (event = {}) => {
  const wxContext = cloud.getWXContext();
  const myOpenid = wxContext.OPENID;
  const action = (event && event.action) || 'initCollections';

  if (action === 'initCollections') return initCollections();
  if (action === 'clearUserData') return clearUserData(myOpenid);

  if (!myOpenid) {
    return { code: 401, message: '无法获取当前用户身份' };
  }

  switch (action) {
    case 'ensureMyId':
      return ensureMyId(myOpenid);
    case 'regenerateMyId':
      return regenerateMyId(myOpenid);
    case 'searchUserById':
      return searchUserById(myOpenid, event.climberId);
    case 'followUser':
      return followUser(myOpenid, event.targetOpenid);
    case 'unfollowUser':
      return unfollowUser(myOpenid, event.targetOpenid);
    case 'listFollowing':
      return listFollowing(myOpenid);
    case 'listFollowers':
      return listFollowers(myOpenid);
    case 'removeFollower':
      return removeFollower(myOpenid, event.followerOpenid);
    case 'getUserDetail':
      return getUserDetail(myOpenid, event.targetOpenid);
    case 'checkText': {
      const sec = await checkTextSecurity(myOpenid, event.content, event.scene || 2);
      if (!sec.pass) {
        return { code: 422, message: sec.message };
      }
      return { code: 0, pass: true };
    }
    default:
      return { code: 400, message: `未知操作: ${action}` };
  }
};
