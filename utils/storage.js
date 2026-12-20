const KEYS = {
  PROFILE: 'pyzs_profile_v1',
  HANG_TESTS: 'pyzs_hang_tests_v1',
  CALENDAR_LOGS: 'pyzs_calendar_logs_v1',
  CALENDAR_PLANS: 'pyzs_calendar_plans_v1',
  RECENT_GYMS: 'pyzs_recent_gyms_v1'
};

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

const ROUTE_STATUSES = ['闪攀', '完攀', '尝试中'];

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

function initDefaults() {
  if (!wx.getStorageSync(KEYS.PROFILE)) {
    wx.setStorageSync(KEYS.PROFILE, {
      avatarUrl: '/images/default-avatar.png',
      nickname: '攀岩之神',
      city: [],
      boulderLevel: 'V3',
      leadLevel: '5.10d',
      topRopeLevel: '5.11a',
      height: '',
      weight: '',
      wingspan: ''
    });
  }
  if (!wx.getStorageSync(KEYS.HANG_TESTS)) {
    wx.setStorageSync(KEYS.HANG_TESTS, []);
  }
  if (!wx.getStorageSync(KEYS.CALENDAR_LOGS)) {
    wx.setStorageSync(KEYS.CALENDAR_LOGS, {});
  }
  if (!wx.getStorageSync(KEYS.CALENDAR_PLANS)) {
    wx.setStorageSync(KEYS.CALENDAR_PLANS, {});
  }
  if (!wx.getStorageSync(KEYS.RECENT_GYMS)) {
    wx.setStorageSync(KEYS.RECENT_GYMS, []);
  }
}

// --- Profile ---
function getProfile() {
  const raw = wx.getStorageSync(KEYS.PROFILE) || {};
  return {
    avatarUrl: raw.avatarUrl || '/images/default-avatar.png',
    nickname: raw.nickname || '攀岩之神',
    city: Array.isArray(raw.city) ? raw.city : [],
    boulderLevel: raw.boulderLevel || 'V3',
    leadLevel: raw.leadLevel || '5.10d',
    topRopeLevel: raw.topRopeLevel || '5.11a',
    height: raw.height || '',
    weight: raw.weight || '',
    wingspan: raw.wingspan || ''
  };
}

function saveProfile(profile) {
  wx.setStorageSync(KEYS.PROFILE, profile);
}

// --- Hangboard Tests ---
function getHangTests() {
  return wx.getStorageSync(KEYS.HANG_TESTS) || [];
}

function addHangTest(record) {
  const list = getHangTests();
  const item = {
    id: `ht_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
    date: record.date || formatDate(),
    grip: record.grip || GRIP_TYPES[0],
    load: record.load || '自重',
    durationSec: Number(record.durationSec) || 0,
    triggerMode: record.triggerMode || '手动',
    createdAt: Date.now()
  };
  list.unshift(item);
  wx.setStorageSync(KEYS.HANG_TESTS, list);
  return item;
}

function deleteHangTest(id) {
  const next = getHangTests().filter((i) => i.id !== id);
  wx.setStorageSync(KEYS.HANG_TESTS, next);
  return next;
}

// --- Calendar Logs (Map: { 'YYYY-MM-DD': [sessionObj, ...] }) ---
function getAllCalendarLogs() {
  return wx.getStorageSync(KEYS.CALENDAR_LOGS) || {};
}

function getLogsByDate(dateStr) {
  const map = getAllCalendarLogs();
  return map[dateStr] || [];
}

function saveLogForDate(dateStr, session) {
  const map = getAllCalendarLogs();
  const list = map[dateStr] || [];
  const item = {
    id: session.id || `cl_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
    date: dateStr,
    gym: (session.gym || '').trim() || '未命名岩馆',
    routes: Array.isArray(session.routes) ? session.routes : [],
    images: Array.isArray(session.images) ? session.images : [],
    notes: (session.notes || '').trim(),
    createdAt: Date.now()
  };
  const idx = list.findIndex((x) => x.id === item.id);
  if (idx >= 0) {
    list[idx] = item;
  } else {
    list.unshift(item);
  }
  map[dateStr] = list;
  wx.setStorageSync(KEYS.CALENDAR_LOGS, map);
  rememberGym(item.gym);
  return item;
}

function deleteLogByDate(dateStr, id) {
  const map = getAllCalendarLogs();
  const list = (map[dateStr] || []).filter((x) => x.id !== id);
  if (list.length > 0) map[dateStr] = list;
  else delete map[dateStr];
  wx.setStorageSync(KEYS.CALENDAR_LOGS, map);
}

// --- Calendar Plans (Map: { 'YYYY-MM-DD': [planObj, ...] }) ---
function getAllCalendarPlans() {
  return wx.getStorageSync(KEYS.CALENDAR_PLANS) || {};
}

function getPlansByDate(dateStr) {
  const map = getAllCalendarPlans();
  return map[dateStr] || [];
}

function savePlanForDate(dateStr, plan) {
  const map = getAllCalendarPlans();
  const list = map[dateStr] || [];
  const item = {
    id: plan.id || `cp_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
    date: dateStr,
    gym: (plan.gym || '').trim() || '待定岩馆',
    timeSlot: (plan.timeSlot || '').trim() || '时间待定',
    goal: (plan.goal || '').trim(),
    fromFriend: plan.fromFriend || '',
    createdAt: Date.now()
  };
  list.unshift(item);
  map[dateStr] = list;
  wx.setStorageSync(KEYS.CALENDAR_PLANS, map);
  if (item.gym && item.gym !== '待定岩馆') {
    rememberGym(item.gym);
  }
  return item;
}

function deletePlanByDate(dateStr, id) {
  const map = getAllCalendarPlans();
  const list = (map[dateStr] || []).filter((x) => x.id !== id);
  if (list.length > 0) map[dateStr] = list;
  else delete map[dateStr];
  wx.setStorageSync(KEYS.CALENDAR_PLANS, map);
}

// --- Recent Gyms ---
function getRecentGyms() {
  return wx.getStorageSync(KEYS.RECENT_GYMS) || [];
}

function rememberGym(gymName) {
  const name = (gymName || '').trim();
  if (!name || name === '未命名岩馆' || name === '待定岩馆') return;
  let gyms = getRecentGyms().filter((g) => g !== name);
  gyms.unshift(name);
  if (gyms.length > 10) gyms = gyms.slice(0, 10);
  wx.setStorageSync(KEYS.RECENT_GYMS, gyms);
}

// --- Overall Career Stats ---
function getCareerStats() {
  const logsMap = getAllCalendarLogs();
  const tests = getHangTests();
  const dates = Object.keys(logsMap);
  const gymSet = new Set();
  let totalRoutes = 0;

  dates.forEach((d) => {
    (logsMap[d] || []).forEach((s) => {
      if (s.gym) gymSet.add(s.gym);
      totalRoutes += (s.routes || []).length;
    });
  });

  const bestHang = tests.reduce((max, t) => Math.max(max, Number(t.durationSec) || 0), 0);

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

function clearAllData() {
  wx.clearStorageSync();
  initDefaults();
}

module.exports = {
  BOULDER_GRADES,
  ROUTE_GRADES,
  HOLD_COLORS,
  GRIP_TYPES,
  LOAD_OPTIONS,
  ROUTE_STATUSES,
  formatDate,
  calcApeIndex,
  initDefaults,
  getProfile,
  saveProfile,
  getHangTests,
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
  getRecentGyms,
  getCareerStats,
  exportAllData,
  clearAllData
};
