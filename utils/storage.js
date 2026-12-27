/**
 * 纯微信云数据库数据层（不使用任何本地 Storage，全部数据直接读写微信云数据库）
 *
 * 云数据库集合：
 * - pyzs_profiles       个人档案与常用岩馆
 * - pyzs_hang_tests     指力测验成绩
 * - pyzs_calendar_logs  攀爬打卡记录
 * - pyzs_calendar_plans 约攀计划
 */
const cloud = require('./cloud');

const BOULDER_GRADES = [
  'V0', 'V1', 'V2', 'V3', 'V4', 'V5', 'V6',
  'V7', 'V8', 'V9', 'V10', 'V11', 'V12', 'V13', 'V14'
];

const ROUTE_GRADES = [
  '5.8', '5.9',
  '5.10a', '5.10b', '5.10c', '5.10d',
  '5.11a', '5.11b', '5.11c', '5.11d',
  '5.12a', '5.12b', '5.12c', '5.12d',
  '5.13a', '5.13b', '5.13c', '5.13d',
  '5.14a', '5.14b', '5.14c', '5.14d'
];

const HOLD_COLORS = [
  { name: '白色', hex: '#F3F4F6', border: '#D1D5DB', text: '#374151' },
  { name: '黄色', hex: '#FACC15', border: '#EAB308', text: '#713F12' },
  { name: '绿色', hex: '#22C55E', border: '#16A34A', text: '#FFFFFF' },
  { name: '蓝色', hex: '#3B82F6', border: '#2563EB', text: '#FFFFFF' },
  { name: '红色', hex: '#EF4444', border: '#DC2626', text: '#FFFFFF' },
  { name: '黑色', hex: '#1F2937', border: '#111827', text: '#FFFFFF' },
  { name: '紫色', hex: '#A855F7', border: '#9333EA', text: '#FFFFFF' },
  { name: '粉色', hex: '#EC4899', border: '#DB2777', text: '#FFFFFF' },
  { name: '橙色', hex: '#F97316', border: '#EA580C', text: '#FFFFFF' }
];

const GRIP_TYPES = [
  '20mm 半扣 (Half Crimp)',
  '20mm 开放式 (Open Hand)',
  '15mm 小边 (Small Edge)',
  '双指洞 (2-Finger Pocket)',
  '单手悬挂 (One-Arm)',
  '大抓点 (Jug)'
];

const LOAD_OPTIONS = ['自重', '+5kg', '+10kg', '+15kg', '+20kg', '+25kg', '-5kg', '-10kg'];

const PRESET_GYMS = ['岩舞者', '菁英', 'MCC', '猫王', '在野', '岩趣'];

// 各岩馆抱石「贴条颜色 -> 难度等级」对应表（可按各馆实际定线规则随时维护）
const DEFAULT_TAPE_GRADE_MAP = [
  { tapeColor: '白色', label: '白条', hex: '#F3F4F6', border: '#D1D5DB', grade: 'V0' },
  { tapeColor: '橙色', label: '橙条', hex: '#F97316', border: '#EA580C', grade: 'V1' },
  { tapeColor: '黄色', label: '黄条', hex: '#FACC15', border: '#EAB308', grade: 'V2' },
  { tapeColor: '绿色', label: '绿条', hex: '#22C55E', border: '#16A34A', grade: 'V3' },
  { tapeColor: '蓝色', label: '蓝条', hex: '#3B82F6', border: '#2563EB', grade: 'V4' },
  { tapeColor: '红色', label: '红条', hex: '#EF4444', border: '#DC2626', grade: 'V5' },
  { tapeColor: '黑色', label: '黑条', hex: '#1F2937', border: '#111827', grade: 'V6' },
  { tapeColor: '紫色', label: '紫条', hex: '#A855F7', border: '#9333EA', grade: 'V7' }
];

const GYM_TAPE_GRADE_MAPS = {
  '岩舞者': DEFAULT_TAPE_GRADE_MAP,
  '菁英': [
    { tapeColor: '橙色', label: '橙条', hex: '#F97316', border: '#EA580C', grade: 'V1' },
    { tapeColor: '黄色', label: '黄条', hex: '#FACC15', border: '#EAB308', grade: 'V3' },
    { tapeColor: '绿色', label: '绿条', hex: '#22C55E', border: '#16A34A', grade: 'V4' },
    { tapeColor: '蓝色', label: '蓝条', hex: '#3B82F6', border: '#2563EB', grade: 'V6' }
  ],
  'MCC': DEFAULT_TAPE_GRADE_MAP,
  '猫王': DEFAULT_TAPE_GRADE_MAP,
  '在野': DEFAULT_TAPE_GRADE_MAP,
  '岩趣': DEFAULT_TAPE_GRADE_MAP
};

function getGymTapeGradeMap(gym) {
  const key = String(gym || '').trim();
  const list = GYM_TAPE_GRADE_MAPS[key] || DEFAULT_TAPE_GRADE_MAP;
  return list.map((item) => ({ ...item }));
}

const AUTO_LOG_NOTE = '（攀岩计划自动打卡）';
const AUTO_SECRET_LOG_NOTE = '（秘密计划自动打卡）';

const ROUTE_STATUSES = ['闪攀', '完攀', '尝试中'];

const DEFAULT_PUBLIC_FIELDS = {
  boulderLevel: true,
  leadLevel: true,
  topRopeLevel: true,
  height: true,
  weight: true,
  wingspan: true
};

const DEFAULT_PROFILE = {
  _id: '',
  climberId: '',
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
  calendarPublic: true
};

// 仅作为当前运行期内存视图，不落盘本地 Storage
let memState = {
  profile: { ...DEFAULT_PROFILE },
  hangTests: [],
  calendarLogs: {},
  calendarPlans: {},
  recentGyms: []
};

let collectionsEnsured = false;
let inFlightEnsureCollections = null;
let inFlightSync = null;
let inFlightConvert = null;
let syncStatus = {
  synced: false,
  lastSyncAt: 0,
  lastError: ''
};

function formatDate(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function calcApeIndex(heightStr, wingspanStr) {
  const h = parseFloat(heightStr);
  const w = parseFloat(wingspanStr);
  if (Number.isNaN(h) || Number.isNaN(w) || h <= 0 || w <= 0) {
    return { value: null, display: '--', label: '未计算' };
  }
  const diff = Math.round((w - h) * 10) / 10;
  const sign = diff > 0 ? '+' : '';
  const display = `${sign}${diff.toFixed(1)} cm`;
  let label = '标准比例';
  if (diff >= 2) label = '正猿指优势';
  else if (diff <= -2) label = '紧凑发力型';
  return { value: diff, display, label };
}

function resetMemoryState() {
  memState = {
    profile: { ...DEFAULT_PROFILE },
    hangTests: [],
    calendarLogs: {},
    calendarPlans: {},
    recentGyms: []
  };
}

function isCollectionNotExistsError(err) {
  const code = err && (err.errCode || err.code);
  const msg = String((err && (err.errMsg || err.message)) || '');
  return (
    code === -502005 ||
    code === -501000 ||
    msg.includes('-502005') ||
    msg.includes('-501000') ||
    msg.includes('RESOURCE_NOT_FOUND') ||
    msg.includes('not found') ||
    msg.includes('collection not exists') ||
    msg.includes('not exist')
  );
}

async function ensureCollections() {
  if (collectionsEnsured) return true;
  if (!cloud.isCloudReady()) return false;
  if (inFlightEnsureCollections) return inFlightEnsureCollections;

  inFlightEnsureCollections = (async () => {
    try {
      const res = await wx.cloud.callFunction({
        name: 'dbOps',
        data: { action: 'initCollections' }
      });
      if (res && res.result && res.result.code === 0) {
        collectionsEnsured = true;
        return true;
      }
    } catch (e) {
      console.warn('[storage] dbOps.initCollections failed:', e);
    } finally {
      inFlightEnsureCollections = null;
    }
    return false;
  })();

  return inFlightEnsureCollections;
}

async function runWithCollectionAutoInit(fn) {
  try {
    return await fn();
  } catch (err) {
    if (isCollectionNotExistsError(err)) {
      const created = await ensureCollections();
      if (created) {
        return await fn();
      }
    }
    throw err;
  }
}

/**
 * 分页拉取当前用户在某云数据库集合下的全部文档（突破客户端单次 20 条上限）
 */
async function fetchAllDocs(collectionName, orderField = 'createdAt', orderDir = 'desc') {
  const db = cloud.getDB();
  const pageSize = 20;
  const all = [];
  let skip = 0;

  while (true) {
    const res = await runWithCollectionAutoInit(() => {
      let query = db.collection(collectionName);
      if (orderField) {
        query = query.orderBy(orderField, orderDir);
      }
      return query.skip(skip).limit(pageSize).get();
    });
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

function normalizeProfile(raw = {}) {
  return {
    _id: raw._id || '',
    climberId: raw.climberId || '',
    avatarUrl: raw.avatarUrl || DEFAULT_PROFILE.avatarUrl,
    nickname: raw.nickname || DEFAULT_PROFILE.nickname,
    city: Array.isArray(raw.city) ? raw.city : [],
    boulderLevel: raw.boulderLevel || DEFAULT_PROFILE.boulderLevel,
    leadLevel: raw.leadLevel || DEFAULT_PROFILE.leadLevel,
    topRopeLevel: raw.topRopeLevel || DEFAULT_PROFILE.topRopeLevel,
    height: raw.height || '',
    weight: raw.weight || '',
    wingspan: raw.wingspan || '',
    publicFields: normalizePublicFields(raw.publicFields),
    calendarPublic: raw.calendarPublic !== false
  };
}

function setLocalClimberId(climberId) {
  if (!climberId) return;
  memState.profile = { ...normalizeProfile(memState.profile), climberId };
}

function rebuildRecentGymsFromRecords(logsMap, plansMap, existing = []) {
  const gyms = [];
  const pushUnique = (name) => {
    const clean = (name || '').trim();
    if (!clean || clean === '未命名岩馆' || clean === '待定岩馆') return;
    if (!gyms.includes(clean)) gyms.push(clean);
  };

  existing.forEach(pushUnique);

  const allItems = [];
  Object.keys(logsMap).forEach((d) => {
    (logsMap[d] || []).forEach((s) => allItems.push({ gym: s.gym, ts: s.createdAt || 0 }));
  });
  Object.keys(plansMap).forEach((d) => {
    (plansMap[d] || []).forEach((p) => allItems.push({ gym: p.gym, ts: p.createdAt || 0 }));
  });
  allItems.sort((a, b) => b.ts - a.ts);
  allItems.forEach((i) => pushUnique(i.gym));

  memState.recentGyms = gyms.slice(0, 10);
  return memState.recentGyms;
}

function getSyncStatus() {
  return { ...syncStatus };
}

/**
 * 直接从微信云数据库全量拉取当前用户数据到运行期内存
 */
async function syncAllFromCloud(force = false) {
  if (!cloud.isCloudReady()) {
    syncStatus = {
      synced: false,
      lastSyncAt: syncStatus.lastSyncAt,
      lastError: '微信云开发未初始化'
    };
    return false;
  }

  if (inFlightSync && !force) {
    return inFlightSync;
  }

  const task = (async () => {
    try {
      const db = cloud.getDB();
      const [profileRes, hangDocs, logDocs, planDocs] = await Promise.all([
        runWithCollectionAutoInit(() => db.collection(cloud.COLLECTIONS.PROFILES).limit(1).get()),
        fetchAllDocs(cloud.COLLECTIONS.HANG_TESTS, 'createdAt', 'desc'),
        fetchAllDocs(cloud.COLLECTIONS.CALENDAR_LOGS, 'createdAt', 'desc'),
        fetchAllDocs(cloud.COLLECTIONS.CALENDAR_PLANS, 'createdAt', 'desc')
      ]);

      const cloudProfileDoc = profileRes && profileRes.data && profileRes.data[0];
      const cloudRecentGyms = (cloudProfileDoc && Array.isArray(cloudProfileDoc.recentGyms))
        ? cloudProfileDoc.recentGyms
        : [];
      memState.profile = cloudProfileDoc ? normalizeProfile(cloudProfileDoc) : { ...DEFAULT_PROFILE };

      memState.hangTests = hangDocs.map((d) => ({
        id: d._id,
        _id: d._id,
        date: d.date || formatDate(),
        grip: d.grip || GRIP_TYPES[0],
        load: d.load || '自重',
        durationSec: Number(d.durationSec) || 0,
        triggerMode: d.triggerMode || '手动触控',
        createdAt: d.createdAt || 0
      }));

      const logsMap = {};
      logDocs.forEach((d) => {
        const dateKey = d.date || formatDate();
        if (!logsMap[dateKey]) logsMap[dateKey] = [];
        const routes = Array.isArray(d.routes) ? d.routes : [];
        const images = Array.isArray(d.images) ? d.images : [];
        const fromPlanId = d.fromPlanId || '';
        const isSecret = Boolean(d.isSecret);
        const fallbackNote = isSecret ? AUTO_SECRET_LOG_NOTE : AUTO_LOG_NOTE;
        const notes = d.notes || (fromPlanId && routes.length === 0 && images.length === 0 ? fallbackNote : '');
        logsMap[dateKey].push({
          id: d._id,
          _id: d._id,
          date: dateKey,
          gym: d.gym || '未命名岩馆',
          routes,
          images,
          notes,
          fromPlanId,
          isSecret,
          createdAt: d.createdAt || 0
        });
      });
      memState.calendarLogs = logsMap;

      const plansMap = {};
      planDocs.forEach((d) => {
        const dateKey = d.date || formatDate();
        if (!plansMap[dateKey]) plansMap[dateKey] = [];
        plansMap[dateKey].push({
          id: d._id,
          _id: d._id,
          date: dateKey,
          gym: d.gym || '待定岩馆',
          timeSlot: d.timeSlot || '时间待定',
          goal: d.goal || '',
          fromFriend: d.fromFriend || '',
          isSecret: Boolean(d.isSecret),
          createdAt: d.createdAt || 0
        });
      });
      memState.calendarPlans = plansMap;

      rebuildRecentGymsFromRecords(logsMap, plansMap, cloudRecentGyms);

      // 过了 0 点自动将过期计划（date < today）转为打卡记录（仅保留岩馆，其余留空待编辑）
      await autoConvertExpiredPlans();

      syncStatus = {
        synced: true,
        lastSyncAt: Date.now(),
        lastError: ''
      };
      return true;
    } catch (err) {
      const msg = (err && (err.errMsg || err.message)) || '云数据库读取失败';
      if (isCollectionNotExistsError(err)) {
        console.info('[storage] 云数据库集合尚未就绪，请在云开发控制台新建 4 个集合或部署 dbOps 云函数');
        syncStatus = {
          synced: false,
          lastSyncAt: syncStatus.lastSyncAt,
          lastError: '云数据库集合尚未创建'
        };
      } else {
        console.warn('[storage] syncAllFromCloud skipped:', msg);
        syncStatus = {
          synced: false,
          lastSyncAt: syncStatus.lastSyncAt,
          lastError: msg
        };
      }
      return false;
    } finally {
      inFlightSync = null;
    }
  })();

  inFlightSync = task;
  return task;
}

// --- Profile ---
function getProfile() {
  return normalizeProfile(memState.profile);
}

async function saveProfile(profile) {
  const db = cloud.getDB();
  const clean = normalizeProfile(profile);
  const payload = {
    avatarUrl: clean.avatarUrl,
    nickname: clean.nickname,
    city: clean.city,
    boulderLevel: clean.boulderLevel,
    leadLevel: clean.leadLevel,
    topRopeLevel: clean.topRopeLevel,
    height: clean.height,
    weight: clean.weight,
    wingspan: clean.wingspan,
    publicFields: clean.publicFields,
    calendarPublic: clean.calendarPublic !== false,
    recentGyms: memState.recentGyms,
    updatedAt: Date.now()
  };
  const preservedClimberId = clean.climberId || (memState.profile && memState.profile.climberId) || '';
  if (preservedClimberId) {
    payload.climberId = preservedClimberId;
    clean.climberId = preservedClimberId;
  }

  let docId = clean._id;
  if (!docId) {
    const existing = await runWithCollectionAutoInit(() =>
      db.collection(cloud.COLLECTIONS.PROFILES).limit(1).get()
    );
    if (existing && existing.data && existing.data[0]) {
      docId = existing.data[0]._id;
    }
  }

  if (docId) {
    await runWithCollectionAutoInit(() =>
      db.collection(cloud.COLLECTIONS.PROFILES).doc(docId).update({ data: payload })
    );
    clean._id = docId;
  } else {
    const addRes = await runWithCollectionAutoInit(() =>
      db.collection(cloud.COLLECTIONS.PROFILES).add({ data: payload })
    );
    clean._id = addRes._id;
  }

  memState.profile = clean;
  syncStatus.synced = true;
  syncStatus.lastError = '';
  return clean;
}

// --- Hangboard Tests ---
function getHangTests() {
  return memState.hangTests;
}

function getHangTestsByDate(dateStr) {
  return memState.hangTests.filter((t) => t.date === dateStr);
}

async function addHangTest(record) {
  const db = cloud.getDB();
  const payload = {
    date: record.date || formatDate(),
    grip: record.grip || GRIP_TYPES[0],
    load: record.load || '自重',
    durationSec: Number(record.durationSec) || 0,
    triggerMode: record.triggerMode || '手动触控',
    createdAt: Date.now()
  };

  const res = await runWithCollectionAutoInit(() =>
    db.collection(cloud.COLLECTIONS.HANG_TESTS).add({ data: payload })
  );

  const item = { id: res._id, _id: res._id, ...payload };
  memState.hangTests = [item, ...memState.hangTests];
  syncStatus.synced = true;
  syncStatus.lastError = '';
  return item;
}

async function deleteHangTest(id) {
  const db = cloud.getDB();
  const target = memState.hangTests.find((i) => i.id === id);
  const docId = (target && target._id) || id;

  await db.collection(cloud.COLLECTIONS.HANG_TESTS).doc(docId).remove();
  memState.hangTests = memState.hangTests.filter((i) => i.id !== id);
  return memState.hangTests;
}

// --- Calendar Logs ---
function getAllCalendarLogs() {
  return memState.calendarLogs;
}

function getLogsByDate(dateStr) {
  return memState.calendarLogs[dateStr] || [];
}

async function saveLogForDate(dateStr, session) {
  const todayStr = formatDate();
  if (String(dateStr || '') > todayStr) {
    throw new Error('攀岩记录只能记录到当天或之前的日期');
  }

  const db = cloud.getDB();
  const payload = {
    date: dateStr,
    gym: (session.gym || '').trim() || '未命名岩馆',
    routes: Array.isArray(session.routes) ? session.routes : [],
    images: Array.isArray(session.images) ? session.images : [],
    notes: (session.notes || '').trim(),
    fromPlanId: session.fromPlanId || '',
    isSecret: Boolean(session.isSecret),
    updatedAt: Date.now()
  };

  let docId = session._id || '';
  if (docId) {
    await runWithCollectionAutoInit(() =>
      db.collection(cloud.COLLECTIONS.CALENDAR_LOGS).doc(docId).update({ data: payload })
    );
  } else {
    payload.createdAt = Date.now();
    const res = await runWithCollectionAutoInit(() =>
      db.collection(cloud.COLLECTIONS.CALENDAR_LOGS).add({ data: payload })
    );
    docId = res._id;
  }

  const existingList = memState.calendarLogs[dateStr] || [];
  const prevItem = existingList.find((x) => x.id === docId);
  const item = {
    id: docId,
    _id: docId,
    createdAt: (prevItem && prevItem.createdAt) || payload.createdAt || Date.now(),
    ...payload
  };
  const list = [...existingList];
  const idx = list.findIndex((x) => x.id === item.id);
  if (idx >= 0) list[idx] = item;
  else list.unshift(item);

  memState.calendarLogs = { ...memState.calendarLogs, [dateStr]: list };
  syncStatus.synced = true;
  syncStatus.lastError = '';
  rememberGym(item.gym);
  return item;
}

async function deleteLogByDate(dateStr, id) {
  const db = cloud.getDB();
  const list = memState.calendarLogs[dateStr] || [];
  const target = list.find((x) => x.id === id);
  const docId = (target && target._id) || id;

  await db.collection(cloud.COLLECTIONS.CALENDAR_LOGS).doc(docId).remove();

  if (target && Array.isArray(target.images) && target.images.length > 0) {
    cloud.deleteCloudFiles(target.images);
  }

  const next = list.filter((x) => x.id !== id);
  const nextMap = { ...memState.calendarLogs };
  if (next.length > 0) nextMap[dateStr] = next;
  else delete nextMap[dateStr];
  memState.calendarLogs = nextMap;
}

// --- Calendar Plans ---
// 仅对外返回当天及未来日期的计划，历史过期计划（< today）绝不在日历或海报中展示
function getAllCalendarPlans() {
  const todayStr = formatDate();
  const active = {};
  Object.keys(memState.calendarPlans).forEach((d) => {
    if (d >= todayStr && (memState.calendarPlans[d] || []).length > 0) {
      active[d] = memState.calendarPlans[d];
    }
  });
  return active;
}

function getPlansByDate(dateStr) {
  if (!dateStr || dateStr < formatDate()) return [];
  return memState.calendarPlans[dateStr] || [];
}

async function savePlanForDate(dateStr, plan) {
  const todayStr = formatDate();
  if (String(dateStr || '') < todayStr) {
    throw new Error('攀岩计划只能添加到当天或未来日期');
  }

  const db = cloud.getDB();
  const payload = {
    date: dateStr,
    gym: (plan.gym || '').trim() || '待定岩馆',
    timeSlot: (plan.timeSlot || '').trim() || '时间待定',
    goal: (plan.goal || '').trim(),
    fromFriend: plan.fromFriend || '',
    isSecret: Boolean(plan.isSecret),
    updatedAt: Date.now()
  };

  let docId = plan._id || '';
  if (docId) {
    await runWithCollectionAutoInit(() =>
      db.collection(cloud.COLLECTIONS.CALENDAR_PLANS).doc(docId).update({ data: payload })
    );
  } else {
    payload.createdAt = Date.now();
    const res = await runWithCollectionAutoInit(() =>
      db.collection(cloud.COLLECTIONS.CALENDAR_PLANS).add({ data: payload })
    );
    docId = res._id;
  }

  const existingList = memState.calendarPlans[dateStr] || [];
  const prevItem = existingList.find((x) => x.id === docId);
  const item = {
    id: docId,
    _id: docId,
    createdAt: (prevItem && prevItem.createdAt) || payload.createdAt || Date.now(),
    ...payload
  };
  const list = [...existingList];
  const idx = list.findIndex((x) => x.id === item.id);
  if (idx >= 0) list[idx] = item;
  else list.unshift(item);

  memState.calendarPlans = { ...memState.calendarPlans, [dateStr]: list };
  syncStatus.synced = true;
  syncStatus.lastError = '';

  if (item.gym && item.gym !== '待定岩馆') {
    rememberGym(item.gym);
  }
  return item;
}

async function deletePlanByDate(dateStr, id) {
  const db = cloud.getDB();
  const list = memState.calendarPlans[dateStr] || [];
  const target = list.find((x) => x.id === id);
  const docId = (target && target._id) || id;

  await db.collection(cloud.COLLECTIONS.CALENDAR_PLANS).doc(docId).remove();

  const next = list.filter((x) => x.id !== id);
  const nextMap = { ...memState.calendarPlans };
  if (next.length > 0) nextMap[dateStr] = next;
  else delete nextMap[dateStr];
  memState.calendarPlans = nextMap;
}

/**
 * 每天过了 00:00 后，处理早于今天（plan.date < todayStr）的攀岩计划：
 * - 若当天用户已有手动打卡记录，则不再自动把计划转为打卡（避免重复），仅清理该过期计划；
 * - 若当天无手动打卡记录，则自动转为打卡记录（只记录岩馆，线路/图片/笔记留空等待用户编辑），转换成功后移除原计划（幂等防重）。
 */
async function autoConvertExpiredPlans() {
  if (!cloud.isCloudReady()) return 0;
  if (inFlightConvert) return inFlightConvert;

  inFlightConvert = (async () => {
    const todayStr = formatDate();
    const expiredDates = Object.keys(memState.calendarPlans)
      .filter((d) => d < todayStr)
      .sort();

    if (expiredDates.length === 0) return 0;

    const db = cloud.getDB();
    let changedCount = 0;

    for (const dateKey of expiredDates) {
      const plans = [...(memState.calendarPlans[dateKey] || [])];
      const existingLogsOnDate = memState.calendarLogs[dateKey] || [];
      // 当天只要已有任意一条手动打卡记录（非自动转换生成），就不再将计划自动转为打卡
      const hasManualLog = existingLogsOnDate.some((l) => !l.fromPlanId);

      for (const plan of plans) {
        try {
          const currentLogs = memState.calendarLogs[dateKey] || [];
          const alreadyConverted = Boolean(
            plan._id && currentLogs.some((l) => l.fromPlanId === plan._id)
          );

          if (!hasManualLog && !alreadyConverted) {
            const planIsSecret = Boolean(plan.isSecret);
            const logPayload = {
              date: dateKey,
              gym: (plan.gym || '').trim() || '未命名岩馆',
              routes: [],
              images: [],
              notes: planIsSecret ? AUTO_SECRET_LOG_NOTE : AUTO_LOG_NOTE,
              fromPlanId: plan._id || plan.id || '',
              isSecret: planIsSecret,
              createdAt: Date.now()
            };
            const addRes = await runWithCollectionAutoInit(() =>
              db.collection(cloud.COLLECTIONS.CALENDAR_LOGS).add({ data: logPayload })
            );
            const newLog = { id: addRes._id, _id: addRes._id, ...logPayload };
            const nextLogs = [newLog, ...(memState.calendarLogs[dateKey] || [])];
            memState.calendarLogs = { ...memState.calendarLogs, [dateKey]: nextLogs };
          }

          // 打卡记录创建成功（或当天已有手动打卡/已转换）后移除原过期计划
          const planDocId = plan._id || plan.id;
          if (planDocId) {
            await db.collection(cloud.COLLECTIONS.CALENDAR_PLANS).doc(planDocId).remove();
          }

          const remainPlans = (memState.calendarPlans[dateKey] || []).filter((p) => p.id !== plan.id);
          const nextPlansMap = { ...memState.calendarPlans };
          if (remainPlans.length > 0) nextPlansMap[dateKey] = remainPlans;
          else delete nextPlansMap[dateKey];
          memState.calendarPlans = nextPlansMap;
          changedCount += 1;
        } catch (err) {
          console.warn('[storage] autoConvertExpiredPlans item failed:', plan, err);
        }
      }
    }

    return changedCount;
  })();

  try {
    return await inFlightConvert;
  } finally {
    inFlightConvert = null;
  }
}

// --- Recent Gyms ---
function getRecentGyms() {
  return memState.recentGyms;
}

function rememberGym(gymName) {
  const name = (gymName || '').trim();
  if (!name || name === '未命名岩馆' || name === '待定岩馆') return;
  let gyms = memState.recentGyms.filter((g) => g !== name);
  gyms.unshift(name);
  if (gyms.length > 10) gyms = gyms.slice(0, 10);
  memState.recentGyms = gyms;

  if (cloud.isCloudReady() && memState.profile._id) {
    const db = cloud.getDB();
    db.collection(cloud.COLLECTIONS.PROFILES)
      .doc(memState.profile._id)
      .update({ data: { recentGyms: gyms, updatedAt: Date.now() } })
      .catch(() => {});
  }
}

function is20mmGrip(grip) {
  const normalized = String(grip || '').replace(/[\uFF01-\uFF5E]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0xFEE0)
  );
  return /(?:^|[^\d.])20\s*(?:mm(?=$|[^a-zA-Z\d])|毫米)/i.test(normalized);
}

function is20mmBodyweightHang(test) {
  if (!test) return false;
  const load = String(test.load || '自重').trim();
  if (load !== '自重') return false;
  return is20mmGrip(test.grip);
}

// --- Overall Career Stats ---
function getCareerStats() {
  const logsMap = memState.calendarLogs;
  const tests = memState.hangTests;
  const dates = Object.keys(logsMap);
  const gymSet = new Set();
  let totalRoutes = 0;

  dates.forEach((d) => {
    (logsMap[d] || []).forEach((s) => {
      if (s.gym) gymSet.add(s.gym);
      totalRoutes += (s.routes || []).length;
    });
  });

  // 最长悬挂：仅统计任意抓握方式 20mm 自重悬挂的最长测验记录
  const bestHang = tests
    .filter(is20mmBodyweightHang)
    .reduce((max, t) => Math.max(max, Number(t.durationSec) || 0), 0);

  return {
    climbDays: dates.length,
    gymCount: gymSet.size,
    totalRoutes,
    bestHangStr: bestHang > 0 ? `${bestHang.toFixed(1)}s` : '--'
  };
}

function exportAllData() {
  return {
    exportedAt: formatDate(),
    profile: getProfile(),
    hangTests: getHangTests(),
    calendarLogs: getAllCalendarLogs(),
    calendarPlans: getAllCalendarPlans()
  };
}

async function clearAllData() {
  const db = cloud.getDB();

  // 收集并清理云存储文件
  const filesToDelete = [];
  if (memState.profile.avatarUrl && memState.profile.avatarUrl.startsWith('cloud://')) {
    filesToDelete.push(memState.profile.avatarUrl);
  }
  Object.keys(memState.calendarLogs).forEach((d) => {
    (memState.calendarLogs[d] || []).forEach((s) => {
      (s.images || []).forEach((img) => {
        if (typeof img === 'string' && img.startsWith('cloud://')) {
          filesToDelete.push(img);
        }
      });
    });
  });
  cloud.deleteCloudFiles(filesToDelete);

  // 清空云数据库中的当前用户数据
  let clearedByFn = false;
  try {
    const res = await wx.cloud.callFunction({
      name: 'dbOps',
      data: { action: 'clearUserData' }
    });
    if (res && res.result && res.result.code === 0) {
      clearedByFn = true;
    }
  } catch (e) {
    console.warn('[storage] dbOps.clearUserData unavailable, fallback to doc remove:', e);
  }

  if (!clearedByFn) {
    const removeTasks = [];
    if (memState.profile._id) {
      removeTasks.push(db.collection(cloud.COLLECTIONS.PROFILES).doc(memState.profile._id).remove().catch(() => {}));
    }
    memState.hangTests.forEach((t) => {
      if (t._id) removeTasks.push(db.collection(cloud.COLLECTIONS.HANG_TESTS).doc(t._id).remove().catch(() => {}));
    });
    Object.keys(memState.calendarLogs).forEach((d) => {
      (memState.calendarLogs[d] || []).forEach((s) => {
        if (s._id) removeTasks.push(db.collection(cloud.COLLECTIONS.CALENDAR_LOGS).doc(s._id).remove().catch(() => {}));
      });
    });
    Object.keys(memState.calendarPlans).forEach((d) => {
      (memState.calendarPlans[d] || []).forEach((p) => {
        if (p._id) removeTasks.push(db.collection(cloud.COLLECTIONS.CALENDAR_PLANS).doc(p._id).remove().catch(() => {}));
      });
    });
    await Promise.all(removeTasks);
  }

  resetMemoryState();
}

module.exports = {
  BOULDER_GRADES,
  ROUTE_GRADES,
  HOLD_COLORS,
  GRIP_TYPES,
  LOAD_OPTIONS,
  PRESET_GYMS,
  GYM_TAPE_GRADE_MAPS,
  getGymTapeGradeMap,
  AUTO_LOG_NOTE,
  DEFAULT_PUBLIC_FIELDS,
  ROUTE_STATUSES,
  formatDate,
  calcApeIndex,
  syncAllFromCloud,
  getSyncStatus,
  getProfile,
  saveProfile,
  setLocalClimberId,
  getHangTests,
  getHangTestsByDate,
  addHangTest,
  deleteHangTest,
  getAllCalendarLogs,
  getLogsByDate,
  saveLogForDate,
  deleteLogByDate,
  getAllCalendarPlans,
  getPlansByDate,
  savePlanForDate,
  deletePlanByDate,
  autoConvertExpiredPlans,
  getRecentGyms,
  getCareerStats,
  exportAllData,
  clearAllData
};
