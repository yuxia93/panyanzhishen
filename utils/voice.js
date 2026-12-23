/**
 * 实时语音口令监听封装（基于微信云开发云函数 asrSign + 腾讯云实时语音识别 WebSocket v2）
 *
 * 特点：
 * 1. 零插件依赖（已彻底移除 WechatSI），使用腾讯云实时 ASR 个人每月 5 小时常驻免费额度
 * 2. 会话令牌（sessionId）防异步竞态，停止/取消后绝不残留回调或后台录音
 * 3. 基于句序号 + 文本游标的增量匹配，彻底解决累积文本锁死「开始」或重复触发的问题
 * 4. 最长 10 分钟连续 PCM 推流，消除 30 秒分段盲区；断网有限指数退避重连，绝不死循环
 * 5. 完整麦克风权限检查与 wx.openSetting 引导，并避免权限弹窗触发页面 onHide 误取消
 */
const cloud = require('./cloud');
const audio = require('./audio');

const START_KEYWORDS = ['开始', '计时', '预备开始', 'start', 'go'];
const STOP_KEYWORDS = ['结束', '停止', '停下', '停', '啊', '好', '好了', '放手', '下来', '到了', 'stop', 'over'];

const MAX_RETRIES = 3;
const RECORDER_DURATION_MS = 600000; // 10 分钟连续录音，消除 30s 断层

let recorderManager = null;
let recorderBound = false;
let socketTask = null;
let socketReady = false;

let isListening = false;
let authorizingRecord = false;
let activeSessionId = 0;
let reconnectTimer = null;
let connectTimeoutTimer = null;
let retryCount = 0;
let fatalErrorOccurred = false;

let expectedAction = 'start'; // 'start' | 'stop' | null
let lastSentence = { index: -1, text: '' };
let cursor = { index: -1, len: 0 };

let callbacks = {
  onCommand: null,
  onTranscript: null,
  onStatusChange: null
};

function clearReconnectTimer() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function clearConnectTimeoutTimer() {
  if (connectTimeoutTimer) {
    clearTimeout(connectTimeoutTimer);
    connectTimeoutTimer = null;
  }
}

function emitStatus(code, message) {
  if (callbacks.onStatusChange) {
    callbacks.onStatusChange(code, message);
  }
}

function normalizeText(text) {
  if (!text) return '';
  return String(text)
    .trim()
    .toLowerCase()
    .replace(/[，。！？、,.!?;；:\s]/g, '');
}

/**
 * 解析语音指令：传入 expected ('start' | 'stop') 时仅匹配当前阶段期望指令，
 * 避免累积文本中早先出现的干扰词锁死当前阶段指令。
 */
function parseCommand(text, expected) {
  const clean = normalizeText(text);
  if (!clean) return null;

  const matchList = (list) => list.some((kw) => clean.includes(kw));

  if (expected === 'start') {
    return matchList(START_KEYWORDS) ? 'start' : null;
  }
  if (expected === 'stop') {
    return matchList(STOP_KEYWORDS) ? 'stop' : null;
  }
  if (matchList(STOP_KEYWORDS)) return 'stop';
  if (matchList(START_KEYWORDS)) return 'start';
  return null;
}

function setExpectedAction(action) {
  expectedAction = action || null;
  // 切换期望阶段时推进游标到当前已识别内容末尾，只匹配之后新说出的话
  cursor = {
    index: lastSentence.index,
    len: lastSentence.text.length
  };
}

function extractFreshText(sentenceIndex, fullText) {
  if (!fullText) return '';
  if (sentenceIndex < cursor.index) return '';
  if (sentenceIndex === cursor.index) {
    return fullText.slice(cursor.len);
  }
  return fullText;
}

function isAuthorizing() {
  return authorizingRecord;
}

function closeSocketQuietly(sendEndPacket = false) {
  const task = socketTask;
  socketTask = null;
  socketReady = false;
  if (!task) return;

  try {
    if (sendEndPacket) {
      task.send({
        data: JSON.stringify({ type: 'end' }),
        fail: () => {}
      });
    }
  } catch (e) {}

  try {
    task.close({
      code: 1000,
      reason: 'normal_stop',
      fail: () => {}
    });
  } catch (e) {}
}

function stopRecorderQuietly() {
  if (!recorderManager) return;
  try {
    recorderManager.stop();
  } catch (e) {}
}

function ensureRecorder() {
  if (!recorderManager) {
    recorderManager = wx.getRecorderManager();
  }
  if (recorderBound) return;
  recorderBound = true;

  recorderManager.onFrameRecorded((res) => {
    if (!isListening || !socketReady || !socketTask) return;
    if (res && res.frameBuffer && res.frameBuffer.byteLength > 0) {
      try {
        socketTask.send({
          data: res.frameBuffer,
          fail: () => {}
        });
      } catch (e) {}
    }
  });

  recorderManager.onStop(() => {
    // 仅在仍处于监听状态且非主动停止时（例如触达 10 分钟录音上限），无缝续连
    if (!isListening || fatalErrorOccurred) return;
    const sid = activeSessionId;
    closeSocketQuietly(true);
    scheduleReconnect(sid, '语音流续连中...', true);
  });

  recorderManager.onError((err) => {
    if (!isListening || fatalErrorOccurred) return;
    const msg = String((err && err.errMsg) || '');
    // 忽略停止录音时的无害提示
    if (msg.includes('not start') || msg.includes('already stop')) return;
    console.warn('[voice] recorderManager.onError:', msg);
    const sid = activeSessionId;
    closeSocketQuietly(false);
    if (msg.includes('auth') || msg.includes('deny') || msg.includes('permission') || msg.includes('privacy')) {
      fatalErrorOccurred = true;
      isListening = false;
      emitStatus('denied', '麦克风未授权或隐私指引未生效，请检查系统设置→微信→麦克风');
      return;
    }
    scheduleReconnect(sid, `录音中断(${msg.slice(0, 24)})，正在重连...`, false);
  });
}

function ensureRecordPermission() {
  return new Promise((resolve) => {
    wx.getSetting({
      success: (res) => {
        const auth = res && res.authSetting ? res.authSetting['scope.record'] : undefined;
        if (auth === true) {
          resolve('granted');
          return;
        }
        if (auth === false) {
          resolve('denied');
          return;
        }
        authorizingRecord = true;
        wx.authorize({
          scope: 'scope.record',
          success: () => resolve('granted'),
          fail: () => resolve('denied'),
          complete: () => {
            // 延迟一帧复位，确保系统弹窗关闭带来的 onHide/onShow 切换完毕
            setTimeout(() => {
              authorizingRecord = false;
            }, 300);
          }
        });
      },
      fail: () => resolve('denied')
    });
  });
}

function openRecordSetting() {
  return new Promise((resolve) => {
    authorizingRecord = true;
    wx.openSetting({
      success: (res) => {
        const granted = Boolean(res && res.authSetting && res.authSetting['scope.record']);
        resolve(granted);
      },
      fail: () => resolve(false),
      complete: () => {
        setTimeout(() => {
          authorizingRecord = false;
        }, 300);
      }
    });
  });
}

async function fetchSignedWssUrl() {
  if (!cloud.isCloudReady()) {
    throw {
      code: 'CLOUD_UNAVAILABLE',
      fatal: true,
      message: '微信云开发未初始化，已切换为触控起停模式'
    };
  }

  let res;
  try {
    res = await wx.cloud.callFunction({
      name: 'asrSign'
    });
  } catch (err) {
    const errMsg = String((err && err.errMsg) || (err && err.message) || '');
    if (errMsg.includes('-501000') || errMsg.includes('not found') || errMsg.includes('FunctionName')) {
      throw {
        code: 'CONFIG_MISSING',
        fatal: true,
        message: '请先上传部署云函数 asrSign，当前可使用大屏触控起停'
      };
    }
    throw {
      code: 'NETWORK_ERROR',
      fatal: false,
      message: '云函数调用失败，请检查网络连接'
    };
  }

  const result = (res && res.result) || {};
  if (result.code === 'CONFIG_MISSING') {
    throw {
      code: 'CONFIG_MISSING',
      fatal: true,
      message: '未配置云函数 asrSign 的腾讯云免费 ASR 密钥，当前可使用触控起停'
    };
  }

  if (result.code !== 0 || !result.wssUrl) {
    throw {
      code: 'SIGN_FAILED',
      fatal: false,
      message: result.message || '获取语音识别鉴权失败'
    };
  }

  return result.wssUrl;
}

function isFatalAsrCode(code, message) {
  const num = Number(code);
  const msg = String(message || '').toLowerCase();
  // 4002 鉴权失败 / 4003 免费额度用尽或欠费 / 4001 参数错误
  if (num === 4001 || num === 4002 || num === 4003 || num === 4004) return true;
  if (msg.includes('auth') || msg.includes('signature') || msg.includes('quota') || msg.includes('package')) {
    return true;
  }
  return false;
}

function scheduleReconnect(sid, hintText, isSeamlessRenewal) {
  if (!isListening || sid !== activeSessionId || fatalErrorOccurred) return;
  clearReconnectTimer();

  if (!isSeamlessRenewal) {
    retryCount += 1;
    if (retryCount > MAX_RETRIES) {
      isListening = false;
      closeSocketQuietly(false);
      stopRecorderQuietly();
      emitStatus('fallback', '语音服务连接失败，已切换为大屏触控 / 手动按钮起停');
      return;
    }
  }

  const delayMs = isSeamlessRenewal ? 200 : 800 * Math.pow(2, retryCount - 1);
  emitStatus('connecting', hintText || `语音识别重连中 (${retryCount}/${MAX_RETRIES})...`);

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (!isListening || sid !== activeSessionId || fatalErrorOccurred) return;
    connectAndStream(sid);
  }, delayMs);
}

async function connectAndStream(sid) {
  if (!isListening || sid !== activeSessionId) return;

  let wssUrl;
  try {
    wssUrl = await fetchSignedWssUrl();
  } catch (err) {
    if (!isListening || sid !== activeSessionId) return;
    if (err && err.fatal) {
      fatalErrorOccurred = true;
      isListening = false;
      emitStatus(err.code === 'CONFIG_MISSING' ? 'config_missing' : 'fallback', err.message);
      return;
    }
    scheduleReconnect(sid, (err && err.message) || '正在重新连接语音服务...', false);
    return;
  }

  if (!isListening || sid !== activeSessionId) return;

  // 先释放可能占用 iOS AVAudioSession 的音效播放实例，避免与录音冲突
  audio.destroyAll();
  ensureRecorder();
  closeSocketQuietly(false);
  clearConnectTimeoutTimer();

  // 新 WebSocket 连接从句序号 0 重新开始计数
  lastSentence = { index: -1, text: '' };
  cursor = { index: -1, len: 0 };

  const handleSocketError = (err) => {
    if (!isListening || sid !== activeSessionId || socketTask !== task) return;
    clearConnectTimeoutTimer();
    socketReady = false;
    stopRecorderQuietly();
    const errMsg = String((err && err.errMsg) || (err && err.message) || '');
    console.warn('[voice] socket error:', errMsg);
    if (errMsg.includes('domain') || errMsg.includes('url not in domain list')) {
      fatalErrorOccurred = true;
      isListening = false;
      closeSocketQuietly(false);
      emitStatus('config_missing', '请在小程序后台配置 socket 合法域名 wss://asr.cloud.tencent.com');
      return;
    }
    closeSocketQuietly(false);
    scheduleReconnect(sid, errMsg ? `语音连接异常(${errMsg.slice(0, 24)})，重连中...` : '语音连接波动，正在重连...', false);
  };

  let task;
  try {
    task = wx.connectSocket({
      url: wssUrl,
      timeout: 8000,
      fail: (err) => {
        // iOS 上部分域名/握手失败只走 fail 而不触发 onError，必须在此接管
        setTimeout(() => handleSocketError(err), 0);
      }
    });
  } catch (e) {
    scheduleReconnect(sid, '语音通道建立失败，重试中...', false);
    return;
  }

  socketTask = task;

  // 防止 iOS 弱网下握手挂起导致永久停在「连接中...」
  connectTimeoutTimer = setTimeout(() => {
    connectTimeoutTimer = null;
    if (!isListening || sid !== activeSessionId || socketTask !== task || socketReady) return;
    closeSocketQuietly(false);
    scheduleReconnect(sid, '语音连接超时，正在重连...', false);
  }, 8500);

  task.onOpen(() => {
    clearConnectTimeoutTimer();
    if (!isListening || sid !== activeSessionId || socketTask !== task) {
      try {
        task.close({ code: 1000, fail: () => {} });
      } catch (e) {}
      return;
    }

    socketReady = true;
    retryCount = 0;

    try {
      // iOS 严格要求 format 为小写 'pcm'，且 PCM 无压缩流不传 encodeBitRate 以免部分 iOS 机型参数校验报错
      recorderManager.start({
        duration: RECORDER_DURATION_MS,
        sampleRate: 16000,
        numberOfChannels: 1,
        format: 'pcm',
        frameSize: 2 // 约 64ms/帧，低延迟流式推送
      });
      const prompt = expectedAction === 'stop'
        ? '请说「停/结束/啊/好」自动停表'
        : '请说「开始」启动计时';
      emitStatus('listening', prompt);
    } catch (e) {
      fatalErrorOccurred = true;
      isListening = false;
      closeSocketQuietly(false);
      emitStatus('fallback', '录音器启动失败，请使用大屏触控起停');
    }
  });

  task.onMessage((res) => {
    if (!isListening || sid !== activeSessionId || socketTask !== task) return;
    if (!res || typeof res.data !== 'string') return;

    let payload;
    try {
      payload = JSON.parse(res.data);
    } catch (e) {
      return;
    }

    if (payload.code && payload.code !== 0) {
      const errMsg = payload.message || `错误码 ${payload.code}`;
      if (isFatalAsrCode(payload.code, errMsg)) {
        fatalErrorOccurred = true;
        isListening = false;
        stopRecorderQuietly();
        closeSocketQuietly(false);
        emitStatus('error', `语音识别不可用（${errMsg}），请使用触控起停`);
      }
      return;
    }

    const r = payload.result;
    if (!r) return;

    const sentenceIndex = typeof r.index === 'number' ? r.index : 0;
    const fullText = r.voice_text_str || '';
    if (!fullText) return;

    lastSentence = { index: sentenceIndex, text: fullText };

    if (callbacks.onTranscript) {
      callbacks.onTranscript(fullText);
    }

    const freshText = extractFreshText(sentenceIndex, fullText);
    const cmd = parseCommand(freshText, expectedAction);
    if (cmd && callbacks.onCommand) {
      // 触发前先推进游标，防止同一句后续中间/稳态帧重复触发
      cursor = { index: sentenceIndex, len: fullText.length };
      callbacks.onCommand(cmd, fullText);
    }
  });

  task.onError((err) => {
    handleSocketError(err);
  });

  task.onClose(() => {
    clearConnectTimeoutTimer();
    if (!isListening || sid !== activeSessionId || socketTask !== task) return;
    socketReady = false;
    socketTask = null;
    stopRecorderQuietly();
    if (!fatalErrorOccurred) {
      scheduleReconnect(sid, '语音连接已断开，正在重连...', false);
    }
  });
}

async function startListening(opts = {}) {
  // 先彻底终止可能残留的旧会话
  stopListening();

  const sid = activeSessionId + 1;
  activeSessionId = sid;
  isListening = true;
  fatalErrorOccurred = false;
  retryCount = 0;
  expectedAction = opts.expectedAction || 'start';
  lastSentence = { index: -1, text: '' };
  cursor = { index: -1, len: 0 };

  callbacks = {
    onCommand: opts.onCommand || null,
    onTranscript: opts.onTranscript || null,
    onStatusChange: opts.onStatusChange || null
  };

  emitStatus('connecting', '正在检查麦克风权限并连接云端语音识别...');

  const perm = await ensureRecordPermission();
  if (!isListening || sid !== activeSessionId) {
    return false;
  }

  if (perm !== 'granted') {
    isListening = false;
    emitStatus('denied', '未开启麦克风权限，点击下方按钮开启，或直接使用触控起停');
    return false;
  }

  connectAndStream(sid);
  return true;
}

function stopListening() {
  activeSessionId += 1;
  isListening = false;
  fatalErrorOccurred = false;
  retryCount = 0;
  expectedAction = null;
  clearReconnectTimer();
  clearConnectTimeoutTimer();
  stopRecorderQuietly();
  closeSocketQuietly(true);

  callbacks = {
    onCommand: null,
    onTranscript: null,
    onStatusChange: null
  };
}

module.exports = {
  parseCommand,
  setExpectedAction,
  isAuthorizing,
  openRecordSetting,
  startListening,
  stopListening
};
