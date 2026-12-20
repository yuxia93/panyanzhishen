/**
 * 语音关键词监听封装（支持微信官方「微信同声传译」WechatSI 插件）
 *
 * 启用真机语音识别步骤：
 * 1. 登录微信公众平台 -> 设置 -> 第三方设置 -> 插件管理 -> 添加「微信同声传译」(AppID: wx069ba97219f66d99)
 * 2. 在 app.json 中添加 plugins 配置（详见 README.md）
 * 3. 未绑定插件时，自动降级为手动/超大触控区 + 模拟语音按钮，绝不报错崩溃
 */

let manager = null;
let pluginReady = false;
let isListening = false;
let restartTimer = null;
let callbacks = {
  onCommand: null,
  onTranscript: null,
  onStatusChange: null
};

function initPlugin() {
  if (manager) return pluginReady;
  try {
    const plugin = requirePlugin('WechatSI');
    if (plugin && typeof plugin.getRecordRecognitionManager === 'function') {
      manager = plugin.getRecordRecognitionManager();
      bindManagerEvents();
      pluginReady = true;
    }
  } catch (e) {
    pluginReady = false;
  }
  return pluginReady;
}

function parseCommand(text) {
  if (!text) return null;
  const clean = String(text).trim().toLowerCase();
  // 优先判断停止/结束指令
  if (clean.includes('结束') || clean.includes('停') || clean.includes('stop')) {
    return 'stop';
  }
  if (clean.includes('开始') || clean.includes('start')) {
    return 'start';
  }
  return null;
}

function bindManagerEvents() {
  if (!manager) return;

  manager.onRecognize = (res) => {
    const txt = (res && res.result) || '';
    if (txt && callbacks.onTranscript) {
      callbacks.onTranscript(txt);
    }
    const cmd = parseCommand(txt);
    if (cmd && callbacks.onCommand) {
      callbacks.onCommand(cmd, txt);
    }
  };

  manager.onStop = (res) => {
    const txt = (res && res.result) || '';
    if (txt && callbacks.onTranscript) {
      callbacks.onTranscript(txt);
    }
    const cmd = parseCommand(txt);
    if (cmd && callbacks.onCommand) {
      callbacks.onCommand(cmd, txt);
    }
    // 仍处于监听状态时自动续听下一段
    if (isListening) {
      restartTimer = setTimeout(() => {
        if (isListening && manager) {
          try {
            manager.start({ duration: 30000, lang: 'zh_CN' });
          } catch (e) {}
        }
      }, 250);
    }
  };

  manager.onError = (res) => {
    if (isListening) {
      restartTimer = setTimeout(() => {
        if (isListening && manager) {
          try {
            manager.start({ duration: 30000, lang: 'zh_CN' });
          } catch (e) {}
        }
      }, 600);
    }
    if (callbacks.onStatusChange) {
      callbacks.onStatusChange('error', (res && res.msg) || '语音识别重试中');
    }
  };
}

function startListening(opts = {}) {
  callbacks = {
    onCommand: opts.onCommand || null,
    onTranscript: opts.onTranscript || null,
    onStatusChange: opts.onStatusChange || null
  };

  const available = initPlugin();
  if (!available) {
    if (callbacks.onStatusChange) {
      callbacks.onStatusChange('fallback', '未绑定微信同声传译插件，已启用触控与模拟语音模式');
    }
    return false;
  }

  wx.authorize({
    scope: 'scope.record',
    success: () => {
      isListening = true;
      try {
        manager.start({ duration: 30000, lang: 'zh_CN' });
        if (callbacks.onStatusChange) {
          callbacks.onStatusChange('listening', '语音监听中：请说「开始」或「结束 / 停」');
        }
      } catch (e) {
        if (callbacks.onStatusChange) {
          callbacks.onStatusChange('fallback', '录音启动失败，请使用触控起停');
        }
      }
    },
    fail: () => {
      if (callbacks.onStatusChange) {
        callbacks.onStatusChange('denied', '未开启麦克风权限，请在设置中授权或使用触控起停');
      }
    }
  });
  return true;
}

function stopListening() {
  isListening = false;
  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }
  if (manager) {
    try {
      manager.stop();
    } catch (e) {}
  }
}

module.exports = {
  initPlugin,
  parseCommand,
  startListening,
  stopListening
};
