const storage = require('../../utils/storage');
const audio = require('../../utils/audio');
const voice = require('../../utils/voice');

const PRESETS = [
  { id: 'repeaters', name: '7/3 经典间歇', prepSec: 5, hangSec: 7, repRestSec: 3, reps: 6, sets: 4, setRestSec: 180 },
  { id: 'max', name: 'Max 10s 极限', prepSec: 5, hangSec: 10, repRestSec: 0, reps: 1, sets: 6, setRestSec: 180 },
  { id: 'endurance', name: '20/40 耐力挂', prepSec: 5, hangSec: 20, repRestSec: 40, reps: 4, sets: 3, setRestSec: 120 },
  { id: 'custom', name: '自定义', prepSec: 5, hangSec: 10, repRestSec: 5, reps: 4, sets: 3, setRestSec: 90 }
];

const PHASE_LABELS = {
  idle: '准备就绪',
  prep: '准备抓点',
  hang: '悬挂发力',
  rep_rest: '组内间歇',
  set_rest: '组间大休息',
  done: '训练完成'
};

const TEST_LABELS = {
  idle: '准备就绪',
  ready: '已就绪',
  running: '计时中',
  finished: '已记录'
};

const VOICE_BADGE_MAP = {
  idle: '语音待命',
  connecting: '连接中...',
  listening: '语音监听中',
  denied: '未开麦克风',
  config_missing: '语音未配置',
  error: '语音异常',
  fallback: '触控模式'
};

const HINT_READY = '请说「开始」启动计时';
const HINT_RUNNING = '请说「停/结束/啊/好」自动停表';

function resolveGripIllustration(gripText) {
  const text = String(gripText || '');
  if (/half\s*crimp|半扣|半开放/i.test(text)) {
    return {
      gripImage: '/images/grips/half-crimp.png',
      gripImageLabel: 'Half Crimp'
    };
  }
  if (/open\s*hand|开放/i.test(text)) {
    return {
      gripImage: '/images/grips/open-hand.png',
      gripImageLabel: 'Open Hand'
    };
  }
  return {
    gripImage: '',
    gripImageLabel: ''
  };
}

const DEFAULT_GRIP_VISUAL = resolveGripIllustration(storage.GRIP_TYPES[0]);

function detectDevtools() {
  try {
    const info = wx.getDeviceInfo ? wx.getDeviceInfo() : wx.getSystemInfoSync();
    return info && info.platform === 'devtools';
  } catch (e) {
    return false;
  }
}

Page({
  data: {
    mode: 'timer',
    isDevtools: false,

    // --- 间歇计时 ---
    presets: PRESETS,
    activePresetId: 'repeaters',
    prepSec: 5,
    hangSec: 7,
    repRestSec: 3,
    reps: 6,
    sets: 4,
    setRestSec: 180,
    soundOn: true,

    phase: 'idle',
    phaseLabel: PHASE_LABELS.idle,
    remainingSec: 5,
    phaseTotalSec: 5,
    phaseProgress: 0,
    displayTime: '05',
    currentSet: 1,
    currentRep: 1,
    running: false,

    // --- 指力测验 ---
    gripTypes: storage.GRIP_TYPES,
    gripIndex: 0,
    selectedGrip: storage.GRIP_TYPES[0],
    customGrip: '',
    gripImage: DEFAULT_GRIP_VISUAL.gripImage,
    gripImageLabel: DEFAULT_GRIP_VISUAL.gripImageLabel,
    loadOptions: storage.LOAD_OPTIONS,
    loadIndex: 0,
    selectedLoad: storage.LOAD_OPTIONS[0],

    testState: 'idle', // idle | ready | running | finished
    testStateLabel: TEST_LABELS.idle,
    testElapsedDisplay: '0.0',
    voiceStatus: 'idle', // idle | connecting | listening | denied | config_missing | error | fallback
    voiceBadgeText: VOICE_BADGE_MAP.idle,
    voiceHint: '',
    lastTranscript: '',
    hangTests: [],
    hangTestsTotal: 0,
    currentGripPB: '--'
  },

  intervalId: null,
  stopwatchId: null,
  testStartTs: 0,
  testStartTrigger: '手动触控',

  onLoad() {
    this.setData({ isDevtools: detectDevtools() });
  },

  onShow() {
    this.loadHangTests();
    storage.syncAllFromCloud().then((ok) => {
      if (ok) this.loadHangTests();
    });
  },

  onHide() {
    if (this.data.running) {
      this.pauseTimer();
    }
    // 弹出系统麦克风权限框或设置页时，部分 Android 机型会触发 onHide，此时不应误取消测验
    if (voice.isAuthorizing()) {
      return;
    }
    if (this.data.testState === 'ready' || this.data.testState === 'running') {
      this.cancelTest();
    }
  },

  onUnload() {
    this.clearAllTimers();
    voice.stopListening();
    wx.setKeepScreenOn({ keepScreenOn: false });
  },

  clearAllTimers() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    if (this.stopwatchId) {
      clearInterval(this.stopwatchId);
      this.stopwatchId = null;
    }
  },

  switchMode(e) {
    const mode = e.currentTarget.dataset.mode;
    if (mode === this.data.mode) return;
    if (this.data.running) this.pauseTimer();
    if (this.data.testState === 'ready' || this.data.testState === 'running') this.cancelTest();
    this.setData({ mode });
  },

  // ================= 间歇计时逻辑 =================
  formatSec(sec) {
    const s = Math.max(0, sec);
    if (s >= 60) {
      const m = Math.floor(s / 60);
      const r = String(s % 60).padStart(2, '0');
      return `${m}:${r}`;
    }
    return String(s).padStart(2, '0');
  },

  toggleSound() {
    this.setData({ soundOn: !this.data.soundOn });
  },

  selectPreset(e) {
    if (this.data.running) {
      wx.showToast({ title: '请先暂停或重置', icon: 'none' });
      return;
    }
    const id = e.currentTarget.dataset.id;
    const p = PRESETS.find((x) => x.id === id);
    if (!p) return;
    this.setData({
      activePresetId: id,
      prepSec: p.prepSec,
      hangSec: p.hangSec,
      repRestSec: p.repRestSec,
      reps: p.reps,
      sets: p.sets,
      setRestSec: p.setRestSec,
      phase: 'idle',
      phaseLabel: PHASE_LABELS.idle,
      remainingSec: p.prepSec,
      phaseTotalSec: p.prepSec,
      phaseProgress: 0,
      displayTime: this.formatSec(p.prepSec),
      currentSet: 1,
      currentRep: 1
    });
  },

  adjustParam(e) {
    if (this.data.running) {
      wx.showToast({ title: '计时中请先暂停', icon: 'none' });
      return;
    }
    const { field, delta } = e.currentTarget.dataset;
    const minVal = field === 'repRestSec' ? 0 : 1;
    const nextVal = Math.max(minVal, this.data[field] + Number(delta));
    const patch = { [field]: nextVal, activePresetId: 'custom' };
    if (field === 'prepSec' && this.data.phase === 'idle') {
      patch.remainingSec = nextVal;
      patch.phaseTotalSec = nextVal;
      patch.displayTime = this.formatSec(nextVal);
    }
    this.setData(patch);
  },

  startTimer() {
    if (this.data.running) return;
    wx.setKeepScreenOn({ keepScreenOn: true });

    if (this.data.phase === 'idle' || this.data.phase === 'done') {
      const prep = this.data.prepSec;
      this.setData({
        phase: 'prep',
        phaseLabel: PHASE_LABELS.prep,
        currentSet: 1,
        currentRep: 1,
        remainingSec: prep,
        phaseTotalSec: prep,
        phaseProgress: 0,
        displayTime: this.formatSec(prep),
        running: true
      });
      audio.play('tick', this.data.soundOn);
    } else {
      this.setData({ running: true });
    }

    this.clearAllTimers();
    this.intervalId = setInterval(() => this.onTimerTick(), 1000);
  },

  pauseTimer() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    this.setData({ running: false });
    wx.setKeepScreenOn({ keepScreenOn: false });
  },

  resetTimer() {
    this.pauseTimer();
    const prep = this.data.prepSec;
    this.setData({
      phase: 'idle',
      phaseLabel: PHASE_LABELS.idle,
      currentSet: 1,
      currentRep: 1,
      remainingSec: prep,
      phaseTotalSec: prep,
      phaseProgress: 0,
      displayTime: this.formatSec(prep)
    });
  },

  onTimerTick() {
    const nextSec = this.data.remainingSec - 1;
    if (nextSec > 0) {
      const total = Math.max(1, this.data.phaseTotalSec);
      const pct = Math.min(100, Math.round(((total - nextSec) / total) * 100));
      if (nextSec <= 3) {
        audio.play('tick', this.data.soundOn);
      }
      this.setData({
        remainingSec: nextSec,
        phaseProgress: pct,
        displayTime: this.formatSec(nextSec)
      });
      return;
    }
    this.advanceTimerPhase();
  },

  advanceTimerPhase() {
    const { phase, currentRep, reps, currentSet, sets, hangSec, repRestSec, setRestSec } = this.data;

    if (phase === 'prep' || phase === 'rep_rest' || phase === 'set_rest') {
      audio.play('start', this.data.soundOn);
      this.setData({
        phase: 'hang',
        phaseLabel: PHASE_LABELS.hang,
        remainingSec: hangSec,
        phaseTotalSec: hangSec,
        phaseProgress: 0,
        displayTime: this.formatSec(hangSec)
      });
      return;
    }

    if (phase === 'hang') {
      if (currentRep < reps) {
        const nextRep = currentRep + 1;
        if (repRestSec > 0) {
          audio.play('rest', this.data.soundOn);
          this.setData({
            phase: 'rep_rest',
            phaseLabel: PHASE_LABELS.rep_rest,
            currentRep: nextRep,
            remainingSec: repRestSec,
            phaseTotalSec: repRestSec,
            phaseProgress: 0,
            displayTime: this.formatSec(repRestSec)
          });
        } else {
          audio.play('start', this.data.soundOn);
          this.setData({
            currentRep: nextRep,
            remainingSec: hangSec,
            phaseTotalSec: hangSec,
            phaseProgress: 0,
            displayTime: this.formatSec(hangSec)
          });
        }
        return;
      }

      if (currentSet < sets) {
        audio.play('rest', this.data.soundOn);
        this.setData({
          phase: 'set_rest',
          phaseLabel: PHASE_LABELS.set_rest,
          currentSet: currentSet + 1,
          currentRep: 1,
          remainingSec: setRestSec,
          phaseTotalSec: setRestSec,
          phaseProgress: 0,
          displayTime: this.formatSec(setRestSec)
        });
        return;
      }

      // 全部组数完成
      this.pauseTimer();
      audio.play('done', this.data.soundOn);
      this.setData({
        phase: 'done',
        phaseLabel: PHASE_LABELS.done,
        remainingSec: 0,
        phaseProgress: 100,
        displayTime: '00'
      });
    }
  },

  // ================= 指力测验 + 语音控制逻辑 =================
  getEffectiveGrip() {
    const custom = (this.data.customGrip || '').trim();
    if (custom) return custom;
    return (this.data.selectedGrip || '').trim();
  },

  loadHangTests() {
    const allTests = storage.getHangTests();
    const grip = this.getEffectiveGrip();
    const best = grip
      ? allTests
        .filter((t) => t.grip === grip)
        .reduce((m, t) => Math.max(m, Number(t.durationSec) || 0), 0)
      : 0;
    this.setData({
      hangTests: allTests.slice(0, 10),
      hangTestsTotal: allTests.length,
      currentGripPB: best > 0 ? `${best.toFixed(1)}s` : '--'
    });
  },

  goToCalendar() {
    wx.switchTab({ url: '/pages/calendar/calendar' });
  },

  onGripChange(e) {
    const idx = Number(e.detail.value);
    const nextGrip = this.data.gripTypes[idx];
    const visual = resolveGripIllustration(nextGrip);
    this.setData({
      gripIndex: idx,
      selectedGrip: nextGrip,
      customGrip: '',
      gripImage: visual.gripImage,
      gripImageLabel: visual.gripImageLabel
    });
    this.loadHangTests();
  },

  onLoadChange(e) {
    const idx = Number(e.detail.value);
    this.setData({
      loadIndex: idx,
      selectedLoad: this.data.loadOptions[idx]
    });
  },

  onCustomGripInput(e) {
    const val = e.detail.value || '';
    const trimmed = val.trim();
    // 自定义与下拉选项互斥：只要输入了自定义内容，立刻清空下拉选项
    const nextSelectedGrip = val.length > 0 ? '' : this.data.selectedGrip;
    const effective = trimmed || nextSelectedGrip;
    const visual = resolveGripIllustration(effective);
    this.setData({
      customGrip: val,
      selectedGrip: nextSelectedGrip,
      gripImage: visual.gripImage,
      gripImageLabel: visual.gripImageLabel
    });
    this.loadHangTests();
  },

  startVoiceSession(expectedAction) {
    voice.startListening({
      expectedAction,
      onTranscript: (txt) => {
        if (this.data.testState === 'ready' || this.data.testState === 'running') {
          this.setData({ lastTranscript: txt });
        }
      },
      onStatusChange: (code, msg) => {
        if (this.data.testState !== 'ready' && this.data.testState !== 'running') {
          return;
        }
        const defaultHint = this.data.testState === 'running' ? HINT_RUNNING : HINT_READY;
        const nextHint = (code === 'listening' || code === 'connecting') ? defaultHint : (msg || defaultHint);
        this.setData({
          voiceStatus: code || 'fallback',
          voiceBadgeText: VOICE_BADGE_MAP[code] || VOICE_BADGE_MAP.fallback,
          voiceHint: nextHint
        });
      },
      onCommand: (cmd) => {
        if (cmd === 'start' && this.data.testState === 'ready') {
          this.startTestStopwatch('语音控制');
        } else if (cmd === 'stop' && this.data.testState === 'running') {
          this.stopTestStopwatch('语音控制');
        }
      }
    });
  },

  enterTestReady() {
    if (!this.getEffectiveGrip()) {
      wx.showToast({ title: '请选择或输入悬挂方式', icon: 'none' });
      return;
    }
    wx.setKeepScreenOn({ keepScreenOn: true });

    this.setData({
      testState: 'ready',
      testStateLabel: TEST_LABELS.ready,
      testElapsedDisplay: '0.0',
      lastTranscript: '',
      voiceStatus: 'connecting',
      voiceBadgeText: VOICE_BADGE_MAP.connecting,
      voiceHint: HINT_READY
    });

    this.startVoiceSession('start');
  },

  async openMicSetting() {
    const granted = await voice.openRecordSetting();
    if (granted && (this.data.testState === 'ready' || this.data.testState === 'running')) {
      const nextExpected = this.data.testState === 'running' ? 'stop' : 'start';
      this.startVoiceSession(nextExpected);
      wx.showToast({ title: '麦克风已开启', icon: 'success' });
    } else if (!granted) {
      wx.showToast({ title: '仍未开启麦克风权限', icon: 'none' });
    }
  },

  startTestStopwatch(triggerMode = '手动触控') {
    if (this.data.testState !== 'ready') return;
    // 仅在语音未在录音监听时播放音效，防止录音中断与回采
    if (this.data.voiceStatus !== 'listening' && this.data.voiceStatus !== 'connecting') {
      audio.play('start', this.data.soundOn);
    }

    // 推进语音游标并切换到只监听停止口令，防止残留文本误触
    voice.setExpectedAction('stop');

    this.testStartTs = Date.now();
    this.testStartTrigger = triggerMode;

    this.setData({
      testState: 'running',
      testStateLabel: TEST_LABELS.running,
      voiceHint: HINT_RUNNING
    });

    if (this.stopwatchId) clearInterval(this.stopwatchId);
    this.stopwatchId = setInterval(() => {
      const elapsed = (Date.now() - this.testStartTs) / 1000;
      this.setData({ testElapsedDisplay: elapsed.toFixed(1) });
    }, 100);
  },

  resolveFinalTriggerMode(startMode, stopMode) {
    if (startMode === '模拟调试' || stopMode === '模拟调试') return '模拟调试';
    if (startMode === '语音控制' && stopMode === '语音控制') return '语音控制';
    if (startMode === '语音控制' || stopMode === '语音控制') return '语音/触控';
    return '手动触控';
  },

  async stopTestStopwatch(triggerMode = '手动触控') {
    if (this.data.testState !== 'running') return;
    if (this.stopwatchId) {
      clearInterval(this.stopwatchId);
      this.stopwatchId = null;
    }

    // 先彻底停止录音与语音流，再播放完成音效
    voice.stopListening();
    wx.setKeepScreenOn({ keepScreenOn: false });

    const elapsedSec = Math.max(0.1, Math.round(((Date.now() - this.testStartTs) / 1000) * 10) / 10);
    audio.play('done', this.data.soundOn);

    const finalTrigger = this.resolveFinalTriggerMode(this.testStartTrigger, triggerMode);

    this.setData({
      testState: 'finished',
      testStateLabel: TEST_LABELS.finished,
      testElapsedDisplay: elapsedSec.toFixed(1),
      voiceStatus: 'idle',
      voiceBadgeText: VOICE_BADGE_MAP.idle,
      voiceHint: ''
    });

    try {
      await storage.addHangTest({
        grip: this.getEffectiveGrip(),
        load: this.data.selectedLoad,
        durationSec: elapsedSec,
        triggerMode: finalTrigger
      });
      this.loadHangTests();
      wx.showToast({ title: `已记录 ${elapsedSec.toFixed(1)}s`, icon: 'success' });
    } catch (err) {
      console.error('[hangboard] addHangTest failed:', err);
      wx.showToast({ title: '云端保存失败', icon: 'none' });
    }
  },

  manualStartTest() {
    this.startTestStopwatch('手动触控');
  },

  manualStopTest() {
    this.stopTestStopwatch('手动触控');
  },

  onStageTap() {
    if (this.data.testState === 'ready') {
      this.startTestStopwatch('手动触控');
    } else if (this.data.testState === 'running') {
      this.stopTestStopwatch('手动触控');
    }
  },

  simulateVoice(e) {
    const word = e.currentTarget.dataset.word;
    this.setData({ lastTranscript: `${word}（开发模拟）` });
    const expected = this.data.testState === 'running' ? 'stop' : 'start';
    const cmd = voice.parseCommand(word, expected);
    if (cmd === 'start' && this.data.testState === 'ready') {
      this.startTestStopwatch('模拟调试');
    } else if (cmd === 'stop' && this.data.testState === 'running') {
      this.stopTestStopwatch('模拟调试');
    }
  },

  cancelTest() {
    if (this.stopwatchId) {
      clearInterval(this.stopwatchId);
      this.stopwatchId = null;
    }
    voice.stopListening();
    wx.setKeepScreenOn({ keepScreenOn: false });
    this.setData({
      testState: 'idle',
      testStateLabel: TEST_LABELS.idle,
      testElapsedDisplay: '0.0',
      lastTranscript: '',
      voiceStatus: 'idle',
      voiceBadgeText: VOICE_BADGE_MAP.idle,
      voiceHint: ''
    });
  },

  deleteTest(e) {
    const id = e.currentTarget.dataset.id;
    wx.showModal({
      title: '删除测验记录',
      content: '确认从云端删除这条指力测验成绩吗？',
      success: async (res) => {
        if (res.confirm) {
          try {
            await storage.deleteHangTest(id);
            this.loadHangTests();
            wx.showToast({ title: '已删除', icon: 'success' });
          } catch (err) {
            console.error('[hangboard] deleteHangTest failed:', err);
            wx.showToast({ title: '云端删除失败', icon: 'none' });
          }
        }
      }
    });
  }
});
