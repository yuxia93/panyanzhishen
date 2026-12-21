const crypto = require('crypto');

/**
 * 腾讯云实时语音识别（WebSocket API v2）鉴权签名云函数
 * 零第三方依赖，仅使用 Node.js 内置 crypto 模块。
 *
 * 免费说明：
 * 腾讯云语音识别个人实名开通即享「每月 5 小时」实时语音识别常驻免费额度，
 * 且后付费默认关闭（超额不扣费）。
 *
 * 请在微信云开发控制台 -> 云函数 -> asrSign -> 配置 -> 环境变量中配置：
 * - TENCENT_APPID      腾讯云账号 APPID（控制台右上角账号信息中查看，纯数字）
 * - TENCENT_SECRET_ID  腾讯云 API 密钥 SecretId
 * - TENCENT_SECRET_KEY 腾讯云 API 密钥 SecretKey
 */
const DEFAULT_HOTWORD_LIST = '开始|11,计时|10,结束|11,停止|11,停|11,啊|11,好|11,好了|10';

exports.main = async (event = {}) => {
  const appId = String(process.env.TENCENT_APPID || '').trim();
  const secretId = String(process.env.TENCENT_SECRET_ID || '').trim();
  const secretKey = String(process.env.TENCENT_SECRET_KEY || '').trim();

  if (!appId || !secretId || !secretKey) {
    return {
      code: 'CONFIG_MISSING',
      message: '请先在云函数 asrSign 环境变量中配置 TENCENT_APPID / TENCENT_SECRET_ID / TENCENT_SECRET_KEY'
    };
  }

  const timestamp = Math.floor(Date.now() / 1000);
  const expired = timestamp + 600; // 10 分钟有效期，最小化暴露窗口
  const nonce = Math.floor(Math.random() * 90000000) + 10000000;
  const randSuffix = crypto.randomBytes(4).toString('hex');
  const voiceId = `pyzs_${timestamp}_${randSuffix}`;

  const hotwordList = typeof event.hotwordList === 'string' && event.hotwordList.trim()
    ? event.hotwordList.trim()
    : DEFAULT_HOTWORD_LIST;

  const params = {
    engine_model_type: '16k_zh',
    expired,
    filter_dirty: 0,
    filter_modal: 0,
    filter_punc: 1,
    hotword_list: hotwordList,
    needvad: 1,
    nonce,
    secretid: secretId,
    timestamp,
    vad_silence_time: 600,
    voice_format: 1, // 1: PCM (16kHz / 16bit / mono)
    voice_id: voiceId
  };

  // 1. 按 key ASCII 字典序升序排序并拼接签名原文（原文参数值不做 URL 编码）
  const sortedKeys = Object.keys(params).sort();
  const rawQuery = sortedKeys.map((k) => `${k}=${params[k]}`).join('&');
  const signSource = `asr.cloud.tencent.com/asr/v2/${appId}?${rawQuery}`;

  // 2. HMAC-SHA1 + Base64
  const signature = crypto
    .createHmac('sha1', secretKey)
    .update(signSource)
    .digest('base64');

  // 3. 构建最终 WSS 地址（所有参数值及 signature 均做 encodeURIComponent）
  const encodedQuery = sortedKeys
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(String(params[k]))}`)
    .join('&');

  const wssUrl = `wss://asr.cloud.tencent.com/asr/v2/${encodeURIComponent(appId)}?${encodedQuery}&signature=${encodeURIComponent(signature)}`;

  return {
    code: 0,
    wssUrl,
    voiceId,
    expired
  };
};
