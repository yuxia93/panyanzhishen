const SOUNDS = {
  tick: '/audio/tick.wav',
  start: '/audio/start.wav',
  rest: '/audio/rest.wav',
  done: '/audio/done.wav'
};

const pool = {};

function getContext(name) {
  if (!pool[name]) {
    const ctx = wx.createInnerAudioContext();
    ctx.src = SOUNDS[name];
    ctx.obeyMuteSwitch = false;
    pool[name] = ctx;
  }
  return pool[name];
}

function play(name, enabled = true) {
  if (!enabled || !SOUNDS[name]) return;
  try {
    const ctx = getContext(name);
    ctx.stop();
    ctx.play();
  } catch (e) {
    // Ignore audio errors on simulator edge cases
  }
}

function destroyAll() {
  Object.keys(pool).forEach((k) => {
    try {
      pool[k].destroy();
    } catch (e) {}
    delete pool[k];
  });
}

module.exports = {
  play,
  destroyAll
};
