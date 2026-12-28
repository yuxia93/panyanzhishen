// 云函数入口文件：负责集合初始化、岩圈专属 ID 生成/搜索、关注关系、只读岩友主页及文本内容安全检测
const cloud = require('wx-server-sdk');
const crypto = require('crypto');
const https = require('https');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });

const COLLECTIONS = [
  'pyzs_profiles',
  'pyzs_hang_tests',
  'pyzs_calendar_logs',
  'pyzs_calendar_plans',
  'pyzs_follows',
  'pyzs_saved_routes',
  'pyzs_stickers',
  'pyzs_gym_routes',
  'pyzs_gym_admins',
  'pyzs_friends',
  'pyzs_messages'
];

const MAX_FOLLOWING = 10;
const MAX_SAVED_ROUTES = 100;
const PRESET_GYMS = ['岩舞者', '菁英', 'MCC', '猫王', '在野', '岩趣'];
const VALID_HOLD_COLORS = ['白色', '黄色', '绿色', '蓝色', '红色', '黑色', '紫色', '粉色', '橙色'];
const VALID_BOULDER_GRADES = [
  'V0', 'V1', 'V2', 'V3', 'V4', 'V5', 'V6',
  'V7', 'V8', 'V9', 'V10', 'V11', 'V12', 'V13', 'V14'
];
const DEFAULT_TAPE_GRADE_MAP = {
  白色: 'V0',
  橙色: 'V1',
  黄色: 'V2',
  绿色: 'V3',
  蓝色: 'V4',
  红色: 'V5',
  黑色: 'V6',
  紫色: 'V7'
};
const GYM_TAPE_GRADE_MAPS = {
  岩舞者: DEFAULT_TAPE_GRADE_MAP,
  菁英: {
    橙色: 'V1',
    黄色: 'V3',
    绿色: 'V4',
    蓝色: 'V6'
  },
  MCC: DEFAULT_TAPE_GRADE_MAP,
  猫王: DEFAULT_TAPE_GRADE_MAP,
  在野: DEFAULT_TAPE_GRADE_MAP,
  岩趣: DEFAULT_TAPE_GRADE_MAP
};

function getGymTapeGradeMapServer(gym) {
  const key = String(gym || '').trim();
  return GYM_TAPE_GRADE_MAPS[key] || DEFAULT_TAPE_GRADE_MAP;
}

function normalizeColorName(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  for (let i = 0; i < VALID_HOLD_COLORS.length; i += 1) {
    const c = VALID_HOLD_COLORS[i];
    if (s === c || s.includes(c.slice(0, 1))) return c;
  }
  const lower = s.toLowerCase();
  if (lower.includes('white')) return '白色';
  if (lower.includes('yellow')) return '黄色';
  if (lower.includes('green')) return '绿色';
  if (lower.includes('blue')) return '蓝色';
  if (lower.includes('red')) return '红色';
  if (lower.includes('black')) return '黑色';
  if (lower.includes('purple') || lower.includes('violet')) return '紫色';
  if (lower.includes('pink')) return '粉色';
  if (lower.includes('orange')) return '橙色';
  return '';
}

function normalizeBoulderGrade(raw) {
  const m = /v\s*(\d{1,2})/i.exec(String(raw || ''));
  if (!m) return '';
  const g = `V${Number(m[1])}`;
  return VALID_BOULDER_GRADES.includes(g) ? g : '';
}

function postJsonHttps(urlStr, headers, bodyObj, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const payload = Buffer.from(JSON.stringify(bodyObj), 'utf8');
    const req = https.request(
      {
        hostname: u.hostname,
        port: u.port || 443,
        path: u.pathname + u.search,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': payload.length,
          ...headers
        },
        timeout: timeoutMs
      },
      (res) => {
        const chunks = [];
        res.on('data', (d) => chunks.push(d));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode < 200 || res.statusCode >= 300) {
            reject(new Error(`HTTP ${res.statusCode}: ${text.slice(0, 200)}`));
            return;
          }
          try {
            resolve(JSON.parse(text));
          } catch (e) {
            reject(new Error(`Invalid JSON response: ${text.slice(0, 200)}`));
          }
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error('视觉识别请求超时'));
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

async function getVisionConfig(myOpenid) {
  const db = cloud.database();
  const approvedGyms = await getUserApprovedGyms(db, myOpenid);
  if (!approvedGyms || approvedGyms.length === 0) {
    return { code: 403, message: '仅认证岩馆管理员可使用自动识图' };
  }
  const apiKey = String(process.env.DASHSCOPE_API_KEY || '').trim();
  if (!apiKey) {
    return { code: 0, enabled: false, reason: '未配置视觉模型密钥' };
  }
  return {
    code: 0,
    enabled: true,
    apiKey,
    endpoint: String(
      process.env.DASHSCOPE_BASE_URL || 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions'
    ).trim(),
    model: String(process.env.DASHSCOPE_VL_MODEL || 'qwen3-vl-plus').trim()
  };
}

async function recognizeRouteImage(myOpenid, fileID, gym = '', routeType = 'boulder', passedImageUrl = '') {
  const fid = String(fileID || '').trim();
  const directUrl = String(passedImageUrl || '').trim();
  if (!fid && !directUrl) {
    return { code: 0, recognized: false, colorName: '', tapeColor: '', grade: '', reason: '缺少图片' };
  }

  const apiKey = String(process.env.DASHSCOPE_API_KEY || '').trim();
  if (!apiKey) {
    return { code: 0, recognized: false, colorName: '', tapeColor: '', grade: '', reason: '未配置视觉模型密钥' };
  }

  // 优先级 1：直接使用前端 wx.cloud.getTempFileURL 换好的公网 HTTPS 临时链接（绕开服务端 PostgreSQL 环境限制）
  let imageUrl = /^https:\/\//i.test(directUrl) ? directUrl : '';

  // 优先级 2：若未传 HTTPS 链接且是 cloud://，尝试服务端 getTempFileURL
  if (!imageUrl && fid.startsWith('cloud://')) {
    try {
      const urlRes = await cloud.getTempFileURL({ fileList: [fid] });
      const item = urlRes && Array.isArray(urlRes.fileList) ? urlRes.fileList[0] : null;
      if (item && item.tempFileURL) {
        imageUrl = item.tempFileURL;
      }
    } catch (e) {
      console.warn('[dbOps] recognizeRouteImage getTempFileURL fallback to downloadFile:', e && e.message ? e.message : e);
    }
  }

  // 优先级 3：兜底通过云端内网 downloadFile 转 base64 data URL 传给千问 VL
  if (!imageUrl && fid.startsWith('cloud://')) {
    try {
      const dlRes = await cloud.downloadFile({ fileID: fid });
      if (dlRes && dlRes.fileContent && dlRes.fileContent.length > 0) {
        const mime = /\.png(\?.*)?$/i.test(fid) ? 'image/png' : /\.webp(\?.*)?$/i.test(fid) ? 'image/webp' : 'image/jpeg';
        imageUrl = `data:${mime};base64,${dlRes.fileContent.toString('base64')}`;
      }
    } catch (e) {
      console.warn('[dbOps] recognizeRouteImage downloadFile failed:', e && e.message ? e.message : e);
    }
  }

  if (!imageUrl && /^https?:\/\//i.test(fid)) {
    imageUrl = fid;
  }

  if (!imageUrl) {
    return { code: 0, recognized: false, colorName: '', tapeColor: '', grade: '', reason: '无法读取云存储图片，请检查云函数权限' };
  }

  const tapeMap = getGymTapeGradeMapServer(gym);
  const tapeColors = Object.keys(tapeMap);
  const tapeDesc = tapeColors.map((c) => `${c}=${tapeMap[c]}`).join('、');
  const isBoulder = routeType !== 'lead';

  const promptText = [
    '你是室内攀岩线路图像识别助手。请仔细观察这张攀岩线路照片并提取以下信息：',
    '1. holdColor（岩点颜色）：如果图片中有用彩色画笔或高亮线条圈出来的岩点，请只识别「被圈出来的岩点本身」的颜色（注意不要把用来画圈的荧光绿/亮色描边线条当成岩点颜色！）；如果画面没有画圈，则识别画面主体线路的岩点颜色。必须从以下 9 个值中选最接近的一个：白色、黄色、绿色、蓝色、红色、黑色、紫色、粉色、橙色；看不清则返回空字符串 ""。',
    isBoulder
      ? `2. tapeColor（起步贴条颜色）：寻找最低处起步岩点附近贴在岩壁上的 V 字胶带或难度贴条颜色。当前岩馆「${gym || '默认'}」的贴条颜色与难度对应为：${tapeDesc}。请优先从 [${tapeColors.join('、')}] 中选出最匹配的一项；若没有明显贴条或看不清请返回 ""。`
      : '2. tapeColor：非抱石线路，直接返回 ""。',
    isBoulder
      ? '3. printedGrade（贴条印刷难度）：如果贴条或标牌上清晰印着抱石难度文字（如 V1、V3、V4、V6），请填写对应 V 级，否则返回 ""。'
      : '3. printedGrade：返回 ""。',
    '请严格只输出一行合法 JSON，不要包含任何解释文字或 markdown 代码块：',
    '{"holdColor":"","tapeColor":"","printedGrade":"","confidence":0.85}'
  ].join('\n');

  const envModel = String(process.env.DASHSCOPE_VL_MODEL || '').trim();
  const candidateModels = Array.from(
    new Set(
      [envModel, 'qwen3-vl-plus', 'qwen3-vl-flash', 'qwen-vl-max', 'qwen2.5-vl-72b-instruct'].filter(Boolean)
    )
  );
  const endpoint = String(
    process.env.DASHSCOPE_BASE_URL || 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions'
  ).trim();

  try {
    let resp = null;
    let lastErr = null;
    for (let mi = 0; mi < candidateModels.length; mi += 1) {
      const model = candidateModels[mi];
      try {
        resp = await postJsonHttps(
          endpoint,
          { Authorization: `Bearer ${apiKey}` },
          {
            model,
            temperature: 0.1,
            max_tokens: 180,
            messages: [
              {
                role: 'user',
                content: [
                  { type: 'image_url', image_url: { url: imageUrl } },
                  { type: 'text', text: promptText }
                ]
              }
            ]
          },
          15000
        );
        lastErr = null;
        break;
      } catch (e) {
        lastErr = e;
        const msg = String((e && e.message) || '');
        // 仅当 404 model_not_found 时自动回退尝试下一个候选视觉模型
        if (msg.includes('HTTP 404') || msg.includes('model_not_found')) {
          console.warn(`[dbOps] recognizeRouteImage model ${model} not found, trying fallback...`);
          continue;
        }
        throw e;
      }
    }
    if (!resp && lastErr) {
      throw lastErr;
    }

    const rawContent =
      resp &&
      resp.choices &&
      resp.choices[0] &&
      resp.choices[0].message &&
      resp.choices[0].message.content;
    const text = Array.isArray(rawContent)
      ? rawContent.map((p) => (p && p.text) || '').join('')
      : String(rawContent || '');

    const cleaned = text.replace(/```json|```/gi, '').trim();
    const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
    if (!jsonMatch) {
      return { code: 0, recognized: false, colorName: '', tapeColor: '', grade: '', reason: '模型返回格式异常' };
    }
    const parsed = JSON.parse(jsonMatch[0]);
    const colorName = normalizeColorName(parsed.holdColor);
    const tapeColor = isBoulder ? normalizeColorName(parsed.tapeColor) : '';
    const mappedGrade = isBoulder && tapeColor && tapeMap[tapeColor] ? tapeMap[tapeColor] : '';
    const printedGrade = isBoulder ? normalizeBoulderGrade(parsed.printedGrade) : '';
    const grade = mappedGrade || printedGrade || '';
    const confidence = Number(parsed.confidence) || 0;

    return {
      code: 0,
      recognized: Boolean(colorName || grade),
      colorName,
      tapeColor: mappedGrade ? tapeColor : '',
      grade,
      confidence
    };
  } catch (err) {
    const errMsg = String((err && err.message) || err || '');
    console.warn('[dbOps] recognizeRouteImage failed:', errMsg);
    let reason = '识别超时或失败，已使用默认值';
    if (errMsg.includes('HTTP 401') || errMsg.includes('InvalidApiKey')) {
      reason = '千问 API Key 无效或未开通(401)';
    } else if (errMsg.includes('HTTP 403')) {
      reason = '千问模型无访问权限(403)';
    } else if (errMsg.includes('HTTP 404') || errMsg.includes('model_not_found')) {
      reason = '千问视觉模型不存在(404)，请检查 DASHSCOPE_VL_MODEL';
    } else if (errMsg.includes('HTTP 429')) {
      reason = '千问调用频率或额度受限(429)';
    } else if (errMsg.includes('超时')) {
      reason = '视觉识别请求超时';
    }
    return {
      code: 0,
      recognized: false,
      colorName: '',
      tapeColor: '',
      grade: '',
      reason
    };
  }
}
// 开发超级管理员 openid 白名单（可直接填入下方数组，或在云开发控制台配置环境变量 SUPER_ADMIN_OPENIDS，多个用英文逗号分隔）
const SUPER_ADMIN_OPENIDS = ['ohT9uxv0jKIN0nzTVKqqRfMj2Hd4'];

function getSuperAdminSet() {
  const envRaw = String(process.env.SUPER_ADMIN_OPENIDS || '');
  const fromEnv = envRaw.split(',').map((s) => s.trim()).filter(Boolean);
  return new Set([...SUPER_ADMIN_OPENIDS, ...fromEnv]);
}

function isSuperAdmin(openid) {
  if (!openid) return false;
  return getSuperAdminSet().has(String(openid).trim());
}
const STICKER_PAGE_CAPACITY = 20;
const STICKER_KEYS = [
  '01_hold', '02_chalkbag', '03_shoe', '04_carabiner', '05_quickdraw',
  '06_rope', '07_harness', '08_crashpad', '09_hangboard', '10_brush',
  '11_tape', '13_climber_boy', '14_climber_girl', '15_climber_hang',
  '16_ape_monkey', '17_flash_bolt', '18_trophy', '19_snow_peak',
  '20_boulder_rock', '21_pine_tree', '22_campfire',
  'c4_0.3', 'c4_0.4', 'c4_0.5', 'c4_0.75', 'c4_1', 'c4_2',
  'c4_3', 'c4_4', 'c4_5', 'c4_6', 'c4_7', 'c4_8'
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

function makeFriendPairKey(a, b) {
  return [a, b].sort().join('__');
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
    // 限制每人最多只能关注 10 位岩友
    const currentFollows = await fetchAllWhere(db, 'pyzs_follows', { followerOpenid: myOpenid });
    const uniqueTargets = new Set(currentFollows.map((d) => d && d.targetOpenid).filter(Boolean));
    if (uniqueTargets.size >= MAX_FOLLOWING) {
      return { code: 400, message: `最多只能关注 ${MAX_FOLLOWING} 位岩友` };
    }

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

// ================= 体验版兼容接口（好友关系 + 双方私密留言） =================
async function findFriendship(db, openidA, openidB) {
  await ensureCollection(db, 'pyzs_friends');
  const pairKey = makeFriendPairKey(openidA, openidB);
  const res = await db.collection('pyzs_friends').where({ pairKey }).limit(1).get();
  return (res && res.data && res.data[0]) || null;
}

async function listFriends(myOpenid) {
  const db = cloud.database();
  await ensureCollection(db, 'pyzs_friends');
  await ensureCollection(db, 'pyzs_messages');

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

  const friends = await Promise.all(
    friendships.map(async (f) => {
      const friendOpenid = f.userA === myOpenid ? f.userB : f.userA;
      const [profile, latestRes] = await Promise.all([
        getPublicProfileByOpenid(db, friendOpenid),
        db.collection('pyzs_messages')
          .where({ pairKey: f.pairKey })
          .orderBy('createdAt', 'desc')
          .limit(1)
          .get()
          .catch(() => ({ data: [] }))
      ]);

      const latest = latestRes && latestRes.data && latestRes.data[0];
      const safeLatest =
        latest && (latest.fromOpenid === myOpenid || latest.toOpenid === myOpenid)
          ? {
              content: latest.content || '',
              fromMe: latest.fromOpenid === myOpenid,
              createdAt: latest.createdAt || 0
            }
          : null;

      return {
        ...profile,
        since: f.createdAt || 0,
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
    getPublicProfileByOpenid(db, inviterId)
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

  const friend = await getPublicProfileByOpenid(db, inviterId);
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
  const pairKey = makeFriendPairKey(myOpenid, targetId);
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

  const pairKey = makeFriendPairKey(myOpenid, targetId);
  const [detailRes, msgDocs] = await Promise.all([
    getUserDetail(myOpenid, targetId),
    fetchAllWhere(db, 'pyzs_messages', { pairKey }, 'createdAt', 'desc').catch(() => [])
  ]);

  if (detailRes.code !== 0) return detailRes;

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
    profile: detailRes.profile,
    career: {
      climbDays: detailRes.career.climbDays || 0,
      gymCount: detailRes.career.gymCount || 0,
      totalRoutes: detailRes.career.totalRoutes || 0,
      bestHangStr: detailRes.career.bestHangStr || '--'
    },
    logsMap: detailRes.logsMap,
    plansMap: detailRes.plansMap,
    messages
  };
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

  const sec = await checkTextSecurity(myOpenid, text, 2);
  if (!sec.pass) {
    return { code: 422, message: sec.message };
  }

  await ensureCollection(db, 'pyzs_messages');

  const payload = {
    pairKey: makeFriendPairKey(myOpenid, targetId),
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
      profileMap[pid] = await getPublicProfileByOpenid(db, pid);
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

function generateRouteUid() {
  return `RT_${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
}

// ================= 线路星球（抱石/难度、唯一标识、创建人、完攀收集册、分享加入，上限 100 条） =================
function normalizeSavedRouteDoc(doc) {
  const routeType = doc.routeType === 'lead' ? 'lead' : 'boulder';
  const creatorNickname = doc.creatorNickname || doc.authorNickname || '攀岩岩友';
  const creatorAvatar = doc.creatorAvatar || doc.authorAvatar || '/images/default-avatar.png';
  const creatorOpenid = doc.creatorOpenid || doc.authorOpenid || doc._openid || '';
  // 兼容旧数据：早期把创建时的线路说明存在了 notes 字段中
  const hasExplicitDesc = typeof doc.routeDesc === 'string';
  const routeDesc = hasExplicitDesc ? doc.routeDesc : (doc.notes || '');
  const notes = hasExplicitDesc ? (doc.notes || '') : '';
  return {
    id: doc._id,
    routeUid: doc.routeUid || doc._id,
    routeType,
    routeTypeLabel: routeType === 'lead' ? '难度' : '抱石',
    creatorOpenid,
    creatorNickname,
    creatorAvatar,
    authorOpenid: creatorOpenid,
    authorNickname: creatorNickname,
    authorAvatar: creatorAvatar,
    gym: doc.gym || '未命名岩馆',
    grade: doc.grade || '',
    colorName: doc.colorName || '',
    colorHex: doc.colorHex || '#14B8A6',
    colorBorder: doc.colorBorder || '#0D9488',
    status: doc.status || '',
    images: Array.isArray(doc.images) ? doc.images.slice(0, 6) : [],
    routeDesc,
    notes,
    isGymCertified: Boolean(doc.isGymCertified),
    gymLatestGrade: doc.gymLatestGrade || '',
    gymLatestRouteType: doc.gymLatestRouteType || '',
    date: doc.date || '',
    completed: Boolean(doc.completed),
    completedAt: doc.completedAt || 0,
    createdAt: doc.createdAt || 0
  };
}

async function saveRouteCard(myOpenid, rawRoute = {}) {
  const routeType = rawRoute.routeType === 'lead' ? 'lead' : 'boulder';
  const gym = String(rawRoute.gym || '').trim() || '未命名岩馆';
  const grade = String(rawRoute.grade || '').trim();
  const colorName = String(rawRoute.colorName || '').trim();
  const colorHex = String(rawRoute.colorHex || '#14B8A6').trim();
  const colorBorder = String(rawRoute.colorBorder || '#0D9488').trim();
  const status = String(rawRoute.status || '').trim();
  const fromSharedRouteId = String(rawRoute.fromSharedRouteId || '').trim();
  const isJoiningShared = Boolean(fromSharedRouteId || rawRoute.preserveCreator);
  // 创建人填写的只读「线路说明/Beta」
  let routeDesc = String(
    typeof rawRoute.routeDesc === 'string'
      ? rawRoute.routeDesc
      : (rawRoute.notes || '')
  ).trim().slice(0, 240);
  // 当前拥有者自己的可编辑攀爬笔记（新建/通过分享加入时默认留空）
  const notes = isJoiningShared
    ? ''
    : (typeof rawRoute.routeDesc === 'string' ? String(rawRoute.notes || '').trim().slice(0, 240) : '');
  const date = String(rawRoute.date || getBeijingTodayStr()).trim();
  const completed = Boolean(rawRoute.completed);
  const images = Array.isArray(rawRoute.images)
    ? rawRoute.images.filter((u) => typeof u === 'string' && u.trim()).slice(0, 6)
    : [];

  if (!grade && !colorName) {
    return { code: 400, message: '缺少线路颜色或难度信息' };
  }

  const sec = await checkTextSecurity(myOpenid, `${gym} ${routeDesc} ${notes}`, 4);
  if (!sec.pass) {
    return { code: 422, message: sec.message };
  }

  const db = cloud.database();
  await ensureCollection(db, 'pyzs_saved_routes');

  const existing = await fetchAllWhere(db, 'pyzs_saved_routes', { _openid: myOpenid });
  if (existing.length >= MAX_SAVED_ROUTES) {
    return { code: 400, message: `最多只能保存 ${MAX_SAVED_ROUTES} 条线路，请先删除旧线路` };
  }

  // 若通过分享链接加入，优先从源线路保留原始创建人信息、只读线路说明与全局唯一 routeUid
  const myProfile = await getRawProfileDoc(db, myOpenid);
  let creatorOpenid = myOpenid;
  let creatorNickname = (myProfile && myProfile.nickname) || '攀岩岩友';
  let creatorAvatar = (myProfile && myProfile.avatarUrl) || '/images/default-avatar.png';
  let routeUid = '';
  let isGymCertified = false;

  if (fromSharedRouteId) {
    try {
      const originRes = await db.collection('pyzs_saved_routes').doc(fromSharedRouteId).get();
      const originDoc = originRes && originRes.data;
      if (originDoc) {
        routeUid = originDoc.routeUid || originDoc._id;
        creatorOpenid = originDoc.creatorOpenid || originDoc.authorOpenid || originDoc._openid || creatorOpenid;
        creatorNickname = originDoc.creatorNickname || originDoc.authorNickname || creatorNickname;
        creatorAvatar = originDoc.creatorAvatar || originDoc.authorAvatar || creatorAvatar;
        routeDesc = typeof originDoc.routeDesc === 'string' ? originDoc.routeDesc : (originDoc.notes || routeDesc);
        isGymCertified = Boolean(originDoc.isGymCertified);
      }
    } catch (e) {
      if (rawRoute.routeUid) {
        routeUid = String(rawRoute.routeUid).trim().slice(0, 48);
      }
      if (rawRoute.creatorNickname) {
        creatorNickname = String(rawRoute.creatorNickname).trim().slice(0, 32) || creatorNickname;
      }
      if (rawRoute.creatorAvatar) {
        creatorAvatar = String(rawRoute.creatorAvatar).trim() || creatorAvatar;
      }
    }
  } else if (rawRoute.preserveCreator && rawRoute.creatorNickname) {
    if (rawRoute.routeUid) {
      routeUid = String(rawRoute.routeUid).trim().slice(0, 48);
    }
    creatorNickname = String(rawRoute.creatorNickname).trim().slice(0, 32) || creatorNickname;
    if (rawRoute.creatorAvatar) {
      creatorAvatar = String(rawRoute.creatorAvatar).trim() || creatorAvatar;
    }
  }

  // 防重复加入同一条线路（按不可变 routeUid 判定）
  if (routeUid && existing.some((d) => (d.routeUid || d._id) === routeUid)) {
    return { code: 400, message: '这条线路已经在你的线路星球中了' };
  }

  if (!routeUid) {
    routeUid = generateRouteUid();
  }

  const now = Date.now();
  const payload = {
    _openid: myOpenid,
    routeUid,
    routeType,
    creatorOpenid,
    creatorNickname,
    creatorAvatar,
    authorOpenid: creatorOpenid,
    authorNickname: creatorNickname,
    authorAvatar: creatorAvatar,
    gym,
    grade,
    colorName,
    colorHex,
    colorBorder,
    status,
    images,
    routeDesc,
    notes,
    isGymCertified,
    date,
    completed,
    completedAt: completed ? now : 0,
    createdAt: now
  };

  const res = await db.collection('pyzs_saved_routes').add({ data: payload });
  return {
    code: 0,
    route: normalizeSavedRouteDoc({ _id: res._id, ...payload }),
    count: existing.length + 1,
    maxCount: MAX_SAVED_ROUTES
  };
}

async function listMyRoutes(myOpenid) {
  const db = cloud.database();
  await ensureCollection(db, 'pyzs_saved_routes');

  const docs = await fetchAllWhere(db, 'pyzs_saved_routes', { _openid: myOpenid }, 'createdAt', 'desc');
  return {
    code: 0,
    routes: docs.map(normalizeSavedRouteDoc),
    maxCount: MAX_SAVED_ROUTES
  };
}

async function updateSavedRouteStatus(myOpenid, routeId, completed) {
  const id = String(routeId || '').trim();
  if (!id) return { code: 400, message: '缺少线路 ID' };

  const db = cloud.database();
  await ensureCollection(db, 'pyzs_saved_routes');

  let doc = null;
  try {
    const res = await db.collection('pyzs_saved_routes').doc(id).get();
    doc = res && res.data;
  } catch (e) {
    return { code: 404, message: '线路不存在' };
  }

  if (!doc || doc._openid !== myOpenid) {
    return { code: 403, message: '无权修改该线路状态' };
  }

  const isCompleted = Boolean(completed);
  const completedAt = isCompleted ? Date.now() : 0;
  await db.collection('pyzs_saved_routes').doc(id).update({
    data: {
      completed: isCompleted,
      completedAt
    }
  });

  // 完攀一条唯一线路（按不可变 routeUid 防刷）：50% 概率掉落 1 张贴纸
  let droppedSticker = null;
  let stickerBoard = null;
  if (isCompleted) {
    const routeUid = String(doc.routeUid || doc._id);
    const rollRes = await rollStickerDropForRoute(db, myOpenid, routeUid);
    droppedSticker = rollRes.droppedSticker;
    stickerBoard = rollRes.stickerBoard;
  }

  return {
    code: 0,
    route: normalizeSavedRouteDoc({
      ...doc,
      completed: isCompleted,
      completedAt
    }),
    droppedSticker,
    stickerBoard
  };
}

async function updateSavedRouteNotes(myOpenid, routeId, rawNotes) {
  const id = String(routeId || '').trim();
  if (!id) return { code: 400, message: '缺少线路 ID' };

  const notes = String(rawNotes || '').trim().slice(0, 240);
  const sec = await checkTextSecurity(myOpenid, notes, 4);
  if (!sec.pass) {
    return { code: 422, message: sec.message };
  }

  const db = cloud.database();
  await ensureCollection(db, 'pyzs_saved_routes');

  let doc = null;
  try {
    const res = await db.collection('pyzs_saved_routes').doc(id).get();
    doc = res && res.data;
  } catch (e) {
    return { code: 404, message: '线路不存在' };
  }

  if (!doc || doc._openid !== myOpenid) {
    return { code: 403, message: '无权修改该线路笔记' };
  }

  // 保护旧记录的只读线路说明不被个人笔记覆盖
  const preservedRouteDesc = typeof doc.routeDesc === 'string' ? doc.routeDesc : (doc.notes || '');
  await db.collection('pyzs_saved_routes').doc(id).update({
    data: {
      routeDesc: preservedRouteDesc,
      notes
    }
  });

  return {
    code: 0,
    route: normalizeSavedRouteDoc({
      ...doc,
      routeDesc: preservedRouteDesc,
      notes
    })
  };
}

// ================= 贴纸系统（单用户轻量文档 pyzs_stickers，50% 掉落 + 按 routeUid 防刷 + 分页随机贴纸板） =================
function sanitizeUnplacedMap(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  Object.keys(raw).forEach((k) => {
    if (!STICKER_KEYS.includes(k)) return;
    const n = Math.floor(Number(raw[k]) || 0);
    if (n > 0) out[k] = n;
  });
  return out;
}

function formatStickerBoard(doc) {
  const unplaced = sanitizeUnplacedMap(doc && doc.unplaced);
  const unplacedTotal = Object.values(unplaced).reduce((s, n) => s + n, 0);
  const placed = Array.isArray(doc && doc.placed)
    ? doc.placed.filter((item) => item && STICKER_KEYS.includes(item.k))
    : [];
  return {
    unplaced,
    unplacedTotal,
    placed,
    pageCapacity: STICKER_PAGE_CAPACITY
  };
}

async function getOrInitStickerDoc(db, myOpenid) {
  await ensureCollection(db, 'pyzs_stickers');
  try {
    const res = await db.collection('pyzs_stickers').doc(myOpenid).get();
    if (res && res.data) {
      return {
        _openid: myOpenid,
        unplaced: sanitizeUnplacedMap(res.data.unplaced),
        placed: Array.isArray(res.data.placed) ? res.data.placed : [],
        rolledRouteUids: Array.isArray(res.data.rolledRouteUids) ? res.data.rolledRouteUids : [],
        updatedAt: res.data.updatedAt || 0
      };
    }
  } catch (e) {
    // 文档尚不存在
  }
  return {
    _openid: myOpenid,
    unplaced: {},
    placed: [],
    rolledRouteUids: [],
    updatedAt: 0
  };
}

async function saveStickerDoc(db, myOpenid, doc) {
  await ensureCollection(db, 'pyzs_stickers');
  const payload = {
    _openid: myOpenid,
    unplaced: sanitizeUnplacedMap(doc.unplaced),
    placed: Array.isArray(doc.placed) ? doc.placed : [],
    rolledRouteUids: Array.isArray(doc.rolledRouteUids) ? doc.rolledRouteUids : [],
    updatedAt: Date.now()
  };
  await db.collection('pyzs_stickers').doc(myOpenid).set({ data: payload });
  return payload;
}

async function rollStickerDropForRoute(db, myOpenid, routeUid) {
  const stickerDoc = await getOrInitStickerDoc(db, myOpenid);
  const uid = String(routeUid || '').trim();
  if (!uid || stickerDoc.rolledRouteUids.includes(uid)) {
    return {
      droppedSticker: null,
      stickerBoard: formatStickerBoard(stickerDoc)
    };
  }

  // 无论是否掉落均记录该唯一线路已判定，防止删除重加或反复切换刷贴纸
  const nextRolled = [...stickerDoc.rolledRouteUids, uid];
  const nextUnplaced = { ...stickerDoc.unplaced };
  let droppedSticker = null;

  // 50% 概率掉落 1 张贴纸
  if (crypto.randomInt(0, 2) === 1) {
    const key = STICKER_KEYS[crypto.randomInt(0, STICKER_KEYS.length)];
    nextUnplaced[key] = (nextUnplaced[key] || 0) + 1;
    droppedSticker = { key };
  }

  const saved = await saveStickerDoc(db, myOpenid, {
    ...stickerDoc,
    unplaced: nextUnplaced,
    rolledRouteUids: nextRolled
  });

  return {
    droppedSticker,
    stickerBoard: formatStickerBoard(saved)
  };
}

async function getStickerBoard(myOpenid) {
  const db = cloud.database();
  const doc = await getOrInitStickerDoc(db, myOpenid);
  return {
    code: 0,
    stickerBoard: formatStickerBoard(doc)
  };
}

async function placeSticker(myOpenid, stickerKey, pageIndex) {
  const key = String(stickerKey || '').trim();
  const page = Math.max(0, Math.min(49, Math.floor(Number(pageIndex) || 0)));

  if (!STICKER_KEYS.includes(key)) {
    return { code: 400, message: '无效的贴纸类型' };
  }

  const db = cloud.database();
  const doc = await getOrInitStickerDoc(db, myOpenid);
  const owned = Number(doc.unplaced[key]) || 0;
  if (owned <= 0) {
    return { code: 400, message: '暂无该待贴贴纸' };
  }

  const usedSlots = new Set();
  doc.placed.forEach((item) => {
    if (item && Number(item.p) === page) {
      usedSlots.add(Number(item.s));
    }
  });

  if (usedSlots.size >= STICKER_PAGE_CAPACITY) {
    return {
      code: 400,
      message: `本页已贴满（${STICKER_PAGE_CAPACITY}/${STICKER_PAGE_CAPACITY}），请先翻页再贴`
    };
  }

  const emptySlots = [];
  for (let s = 0; s < STICKER_PAGE_CAPACITY; s += 1) {
    if (!usedSlots.has(s)) emptySlots.push(s);
  }
  const slot = emptySlots[crypto.randomInt(0, emptySlots.length)];
  const dx = crypto.randomInt(-14, 15);
  const dy = crypto.randomInt(-16, 17);
  const rot = crypto.randomInt(-14, 15);

  const placedItem = {
    id: `st_${crypto.randomBytes(4).toString('hex')}`,
    k: key,
    p: page,
    s: slot,
    x: dx,
    y: dy,
    r: rot,
    t: Date.now()
  };

  const nextUnplaced = { ...doc.unplaced };
  if (owned <= 1) {
    delete nextUnplaced[key];
  } else {
    nextUnplaced[key] = owned - 1;
  }

  const saved = await saveStickerDoc(db, myOpenid, {
    ...doc,
    unplaced: nextUnplaced,
    placed: [...doc.placed, placedItem]
  });

  return {
    code: 0,
    placedItem,
    stickerBoard: formatStickerBoard(saved)
  };
}

// ================= 岩馆认证线路库 & 岩馆管理员申请 / 超管审核 =================
function makeGymAdminDocId(openid, gym) {
  return `${openid}__${gym}`;
}

async function getUserApprovedGyms(db, myOpenid) {
  await ensureCollection(db, 'pyzs_gym_admins');
  const docs = await fetchAllWhere(db, 'pyzs_gym_admins', { openid: myOpenid, status: 'approved' });
  const set = new Set();
  docs.forEach((d) => {
    if (d && PRESET_GYMS.includes(d.gym)) set.add(d.gym);
  });
  return PRESET_GYMS.filter((g) => set.has(g));
}

function normalizeGymRouteDoc(doc, joinedUidSet = null) {
  const routeType = doc.routeType === 'lead' ? 'lead' : 'boulder';
  const uid = doc.routeUid || doc._id;
  return {
    id: doc._id,
    routeUid: uid,
    routeType,
    routeTypeLabel: routeType === 'lead' ? '难度' : '抱石',
    gym: doc.gym || '',
    grade: doc.grade || '',
    colorName: doc.colorName || '',
    colorHex: doc.colorHex || '#14B8A6',
    colorBorder: doc.colorBorder || '#0D9488',
    images: Array.isArray(doc.images) ? doc.images.slice(0, 6) : [],
    routeDesc: doc.routeDesc || '',
    isGymCertified: true,
    creatorOpenid: doc.creatorOpenid || doc._openid || '',
    creatorNickname: doc.creatorNickname || '岩馆管理员',
    creatorAvatar: doc.creatorAvatar || '/images/default-avatar.png',
    date: doc.date || '',
    createdAt: doc.createdAt || 0,
    joined: Boolean(joinedUidSet && joinedUidSet.has(uid))
  };
}

async function getGymAdminStatus(myOpenid) {
  const db = cloud.database();
  await ensureCollection(db, 'pyzs_gym_admins');
  const superAdmin = isSuperAdmin(myOpenid);

  const myDocs = await fetchAllWhere(db, 'pyzs_gym_admins', { openid: myOpenid }, 'updatedAt', 'desc');
  const myApplications = myDocs
    .filter((d) => d && PRESET_GYMS.includes(d.gym))
    .map((d) => ({
      id: d._id,
      gym: d.gym,
      reason: d.applyReason || '',
      status: d.status || 'pending',
      createdAt: d.createdAt || 0,
      updatedAt: d.updatedAt || 0
    }));

  const approvedGyms = PRESET_GYMS.filter((g) => myApplications.some((a) => a.gym === g && a.status === 'approved'));

  let pendingCountForSuperAdmin = 0;
  if (superAdmin) {
    const pendingDocs = await fetchAllWhere(db, 'pyzs_gym_admins', { status: 'pending' });
    pendingCountForSuperAdmin = pendingDocs.length;
  }

  return {
    code: 0,
    myOpenid,
    isSuperAdmin: superAdmin,
    approvedGyms,
    myApplications,
    pendingCountForSuperAdmin
  };
}

async function applyGymAdmin(myOpenid, rawGym, rawReason) {
  const gym = String(rawGym || '').trim();
  const reason = String(rawReason || '').trim().slice(0, 160);

  if (!PRESET_GYMS.includes(gym)) {
    return { code: 400, message: '请选择有效的默认岩馆' };
  }
  if (!reason) {
    return { code: 400, message: '请填写申请说明（如身份/联系方式）' };
  }

  const sec = await checkTextSecurity(myOpenid, reason, 2);
  if (!sec.pass) {
    return { code: 422, message: sec.message };
  }

  const db = cloud.database();
  await ensureCollection(db, 'pyzs_gym_admins');

  const docId = makeGymAdminDocId(myOpenid, gym);
  let existing = null;
  try {
    const res = await db.collection('pyzs_gym_admins').doc(docId).get();
    existing = res && res.data;
  } catch (e) {
    existing = null;
  }

  if (existing && existing.status === 'approved') {
    return { code: 400, message: `你已是「${gym}」的岩馆管理员` };
  }

  const myProfile = await getRawProfileDoc(db, myOpenid);
  const now = Date.now();
  const payload = {
    _openid: myOpenid,
    openid: myOpenid,
    nickname: (myProfile && myProfile.nickname) || '攀岩岩友',
    avatarUrl: (myProfile && myProfile.avatarUrl) || '/images/default-avatar.png',
    gym,
    applyReason: reason,
    status: 'pending',
    createdAt: (existing && existing.createdAt) || now,
    updatedAt: now
  };

  await db.collection('pyzs_gym_admins').doc(docId).set({ data: payload });
  return {
    code: 0,
    application: {
      id: docId,
      gym,
      reason,
      status: 'pending',
      createdAt: payload.createdAt,
      updatedAt: now
    }
  };
}

async function listGymAdminApplications(myOpenid) {
  if (!isSuperAdmin(myOpenid)) {
    return { code: 403, message: '仅开发管理员可查看审核列表' };
  }

  const db = cloud.database();
  await ensureCollection(db, 'pyzs_gym_admins');
  const docs = await fetchAllWhere(db, 'pyzs_gym_admins', {}, 'updatedAt', 'desc');
  const orderWeight = { pending: 0, approved: 1, rejected: 2 };
  const applications = docs
    .filter((d) => d && d.gym)
    .sort((a, b) => {
      const wa = orderWeight[a.status] !== undefined ? orderWeight[a.status] : 9;
      const wb = orderWeight[b.status] !== undefined ? orderWeight[b.status] : 9;
      if (wa !== wb) return wa - wb;
      return (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0);
    })
    .map((d) => ({
      id: d._id,
      openid: d.openid || d._openid || '',
      nickname: d.nickname || '攀岩岩友',
      avatarUrl: d.avatarUrl || '/images/default-avatar.png',
      gym: d.gym,
      reason: d.applyReason || '',
      status: d.status || 'pending',
      createdAt: d.createdAt || 0,
      updatedAt: d.updatedAt || 0
    }));

  return {
    code: 0,
    applications
  };
}

async function reviewGymAdminApplication(myOpenid, appId, decision) {
  if (!isSuperAdmin(myOpenid)) {
    return { code: 403, message: '仅开发管理员可执行审核操作' };
  }

  const id = String(appId || '').trim();
  if (!id) return { code: 400, message: '缺少申请 ID' };
  const nextStatus = decision === 'approved' ? 'approved' : 'rejected';

  const db = cloud.database();
  await ensureCollection(db, 'pyzs_gym_admins');

  let doc = null;
  try {
    const res = await db.collection('pyzs_gym_admins').doc(id).get();
    doc = res && res.data;
  } catch (e) {
    return { code: 404, message: '申请记录不存在' };
  }
  if (!doc) return { code: 404, message: '申请记录不存在' };

  const now = Date.now();
  await db.collection('pyzs_gym_admins').doc(id).update({
    data: {
      status: nextStatus,
      reviewedBy: myOpenid,
      reviewedAt: now,
      updatedAt: now
    }
  });

  return {
    code: 0,
    id,
    status: nextStatus
  };
}

async function listGymRoutes(myOpenid, rawGym) {
  const gym = String(rawGym || '').trim();
  if (gym && !PRESET_GYMS.includes(gym)) {
    return { code: 400, message: '不支持的岩馆' };
  }

  const db = cloud.database();
  await ensureCollection(db, 'pyzs_gym_routes');
  await ensureCollection(db, 'pyzs_saved_routes');

  const whereCond = gym ? { gym, active: true } : { active: true };
  const [gymDocs, mySavedDocs, approvedGyms] = await Promise.all([
    fetchAllWhere(db, 'pyzs_gym_routes', whereCond, 'createdAt', 'desc'),
    fetchAllWhere(db, 'pyzs_saved_routes', { _openid: myOpenid }),
    getUserApprovedGyms(db, myOpenid)
  ]);

  const joinedUidSet = new Set();
  mySavedDocs.forEach((d) => {
    if (d) joinedUidSet.add(d.routeUid || d._id);
  });

  return {
    code: 0,
    routes: gymDocs.map((d) => normalizeGymRouteDoc(d, joinedUidSet)),
    approvedGyms,
    isSuperAdmin: isSuperAdmin(myOpenid)
  };
}

async function addGymRoute(myOpenid, rawRoute = {}) {
  const gym = String(rawRoute.gym || '').trim();
  if (!PRESET_GYMS.includes(gym)) {
    return { code: 400, message: '仅支持默认岩馆发布认证线路' };
  }

  const db = cloud.database();
  const approvedGyms = await getUserApprovedGyms(db, myOpenid);
  if (!approvedGyms.includes(gym)) {
    return { code: 403, message: `仅「${gym}」认证管理员可添加线路` };
  }

  const routeType = rawRoute.routeType === 'lead' ? 'lead' : 'boulder';
  const grade = String(rawRoute.grade || '').trim();
  const colorName = String(rawRoute.colorName || '').trim();
  const colorHex = String(rawRoute.colorHex || '#14B8A6').trim();
  const colorBorder = String(rawRoute.colorBorder || '#0D9488').trim();
  const routeDesc = String(rawRoute.routeDesc || '').trim().slice(0, 240);
  const date = String(rawRoute.date || getBeijingTodayStr()).trim();
  const images = Array.isArray(rawRoute.images)
    ? rawRoute.images.filter((u) => typeof u === 'string' && u.trim()).slice(0, 6)
    : [];

  if (!grade && !colorName) {
    return { code: 400, message: '缺少线路颜色或难度信息' };
  }

  const sec = await checkTextSecurity(myOpenid, `${gym} ${routeDesc}`, 4);
  if (!sec.pass) {
    return { code: 422, message: sec.message };
  }

  await ensureCollection(db, 'pyzs_gym_routes');
  const myProfile = await getRawProfileDoc(db, myOpenid);
  const now = Date.now();
  const payload = {
    _openid: myOpenid,
    routeUid: generateRouteUid(),
    routeType,
    gym,
    grade,
    colorName,
    colorHex,
    colorBorder,
    images,
    routeDesc,
    isGymCertified: true,
    active: true,
    creatorOpenid: myOpenid,
    creatorNickname: (myProfile && myProfile.nickname) || `${gym}管理员`,
    creatorAvatar: (myProfile && myProfile.avatarUrl) || '/images/default-avatar.png',
    date,
    createdAt: now
  };

  const res = await db.collection('pyzs_gym_routes').add({ data: payload });
  return {
    code: 0,
    route: normalizeGymRouteDoc({ _id: res._id, ...payload }, null)
  };
}

async function updateGymRoute(myOpenid, gymRouteId, rawRoute = {}) {
  const id = String(gymRouteId || '').trim();
  if (!id) return { code: 400, message: '缺少线路 ID' };

  const db = cloud.database();
  await ensureCollection(db, 'pyzs_gym_routes');
  await ensureCollection(db, 'pyzs_saved_routes');

  let doc = null;
  try {
    const res = await db.collection('pyzs_gym_routes').doc(id).get();
    doc = res && res.data;
  } catch (e) {
    return { code: 404, message: '线路不存在' };
  }
  if (!doc) return { code: 404, message: '线路不存在' };
  if (doc.active === false) return { code: 400, message: '该线路已下架，无法编辑' };

  const approvedGyms = await getUserApprovedGyms(db, myOpenid);
  if (!approvedGyms.includes(doc.gym)) {
    return { code: 403, message: `仅「${doc.gym}」认证管理员可编辑线路` };
  }

  const routeType = rawRoute.routeType === 'lead' ? 'lead' : 'boulder';
  const grade = String(rawRoute.grade || '').trim();
  const colorName = String(rawRoute.colorName || '').trim();
  const colorHex = String(rawRoute.colorHex || '#14B8A6').trim();
  const colorBorder = String(rawRoute.colorBorder || '#0D9488').trim();
  const routeDesc = String(rawRoute.routeDesc || '').trim().slice(0, 240);
  const images = Array.isArray(rawRoute.images)
    ? rawRoute.images.filter((u) => typeof u === 'string' && u.trim()).slice(0, 6)
    : [];

  if (!grade && !colorName) {
    return { code: 400, message: '缺少线路颜色或难度信息' };
  }

  const sec = await checkTextSecurity(myOpenid, `${doc.gym} ${routeDesc}`, 4);
  if (!sec.pass) {
    return { code: 422, message: sec.message };
  }

  const oldImages = Array.isArray(doc.images) ? doc.images.slice() : [];
  const now = Date.now();
  const updateData = {
    routeType,
    grade,
    colorName,
    colorHex,
    colorBorder,
    images,
    routeDesc,
    updatedBy: myOpenid,
    updatedAt: now
  };

  await db.collection('pyzs_gym_routes').doc(id).update({ data: updateData });

  // 方案 A（分级同步）按 routeUid 同步已加入该线路的星球快照：
  // 1) 未完成记录：同步全部线路属性（含难度与类型），保留用户个人 notes
  // 2) 已完成记录：仅同步图片/颜色/说明，冻结原难度与类型以保护历史战绩与积分
  const routeUid = doc.routeUid || doc._id;
  let syncedUncompleted = 0;
  let syncedCompleted = 0;
  let syncSucceeded = false;
  try {
    const uncompletedRes = await db.collection('pyzs_saved_routes')
      .where({ routeUid, isGymCertified: true, completed: false })
      .update({
        data: {
          routeType,
          grade,
          colorName,
          colorHex,
          colorBorder,
          images,
          routeDesc,
          updatedAt: now
        }
      });
    syncedUncompleted = (uncompletedRes && uncompletedRes.stats && uncompletedRes.stats.updated) || 0;

    const completedRes = await db.collection('pyzs_saved_routes')
      .where({ routeUid, isGymCertified: true, completed: true })
      .update({
        data: {
          colorName,
          colorHex,
          colorBorder,
          images,
          routeDesc,
          gymLatestGrade: grade,
          gymLatestRouteType: routeType,
          updatedAt: now
        }
      });
    syncedCompleted = (completedRes && completedRes.stats && completedRes.stats.updated) || 0;
    syncSucceeded = true;
  } catch (e) {
    console.warn('[dbOps] updateGymRoute tiered sync failed:', e);
  }

  // 仅当全部快照同步完成后，安全清理被替换/移除的旧云存储图片
  if (syncSucceeded) {
    const removedCloudIds = oldImages.filter(
      (u) => typeof u === 'string' && u.startsWith('cloud://') && !images.includes(u)
    );
    if (removedCloudIds.length > 0) {
      try {
        await cloud.deleteFile({ fileList: removedCloudIds });
      } catch (e) {
        console.warn('[dbOps] updateGymRoute delete old images ignored:', e);
      }
    }
  }

  const mySaved = await fetchAllWhere(db, 'pyzs_saved_routes', { _openid: myOpenid, routeUid });
  const joinedUidSet = mySaved.length > 0 ? new Set([routeUid]) : null;
  const updatedDoc = { ...doc, ...updateData };

  return {
    code: 0,
    route: normalizeGymRouteDoc(updatedDoc, joinedUidSet),
    syncedUncompleted,
    syncedCompleted
  };
}

async function removeGymRoute(myOpenid, gymRouteId) {
  const id = String(gymRouteId || '').trim();
  if (!id) return { code: 400, message: '缺少线路 ID' };

  const db = cloud.database();
  await ensureCollection(db, 'pyzs_gym_routes');

  let doc = null;
  try {
    const res = await db.collection('pyzs_gym_routes').doc(id).get();
    doc = res && res.data;
  } catch (e) {
    return { code: 404, message: '线路不存在' };
  }
  if (!doc) return { code: 404, message: '线路不存在' };

  const approvedGyms = await getUserApprovedGyms(db, myOpenid);
  if (!approvedGyms.includes(doc.gym)) {
    return { code: 403, message: '仅该岩馆认证管理员可下架线路' };
  }

  // 软下架：岩馆线库不再展示，已加入用户星球的个人记录与积分不受影响
  await db.collection('pyzs_gym_routes').doc(id).update({
    data: {
      active: false,
      removedBy: myOpenid,
      removedAt: Date.now()
    }
  });
  return { code: 0 };
}

async function joinGymRouteToSphere(myOpenid, gymRouteId) {
  const id = String(gymRouteId || '').trim();
  if (!id) return { code: 400, message: '缺少岩馆线路 ID' };

  const db = cloud.database();
  await ensureCollection(db, 'pyzs_gym_routes');
  await ensureCollection(db, 'pyzs_saved_routes');

  let origin = null;
  try {
    const res = await db.collection('pyzs_gym_routes').doc(id).get();
    origin = res && res.data;
  } catch (e) {
    return { code: 404, message: '该岩馆线路已不存在' };
  }
  if (!origin || origin.active === false) {
    return { code: 404, message: '该岩馆线路已下架' };
  }

  const existing = await fetchAllWhere(db, 'pyzs_saved_routes', { _openid: myOpenid });
  if (existing.length >= MAX_SAVED_ROUTES) {
    return { code: 400, message: `最多只能保存 ${MAX_SAVED_ROUTES} 条线路，请先删除旧线路` };
  }

  const routeUid = origin.routeUid || origin._id;
  if (existing.some((d) => (d.routeUid || d._id) === routeUid)) {
    return { code: 400, message: '这条线路已经在你的线路星球中了' };
  }

  const now = Date.now();
  const payload = {
    _openid: myOpenid,
    routeUid,
    routeType: origin.routeType === 'lead' ? 'lead' : 'boulder',
    creatorOpenid: origin.creatorOpenid || origin._openid || '',
    creatorNickname: origin.creatorNickname || `${origin.gym}管理员`,
    creatorAvatar: origin.creatorAvatar || '/images/default-avatar.png',
    authorOpenid: origin.creatorOpenid || origin._openid || '',
    authorNickname: origin.creatorNickname || `${origin.gym}管理员`,
    authorAvatar: origin.creatorAvatar || '/images/default-avatar.png',
    gym: origin.gym || '未命名岩馆',
    grade: origin.grade || '',
    colorName: origin.colorName || '',
    colorHex: origin.colorHex || '#14B8A6',
    colorBorder: origin.colorBorder || '#0D9488',
    status: '',
    images: Array.isArray(origin.images) ? origin.images.slice(0, 6) : [],
    routeDesc: origin.routeDesc || '',
    notes: '',
    isGymCertified: true,
    date: origin.date || getBeijingTodayStr(),
    completed: false,
    completedAt: 0,
    createdAt: now
  };

  const res = await db.collection('pyzs_saved_routes').add({ data: payload });
  return {
    code: 0,
    route: normalizeSavedRouteDoc({ _id: res._id, ...payload }),
    count: existing.length + 1,
    maxCount: MAX_SAVED_ROUTES
  };
}

async function deleteSavedRoute(myOpenid, routeId) {
  const id = String(routeId || '').trim();
  if (!id) return { code: 400, message: '缺少线路 ID' };

  const db = cloud.database();
  await ensureCollection(db, 'pyzs_saved_routes');

  let doc = null;
  try {
    const res = await db.collection('pyzs_saved_routes').doc(id).get();
    doc = res && res.data;
  } catch (e) {
    return { code: 404, message: '线路不存在' };
  }

  if (!doc || doc._openid !== myOpenid) {
    return { code: 403, message: '无权删除该线路' };
  }

  await db.collection('pyzs_saved_routes').doc(id).remove();
  return { code: 0 };
}

async function getSharedRoute(routeId) {
  const id = String(routeId || '').trim();
  if (!id) return { code: 400, message: '缺少分享线路标识' };

  const db = cloud.database();
  await ensureCollection(db, 'pyzs_saved_routes');

  try {
    const res = await db.collection('pyzs_saved_routes').doc(id).get();
    const doc = res && res.data;
    if (!doc) return { code: 404, message: '该分享线路已不存在' };
    return {
      code: 0,
      route: normalizeSavedRouteDoc(doc)
    };
  } catch (e) {
    return { code: 404, message: '该分享线路已不存在' };
  }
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
    // 岩圈 / 关注 / 专属 ID（正式版 & 开发版）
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
    // 线路星球（新增 / 列表 / 完攀状态切换 / 删除 / 分享查看）
    case 'saveRouteCard':
      return saveRouteCard(myOpenid, event.route);
    case 'listMyRoutes':
      return listMyRoutes(myOpenid);
    case 'updateSavedRouteStatus':
      return updateSavedRouteStatus(myOpenid, event.routeId, event.completed);
    case 'updateSavedRouteNotes':
      return updateSavedRouteNotes(myOpenid, event.routeId, event.notes);
    case 'deleteSavedRoute':
      return deleteSavedRoute(myOpenid, event.routeId);
    case 'getSharedRoute':
      return getSharedRoute(event.routeId);
    // 贴纸板（查询 / 随机空白位贴上）
    case 'getStickerBoard':
      return getStickerBoard(myOpenid);
    case 'placeSticker':
      return placeSticker(myOpenid, event.stickerKey, event.page);
    // 岩馆认证线路库 & 岩馆管理员申请 / 超管审核
    case 'getGymAdminStatus':
      return getGymAdminStatus(myOpenid);
    case 'applyGymAdmin':
      return applyGymAdmin(myOpenid, event.gym, event.reason);
    case 'listGymAdminApplications':
      return listGymAdminApplications(myOpenid);
    case 'reviewGymAdminApplication':
      return reviewGymAdminApplication(myOpenid, event.appId, event.decision);
    case 'listGymRoutes':
      return listGymRoutes(myOpenid, event.gym);
    case 'addGymRoute':
      return addGymRoute(myOpenid, event.route);
    case 'updateGymRoute':
      return updateGymRoute(myOpenid, event.gymRouteId, event.route);
    case 'removeGymRoute':
      return removeGymRoute(myOpenid, event.gymRouteId);
    case 'joinGymRouteToSphere':
      return joinGymRouteToSphere(myOpenid, event.gymRouteId);
    case 'getVisionConfig':
      return getVisionConfig(myOpenid);
    case 'recognizeRouteImage':
      return recognizeRouteImage(myOpenid, event.fileID, event.gym, event.routeType, event.imageUrl);
    // 好友 / 留言（体验版 play 兼容）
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
    // 公共文本内容安全检测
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
