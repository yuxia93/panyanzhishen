// 云函数入口文件：数据库集合初始化 + 好友关系与私密留言服务端逻辑
const cloud = require('wx-server-sdk');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const COLLECTIONS = [
  'pyzs_profiles',
  'pyzs_hang_tests',
  'pyzs_calendar_logs',
  'pyzs_calendar_plans',
  'pyzs_friends',
  'pyzs_messages'
];

const ensuredSet = new Set();

function makePairKey(a, b) {
  return [String(a), String(b)].sort().join('__');
}

function getBeijingTodayStr() {
  const bj = new Date(Date.now() + 8 * 60 * 60 * 1000);
  const y = bj.getUTCFullYear();
  const m = String(bj.getUTCMonth() + 1).padStart(2, '0');
  const d = String(bj.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

async function ensureCollection(db, name) {
  if (ensuredSet.has(name)) return;
  try {
    await db.createCollection(name);
  } catch (e) {
    // 集合已存在时忽略
  }
  ensuredSet.add(name);
}

async function fetchAllWhere(db, collectionName, whereObj, orderField = 'createdAt', orderDir = 'desc') {
  const pageSize = 100;
  const all = [];
  let skip = 0;

  while (true) {
    let query = db.collection(collectionName).where(whereObj);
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

async function getProfileByOpenid(db, openid) {
  let doc = null;
  try {
    const res = await db
      .collection('pyzs_profiles')
      .where({ _openid: openid })
      .limit(1)
      .get();
    doc = res && res.data && res.data[0];
  } catch (e) {}

  const rawPub = (doc && doc.publicFields && typeof doc.publicFields === 'object') ? doc.publicFields : {};
  const publicFields = {
    boulderLevel: rawPub.boulderLevel !== false,
    leadLevel: rawPub.leadLevel !== false,
    topRopeLevel: rawPub.topRopeLevel !== false,
    height: rawPub.height !== false,
    weight: rawPub.weight !== false,
    wingspan: rawPub.wingspan !== false
  };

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
    publicFields
  };
}

async function findFriendship(db, openidA, openidB) {
  await ensureCollection(db, 'pyzs_friends');
  const pairKey = makePairKey(openidA, openidB);
  const res = await db.collection('pyzs_friends').where({ pairKey }).limit(1).get();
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

async function listFriends(myOpenid) {
  const db = cloud.database();
  await ensureCollection(db, 'pyzs_friends');
  await ensureCollection(db, 'pyzs_messages');

  // 使用简单标量等值查询并合并，完美兼容 MongoDB 与 PostgreSQL(pgdoc)
  const [listA, listB] = await Promise.all([
    fetchAllWhere(db, 'pyzs_friends', { userA: myOpenid }),
    fetchAllWhere(db, 'pyzs_friends', { userB: myOpenid })
  ]);

  const seen = new Set();
  const friendships = [];
  [...listA, ...listB].forEach((doc) => {
    if (!doc || !doc.pairKey || seen.has(doc.pairKey)) return;
    seen.add(doc.pairKey);
    friendships.push(doc);
  });

  friendships.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

  const friends = await Promise.all(
    friendships.map(async (f) => {
      const friendOpenid = f.userA === myOpenid ? f.userB : f.userA;
      const [profile, latestMsgRes] = await Promise.all([
        getProfileByOpenid(db, friendOpenid),
        db
          .collection('pyzs_messages')
          .where({ pairKey: f.pairKey })
          .orderBy('createdAt', 'desc')
          .limit(1)
          .get()
          .catch(() => ({ data: [] }))
      ]);

      const latest = latestMsgRes && latestMsgRes.data && latestMsgRes.data[0];
      // 双重隐私校验：只返回我与该好友之间的最新一条留言
      const safeLatest = latest && (latest.fromOpenid === myOpenid || latest.toOpenid === myOpenid)
        ? {
            content: latest.content,
            fromMe: latest.fromOpenid === myOpenid,
            createdAt: latest.createdAt || 0
          }
        : null;

      return {
        ...profile,
        friendSince: f.createdAt || 0,
        latestMessage: safeLatest
      };
    })
  );

  return {
    code: 0,
    myOpenid,
    friends
  };
}

async function getInviteInfo(myOpenid, fromOpenid) {
  const inviterId = String(fromOpenid || '').trim();
  if (!inviterId) {
    return { code: 400, message: '无效的好友邀请链接' };
  }
  if (inviterId === myOpenid) {
    return { code: 0, status: 'self', myOpenid };
  }

  const db = cloud.database();
  const [existing, inviter] = await Promise.all([
    findFriendship(db, myOpenid, inviterId),
    getProfileByOpenid(db, inviterId)
  ]);

  return {
    code: 0,
    status: existing ? 'already_friends' : 'pending',
    myOpenid,
    inviter
  };
}

async function acceptInvite(myOpenid, fromOpenid) {
  const inviterId = String(fromOpenid || '').trim();
  if (!inviterId) {
    return { code: 400, message: '无效的好友邀请链接' };
  }
  if (inviterId === myOpenid) {
    return { code: 400, message: '不能添加自己为好友' };
  }

  const db = cloud.database();
  await ensureCollection(db, 'pyzs_friends');

  const existing = await findFriendship(db, myOpenid, inviterId);
  if (!existing) {
    const sorted = [myOpenid, inviterId].sort();
    const pairKey = sorted.join('__');
    await db.collection('pyzs_friends').add({
      data: {
        pairKey,
        userA: sorted[0],
        userB: sorted[1],
        inviterOpenid: inviterId,
        createdAt: Date.now()
      }
    });
  }

  const friend = await getProfileByOpenid(db, inviterId);
  return {
    code: 0,
    alreadyFriends: Boolean(existing),
    friend
  };
}

async function removeFriend(myOpenid, friendOpenid) {
  const targetId = String(friendOpenid || '').trim();
  if (!targetId) return { code: 400, message: '缺少好友标识' };

  const db = cloud.database();
  await ensureCollection(db, 'pyzs_friends');
  const pairKey = makePairKey(myOpenid, targetId);
  const res = await db.collection('pyzs_friends').where({ pairKey }).get();
  const docs = (res && res.data) || [];

  await Promise.all(
    docs.map((d) => db.collection('pyzs_friends').doc(d._id).remove().catch(() => {}))
  );
  return { code: 0 };
}

async function getFriendDetail(myOpenid, friendOpenid) {
  const targetId = String(friendOpenid || '').trim();
  if (!targetId) return { code: 400, message: '缺少好友标识' };

  const db = cloud.database();
  const relation = await findFriendship(db, myOpenid, targetId);
  if (!relation) {
    return { code: 403, message: '你们还不是好友，无法查看对方档案' };
  }

  await ensureCollection(db, 'pyzs_messages');

  const pairKey = makePairKey(myOpenid, targetId);
  const [profile, logDocs, planDocs, hangDocs, msgDocs] = await Promise.all([
    getProfileByOpenid(db, targetId),
    fetchAllWhere(db, 'pyzs_calendar_logs', { _openid: targetId }, 'createdAt', 'desc').catch(() => []),
    fetchAllWhere(db, 'pyzs_calendar_plans', { _openid: targetId }, 'createdAt', 'desc').catch(() => []),
    fetchAllWhere(db, 'pyzs_hang_tests', { _openid: targetId }, 'createdAt', 'desc').catch(() => []),
    fetchAllWhere(db, 'pyzs_messages', { pairKey }, 'createdAt', 'desc').catch(() => [])
  ]);

  const logsMap = {};
  const gymSet = new Set();
  let totalRoutes = 0;

  logDocs.forEach((d) => {
    // 秘密打卡仅本人可见，好友侧严格过滤且不计入好友可见统计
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
  const plansMap = {};
  planDocs.forEach((d) => {
    // 秘密计划仅本人可见，好友侧严格过滤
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

  // 严格隐私过滤：仅返回自己发给该好友的 + 该好友发给自己的留言，绝不泄露第三方留言
  const messages = msgDocs
    .filter((m) =>
      (m.fromOpenid === myOpenid && m.toOpenid === targetId) ||
      (m.fromOpenid === targetId && m.toOpenid === myOpenid)
    )
    .map((m) => ({
      id: m._id,
      fromOpenid: m.fromOpenid,
      toOpenid: m.toOpenid,
      fromMe: m.fromOpenid === myOpenid,
      content: m.content || '',
      createdAt: m.createdAt || 0
    }));

  return {
    code: 0,
    myOpenid,
    profile,
    career: {
      climbDays: Object.keys(logsMap).length,
      gymCount: gymSet.size,
      totalRoutes,
      bestHangStr: bestHang > 0 ? `${bestHang.toFixed(1)}s` : '--'
    },
    logsMap,
    plansMap,
    messages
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

async function sendMessage(myOpenid, toOpenid, content) {
  const targetId = String(toOpenid || '').trim();
  const text = String(content || '').trim();

  if (!targetId || targetId === myOpenid) {
    return { code: 400, message: '无效的留言对象' };
  }
  if (!text) {
    return { code: 400, message: '留言内容不能为空' };
  }
  if (text.length > 200) {
    return { code: 400, message: '留言最多 200 字' };
  }

  const db = cloud.database();
  const relation = await findFriendship(db, myOpenid, targetId);
  if (!relation) {
    return { code: 403, message: '仅互为好友后才能留言' };
  }

  // 微信官方免费文本内容安全检测（v2，场景 2：评论/留言）
  const sec = await checkTextSecurity(myOpenid, text, 2);
  if (!sec.pass) {
    return { code: 422, message: sec.message };
  }

  await ensureCollection(db, 'pyzs_messages');

  const payload = {
    pairKey: makePairKey(myOpenid, targetId),
    fromOpenid: myOpenid,
    toOpenid: targetId,
    content: text,
    createdAt: Date.now()
  };

  const res = await db.collection('pyzs_messages').add({ data: payload });

  return {
    code: 0,
    message: {
      id: res._id,
      fromOpenid: myOpenid,
      toOpenid: targetId,
      fromMe: true,
      content: text,
      createdAt: payload.createdAt
    }
  };
}

async function listMyMessages(myOpenid) {
  const db = cloud.database();
  await ensureCollection(db, 'pyzs_messages');

  // 严格只查：自己发给别人的 + 别人发给自己的
  const [sentDocs, recvDocs] = await Promise.all([
    fetchAllWhere(db, 'pyzs_messages', { fromOpenid: myOpenid }, 'createdAt', 'desc'),
    fetchAllWhere(db, 'pyzs_messages', { toOpenid: myOpenid }, 'createdAt', 'desc')
  ]);

  const seen = new Set();
  const merged = [];
  [...sentDocs, ...recvDocs].forEach((m) => {
    if (!m || !m._id || seen.has(m._id)) return;
    if (m.fromOpenid !== myOpenid && m.toOpenid !== myOpenid) return;
    seen.add(m._id);
    merged.push(m);
  });

  merged.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const recent = merged.slice(0, 60);

  const peerIds = Array.from(
    new Set(recent.map((m) => (m.fromOpenid === myOpenid ? m.toOpenid : m.fromOpenid)))
  );
  const profileMap = {};
  await Promise.all(
    peerIds.map(async (pid) => {
      profileMap[pid] = await getProfileByOpenid(db, pid);
    })
  );

  const messages = recent.map((m) => {
    const fromMe = m.fromOpenid === myOpenid;
    const peerOpenid = fromMe ? m.toOpenid : m.fromOpenid;
    const peer = profileMap[peerOpenid] || { nickname: '攀岩岩友', avatarUrl: '/images/default-avatar.png' };
    return {
      id: m._id,
      fromMe,
      peerOpenid,
      peerNickname: peer.nickname,
      peerAvatarUrl: peer.avatarUrl,
      content: m.content || '',
      createdAt: m.createdAt || 0
    };
  });

  return {
    code: 0,
    myOpenid,
    messages
  };
}

async function deleteMessage(myOpenid, messageId) {
  const id = String(messageId || '').trim();
  if (!id) return { code: 400, message: '缺少留言 ID' };

  const db = cloud.database();
  await ensureCollection(db, 'pyzs_messages');

  let doc = null;
  try {
    const res = await db.collection('pyzs_messages').doc(id).get();
    doc = res && res.data;
  } catch (e) {
    return { code: 404, message: '留言不存在' };
  }

  if (!doc || (doc.fromOpenid !== myOpenid && doc.toOpenid !== myOpenid)) {
    return { code: 403, message: '无权删除该留言' };
  }

  await db.collection('pyzs_messages').doc(id).remove();
  return { code: 0 };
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
    case 'listFriends':
      return listFriends(myOpenid);
    case 'getInviteInfo':
      return getInviteInfo(myOpenid, event.fromOpenid);
    case 'acceptInvite':
      return acceptInvite(myOpenid, event.fromOpenid);
    case 'removeFriend':
      return removeFriend(myOpenid, event.friendOpenid);
    case 'getFriendDetail':
      return getFriendDetail(myOpenid, event.friendOpenid);
    case 'sendMessage':
      return sendMessage(myOpenid, event.toOpenid, event.content);
    case 'listMyMessages':
      return listMyMessages(myOpenid);
    case 'deleteMessage':
      return deleteMessage(myOpenid, event.messageId);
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
