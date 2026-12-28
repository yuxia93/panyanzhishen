/**
 * 线路图片视觉自动识别（前端 wx.request 直连千问 VL，规避云函数 3 秒超时限制）
 * - 密钥不写入代码仓库与小程序包，由云函数 getVisionConfig 仅向已认证岩馆管理员动态下发（仅存内存）
 * - 自动将本地照片压缩至 ~960px 再转 base64 发送，兼顾清晰度与上传速度
 */
const social = require('./social');
const storage = require('./storage');

const VALID_HOLD_COLORS = storage.HOLD_COLORS.map((c) => c.name);
const VALID_BOULDER_GRADES = storage.BOULDER_GRADES;

let cachedVisionCfg = null;
let cachedVisionDenied = false;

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

function compressForVision(srcPath) {
  return new Promise((resolve) => {
    if (!srcPath || typeof wx.compressImage !== 'function') {
      resolve(srcPath);
      return;
    }
    wx.compressImage({
      src: srcPath,
      quality: 75,
      compressedWidth: 960,
      success: (res) => resolve((res && res.tempFilePath) || srcPath),
      fail: () => resolve(srcPath)
    });
  });
}

function readLocalImageDataUrl(filePath) {
  return new Promise((resolve, reject) => {
    try {
      const fs = wx.getFileSystemManager();
      fs.readFile({
        filePath,
        encoding: 'base64',
        success: (res) => {
          const b64 = res && res.data;
          if (!b64) {
            reject(new Error('读取图片内容为空'));
            return;
          }
          const mime = /\.png(\?.*)?$/i.test(filePath)
            ? 'image/png'
            : /\.webp(\?.*)?$/i.test(filePath)
              ? 'image/webp'
              : 'image/jpeg';
          resolve(`data:${mime};base64,${b64}`);
        },
        fail: reject
      });
    } catch (e) {
      reject(e);
    }
  });
}

function requestDashScope(endpoint, apiKey, bodyObj, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    wx.request({
      url: endpoint,
      method: 'POST',
      timeout: timeoutMs,
      header: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      data: bodyObj,
      success: (res) => {
        const status = Number(res && res.statusCode) || 0;
        if (status >= 200 && status < 300) {
          resolve(res.data);
          return;
        }
        const detail = typeof res.data === 'string' ? res.data : JSON.stringify(res.data || {});
        reject(new Error(`HTTP ${status}: ${detail.slice(0, 200)}`));
      },
      fail: (err) => {
        const msg = (err && (err.errMsg || err.message)) || '网络请求失败';
        reject(new Error(msg));
      }
    });
  });
}

async function fetchVisionConfig() {
  if (cachedVisionCfg) return cachedVisionCfg;
  if (cachedVisionDenied) return { enabled: false, denied: true, reason: '' };
  try {
    const res = await social.getVisionConfig();
    if (res && res.enabled && res.apiKey) {
      cachedVisionCfg = {
        enabled: true,
        apiKey: res.apiKey,
        endpoint: res.endpoint || 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
        model: res.model || 'qwen3-vl-plus'
      };
      return cachedVisionCfg;
    }
    return { enabled: false, denied: false, reason: (res && res.reason) || '未配置视觉模型密钥' };
  } catch (err) {
    const msg = String((err && err.message) || '');
    if (msg.includes('仅认证岩馆管理员') || msg.includes('403')) {
      cachedVisionDenied = true;
      return { enabled: false, denied: true, reason: '' };
    }
    return { enabled: false, denied: false, reason: msg || '获取识别配置失败' };
  }
}

async function recognizeLocalRouteImage(localFilePath, gym = '', routeType = 'boulder') {
  if (!localFilePath) {
    return { recognized: false, colorName: '', tapeColor: '', grade: '', reason: '缺少图片' };
  }

  const cfg = await fetchVisionConfig();
  if (!cfg.enabled) {
    return {
      recognized: false,
      denied: Boolean(cfg.denied),
      colorName: '',
      tapeColor: '',
      grade: '',
      reason: cfg.reason || ''
    };
  }

  const tapeList = storage.getGymTapeGradeMap(gym);
  const tapeMap = {};
  tapeList.forEach((item) => {
    tapeMap[item.tapeColor] = item.grade;
  });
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

  try {
    const compactPath = await compressForVision(localFilePath);
    const dataUrl = await readLocalImageDataUrl(compactPath);

    const candidateModels = Array.from(
      new Set(
        [cfg.model, 'qwen3-vl-plus', 'qwen3-vl-flash', 'qwen-vl-max', 'qwen2.5-vl-72b-instruct'].filter(Boolean)
      )
    );

    let resp = null;
    let lastErr = null;
    for (let i = 0; i < candidateModels.length; i += 1) {
      const model = candidateModels[i];
      try {
        resp = await requestDashScope(
          cfg.endpoint,
          cfg.apiKey,
          {
            model,
            temperature: 0.1,
            max_tokens: 180,
            messages: [
              {
                role: 'user',
                content: [
                  { type: 'image_url', image_url: { url: dataUrl } },
                  { type: 'text', text: promptText }
                ]
              }
            ]
          },
          20000
        );
        lastErr = null;
        break;
      } catch (e) {
        lastErr = e;
        const msg = String((e && e.message) || '');
        if (msg.includes('HTTP 404') || msg.includes('model_not_found')) {
          continue;
        }
        throw e;
      }
    }
    if (!resp && lastErr) throw lastErr;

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
      return { recognized: false, colorName: '', tapeColor: '', grade: '', reason: '模型返回格式异常' };
    }
    const parsed = JSON.parse(jsonMatch[0]);
    const colorName = normalizeColorName(parsed.holdColor);
    const tapeColor = isBoulder ? normalizeColorName(parsed.tapeColor) : '';
    const mappedGrade = isBoulder && tapeColor && tapeMap[tapeColor] ? tapeMap[tapeColor] : '';
    const printedGrade = isBoulder ? normalizeBoulderGrade(parsed.printedGrade) : '';
    const grade = mappedGrade || printedGrade || '';

    return {
      recognized: Boolean(colorName || grade),
      colorName,
      tapeColor: mappedGrade ? tapeColor : '',
      grade,
      confidence: Number(parsed.confidence) || 0,
      reason: ''
    };
  } catch (err) {
    const errMsg = String((err && err.message) || err || '');
    console.warn('[route-vision] recognizeLocalRouteImage failed:', errMsg);
    let reason = '自动识别失败，已使用默认值';
    if (errMsg.includes('domain list') || errMsg.includes('url not in')) {
      reason = '请在微信公众平台配置 request 合法域名 https://dashscope.aliyuncs.com';
    } else if (errMsg.includes('HTTP 401') || errMsg.includes('InvalidApiKey')) {
      reason = '千问 API Key 无效(401)';
    } else if (errMsg.includes('HTTP 403')) {
      reason = '千问模型无访问权限(403)';
    } else if (errMsg.includes('HTTP 404') || errMsg.includes('model_not_found')) {
      reason = '千问视觉模型不存在(404)';
    } else if (errMsg.includes('timeout') || errMsg.includes('超时')) {
      reason = '视觉识别请求超时';
    }
    return { recognized: false, colorName: '', tapeColor: '', grade: '', reason };
  }
}

module.exports = {
  recognizeLocalRouteImage
};
