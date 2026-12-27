/**
 * 微信云开发基础设施封装（纯云数据库 + 纯云存储，不使用本地存储）
 */
const CLOUD_ENV_ID = 'climbinggod-dev-d7f03b6gc81f2f15';
const STORAGE_BUCKET = 'routes';
const MAX_UPLOAD_IMAGE_BYTES = 2 * 1024 * 1024; // 单张上传图片上限 2MB
const MAX_AVATAR_IMAGE_BYTES = 200 * 1024; // 头像单张上限 200KB

const COLLECTIONS = {
  PROFILES: 'pyzs_profiles',
  HANG_TESTS: 'pyzs_hang_tests',
  CALENDAR_LOGS: 'pyzs_calendar_logs',
  CALENDAR_PLANS: 'pyzs_calendar_plans',
  FOLLOWS: 'pyzs_follows',
  SAVED_ROUTES: 'pyzs_saved_routes',
  STICKERS: 'pyzs_stickers',
  GYM_ROUTES: 'pyzs_gym_routes',
  GYM_ADMINS: 'pyzs_gym_admins'
};

let initialized = false;
let cloudAvailable = false;

function initCloud() {
  if (initialized) return cloudAvailable;
  initialized = true;

  if (!wx.cloud) {
    cloudAvailable = false;
    return false;
  }

  try {
    const opts = { traceUser: true };
    if (CLOUD_ENV_ID) {
      opts.env = CLOUD_ENV_ID;
    }
    wx.cloud.init(opts);
    cloudAvailable = true;
  } catch (e) {
    console.error('[cloud] wx.cloud.init failed:', e);
    cloudAvailable = false;
  }
  return cloudAvailable;
}

function isCloudReady() {
  return initCloud();
}

function getDB() {
  if (!initCloud()) {
    throw new Error('微信云开发未初始化');
  }
  return CLOUD_ENV_ID ? wx.cloud.database({ env: CLOUD_ENV_ID }) : wx.cloud.database();
}

function getLocalFileSize(filePath) {
  return new Promise((resolve) => {
    try {
      const fs = wx.getFileSystemManager && wx.getFileSystemManager();
      if (fs && typeof fs.getFileInfo === 'function') {
        fs.getFileInfo({
          filePath,
          success: (res) => resolve(Number(res && res.size) || 0),
          fail: () => {
            try {
              const stat = fs.statSync(filePath);
              resolve(Number(stat && stat.size) || 0);
            } catch (e) {
              resolve(0);
            }
          }
        });
        return;
      }
      if (fs && typeof fs.statSync === 'function') {
        const stat = fs.statSync(filePath);
        resolve(Number(stat && stat.size) || 0);
        return;
      }
    } catch (e) {
      // ignore
    }
    resolve(0);
  });
}

function getLocalImageDimensions(filePath) {
  return new Promise((resolve) => {
    try {
      if (typeof wx.getImageInfo !== 'function') {
        resolve(null);
        return;
      }
      wx.getImageInfo({
        src: filePath,
        success: (res) => {
          const width = Number(res && res.width) || 0;
          const height = Number(res && res.height) || 0;
          resolve(width > 0 && height > 0 ? { width, height } : null);
        },
        fail: () => resolve(null)
      });
    } catch (e) {
      resolve(null);
    }
  });
}

function compressOnce(src, quality, compressedWidth) {
  return new Promise((resolve, reject) => {
    if (typeof wx.compressImage !== 'function') {
      reject(new Error('当前环境不支持图片压缩'));
      return;
    }
    const opts = {
      src,
      quality,
      success: (res) => resolve(res && res.tempFilePath),
      fail: reject
    };
    if (compressedWidth) {
      opts.compressedWidth = compressedWidth;
    }
    wx.compressImage(opts);
  });
}

/**
 * 将待上传图片自动压缩至上限以内（默认 2MB，头像 200KB）；若未超限则原图直传不压缩
 */
async function ensureImageUnderLimit(tempFilePath, folder = 'uploads', maxBytes) {
  const isAvatar = String(folder || '').includes('avatar');
  const limitBytes = typeof maxBytes === 'number' && maxBytes > 0
    ? maxBytes
    : (isAvatar ? MAX_AVATAR_IMAGE_BYTES : MAX_UPLOAD_IMAGE_BYTES);
  const limitLabel = limitBytes >= 1024 * 1024
    ? `${Math.round(limitBytes / (1024 * 1024))}MB`
    : `${Math.round(limitBytes / 1024)}KB`;

  let currentPath = tempFilePath;
  let currentSize = await getLocalFileSize(currentPath);
  // iPhone 原图可能为 .heic/.heif，在安卓端/部分 WebView 中无法渲染，需转为高画质 .jpg
  const isWebSafeFormat = /\.(jpe?g|png|webp)(\?.*)?$/i.test(String(currentPath || ''));

  if (currentSize > 0 && currentSize <= limitBytes && isWebSafeFormat) {
    return currentPath;
  }

  const dims = await getLocalImageDimensions(tempFilePath);
  const origW = dims ? dims.width : 0;
  const origH = dims ? dims.height : 0;
  const origLong = Math.max(origW, origH);

  const steps = isAvatar
    ? [
        { quality: 80, maxSide: 480 },
        { quality: 65, maxSide: 360 },
        { quality: 50, maxSide: 280 },
        { quality: 35, maxSide: 220 }
      ]
    : [
        { quality: 92 },
        { quality: 86, maxSide: 2560 },
        { quality: 82, maxSide: 2048 },
        { quality: 76, maxSide: 1680 },
        { quality: 68, maxSide: 1440 },
        { quality: 56, maxSide: 1200 },
        { quality: 42, maxSide: 960 }
      ];

  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    try {
      let targetWidth;
      if (step.maxSide) {
        if (origW > 0 && origLong > step.maxSide) {
          targetWidth = Math.max(160, Math.round(origW * (step.maxSide / origLong)));
        } else if (origW === 0) {
          targetWidth = step.maxSide;
        }
      }
      const nextPath = await compressOnce(tempFilePath, step.quality, targetWidth);
      if (!nextPath) continue;
      const nextSize = await getLocalFileSize(nextPath);
      if (nextSize > 0 && (currentSize === 0 || nextSize < currentSize)) {
        currentPath = nextPath;
        currentSize = nextSize;
      }
      if (nextSize > 0 && nextSize <= limitBytes) {
        return nextPath;
      }
    } catch (e) {
      console.warn('[cloud] compressImage step failed:', step, e);
    }
  }

  if (currentSize > limitBytes) {
    throw new Error(`图片超过 ${limitLabel}，自动压缩后仍超出限制，请更换较小图片`);
  }
  return currentPath;
}

/**
 * 直接上传图片至微信云存储（线路等普通图片 <= 2MB 尽量保留高清晰度，头像 <= 200KB）
 */
async function uploadImage(tempFilePath, folder = 'uploads') {
  if (!tempFilePath) {
    throw new Error('缺少图片文件路径');
  }
  if (!initCloud()) {
    throw new Error('微信云开发未初始化，无法上传至云存储');
  }

  const isAvatar = String(folder || '').includes('avatar');
  const limitBytes = isAvatar ? MAX_AVATAR_IMAGE_BYTES : MAX_UPLOAD_IMAGE_BYTES;
  const uploadPath = await ensureImageUnderLimit(tempFilePath, folder, limitBytes);
  const extMatch = /\.([a-zA-Z0-9]+)(\?.*)?$/.exec(uploadPath);
  const ext = extMatch ? extMatch[1].toLowerCase() : 'jpg';
  const cleanFolder = String(folder || 'uploads').replace(/^\/+|\/+$/g, '');
  const prefix = STORAGE_BUCKET ? `${STORAGE_BUCKET}/` : '';
  const cloudPath = `${prefix}${cleanFolder}/${Date.now()}_${Math.floor(Math.random() * 100000)}.${ext}`;

  const res = await new Promise((resolve, reject) => {
    const req = {
      cloudPath,
      filePath: uploadPath,
      success: resolve,
      fail: reject
    };
    if (CLOUD_ENV_ID) {
      req.config = { env: CLOUD_ENV_ID };
    }
    wx.cloud.uploadFile(req);
  });

  if (!res || !res.fileID) {
    throw new Error('云存储未返回 fileID');
  }
  return res.fileID;
}

const TEMP_URL_TTL_MS = 45 * 60 * 1000; // 临时 HTTPS 链接缓存 45 分钟
const tempUrlCache = {};

/**
 * 上传后立即将 cloud:// 映射到刚选中的本地临时文件，实现弹窗缩略图 0ms 瞬时展示
 */
function primeImageUrlCache(fileID, localOrHttpsUrl) {
  if (typeof fileID === 'string' && fileID.startsWith('cloud://') && localOrHttpsUrl) {
    tempUrlCache[fileID] = {
      url: localOrHttpsUrl,
      expiresAt: Date.now() + TEMP_URL_TTL_MS
    };
  }
}

/**
 * 批量将 cloud:// 转为稳定的临时 HTTPS 链接映射表（带 45 分钟内存缓存 + 50 条分批）
 */
async function resolveImageUrlMap(urls = []) {
  const map = {};
  if (!Array.isArray(urls) || urls.length === 0) return map;

  const now = Date.now();
  const missingSet = new Set();
  urls.forEach((u) => {
    if (typeof u !== 'string' || !u.startsWith('cloud://')) return;
    const cached = tempUrlCache[u];
    if (cached && cached.url && cached.expiresAt > now) {
      map[u] = cached.url;
    } else {
      missingSet.add(u);
    }
  });

  const missing = Array.from(missingSet);
  if (missing.length === 0 || !initCloud()) {
    return map;
  }

  // 微信 getTempFileURL 单次最多 50 个 fileID，分批并行请求
  const CHUNK_SIZE = 50;
  for (let i = 0; i < missing.length; i += CHUNK_SIZE) {
    const chunk = missing.slice(i, i + CHUNK_SIZE);
    try {
      const res = await wx.cloud.getTempFileURL({ fileList: chunk });
      ((res && res.fileList) || []).forEach((item) => {
        if (item && item.fileID && item.tempFileURL) {
          tempUrlCache[item.fileID] = {
            url: item.tempFileURL,
            expiresAt: Date.now() + TEMP_URL_TTL_MS
          };
          map[item.fileID] = item.tempFileURL;
        }
      });
    } catch (e) {
      console.warn('[cloud] getTempFileURL chunk failed:', e);
    }
  }
  return map;
}

/**
 * 强制向微信云存储换取真实可公网访问的 https:// 临时链接（跳过本地 wxfile:// 预览缓存）
 */
async function resolveCloudHttpsUrl(fileID) {
  if (typeof fileID !== 'string' || !fileID.startsWith('cloud://') || !initCloud()) {
    return /^https:\/\//i.test(String(fileID || '')) ? fileID : '';
  }
  const cached = tempUrlCache[fileID];
  if (cached && /^https:\/\//i.test(cached.url) && cached.expiresAt > Date.now()) {
    return cached.url;
  }
  try {
    const res = await wx.cloud.getTempFileURL({ fileList: [fileID] });
    const item = res && Array.isArray(res.fileList) ? res.fileList[0] : null;
    if (item && item.tempFileURL && /^https:\/\//i.test(item.tempFileURL)) {
      tempUrlCache[fileID] = {
        url: item.tempFileURL,
        expiresAt: Date.now() + TEMP_URL_TTL_MS
      };
      return item.tempFileURL;
    }
  } catch (e) {
    console.warn('[cloud] resolveCloudHttpsUrl failed:', e);
  }
  return '';
}

/**
 * 将包含 cloud:// 的图片列表转为可被 wx.previewImage / <image> 稳定加载的临时 HTTPS 链接
 */
async function resolveImageUrls(urls = []) {
  if (!Array.isArray(urls) || urls.length === 0) return [];
  const map = await resolveImageUrlMap(urls);
  return urls.map((u) => map[u] || u);
}

/**
 * 清理不再使用的云存储文件（静默忽略失败）
 */
async function deleteCloudFiles(urls = []) {
  if (!Array.isArray(urls) || urls.length === 0 || !initCloud()) return;
  const cloudIds = urls.filter((u) => typeof u === 'string' && u.startsWith('cloud://'));
  if (cloudIds.length === 0) return;

  try {
    await wx.cloud.deleteFile({ fileList: cloudIds });
  } catch (e) {
    console.warn('[cloud] deleteFile ignored:', e);
  }
}

function formatCloudError(err, fallback = '云端操作失败') {
  const code = err && (err.errCode || err.code);
  const msg = String((err && (err.errMsg || err.message)) || '');
  if (msg.includes('200KB') || msg.includes('2MB') || msg.includes('自动压缩后仍超出限制')) {
    return msg;
  }
  if (msg.includes('privacy')) {
    return '请在小程序后台补充相册/相机隐私保护指引';
  }
  if (
    code === -502003 ||
    msg.includes('-502003') ||
    msg.includes('STORAGE_EXCEED_AUTHORITY') ||
    msg.includes('AccessDenied') ||
    msg.includes('permission') ||
    msg.includes('403')
  ) {
    return '云端无写入权限，请检查数据库/云存储权限设置';
  }
  if (code === -502005 || code === -501000 || msg.includes('not exists') || msg.includes('not found')) {
    return '云端资源未开通或未创建';
  }
  if (code) {
    return `${fallback}(${code})`;
  }
  return fallback;
}

module.exports = {
  CLOUD_ENV_ID,
  MAX_UPLOAD_IMAGE_BYTES,
  COLLECTIONS,
  initCloud,
  isCloudReady,
  getDB,
  ensureImageUnderLimit,
  uploadImage,
  primeImageUrlCache,
  resolveCloudHttpsUrl,
  resolveImageUrlMap,
  resolveImageUrls,
  deleteCloudFiles,
  formatCloudError
};
