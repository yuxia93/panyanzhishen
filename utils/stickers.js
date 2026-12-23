/**
 * 攀岩贴纸图鉴与贴纸板分页槽位配置（共 33 款，每页 20 个随机防重叠槽位：5 列 × 4 行）
 */

const PAGE_CAPACITY = 20;
const GRID_COLS = 5;
const GRID_ROWS = 4;

const STICKER_LIST = [
  { key: '01_hold', name: '粉色岩点', path: '/images/stickers/01_hold.png' },
  { key: '02_chalkbag', name: '复古粉袋', path: '/images/stickers/02_chalkbag.png' },
  { key: '03_shoe', name: '攀岩鞋', path: '/images/stickers/03_shoe.png' },
  { key: '04_carabiner', name: '主锁', path: '/images/stickers/04_carabiner.png' },
  { key: '05_quickdraw', name: '快挂', path: '/images/stickers/05_quickdraw.png' },
  { key: '06_rope', name: '动力绳', path: '/images/stickers/06_rope.png' },
  { key: '07_harness', name: '安全带', path: '/images/stickers/07_harness.png' },
  { key: '08_crashpad', name: '抱石垫', path: '/images/stickers/08_crashpad.png' },
  { key: '09_hangboard', name: '指力板', path: '/images/stickers/09_hangboard.png' },
  { key: '10_brush', name: '岩点刷', path: '/images/stickers/10_brush.png' },
  { key: '11_tape', name: '手指白贴', path: '/images/stickers/11_tape.png' },
  { key: '13_climber_boy', name: '元气岩友', path: '/images/stickers/13_climber_boy.png' },
  { key: '14_climber_girl', name: '酷飒岩友', path: '/images/stickers/14_climber_girl.png' },
  { key: '15_climber_hang', name: '挂板大神', path: '/images/stickers/15_climber_hang.png' },
  { key: '16_ape_monkey', name: '正猿指灵猴', path: '/images/stickers/16_ape_monkey.png' },
  { key: '17_flash_bolt', name: '一闪而过', path: '/images/stickers/17_flash_bolt.png' },
  { key: '18_trophy', name: '完攀奖杯', path: '/images/stickers/18_trophy.png' },
  { key: '19_snow_peak', name: '雪山之巅', path: '/images/stickers/19_snow_peak.png' },
  { key: '20_boulder_rock', name: '野外巨石', path: '/images/stickers/20_boulder_rock.png' },
  { key: '21_pine_tree', name: '松林岩场', path: '/images/stickers/21_pine_tree.png' },
  { key: '22_campfire', name: '岩场篝火', path: '/images/stickers/22_campfire.png' },
  { key: 'c4_0.3', name: 'C4 #0.3', path: '/images/stickers/c4_0.3.png' },
  { key: 'c4_0.4', name: 'C4 #0.4', path: '/images/stickers/c4_0.4.png' },
  { key: 'c4_0.5', name: 'C4 #0.5', path: '/images/stickers/c4_0.5.png' },
  { key: 'c4_0.75', name: 'C4 #0.75', path: '/images/stickers/c4_0.75.png' },
  { key: 'c4_1', name: 'C4 #1', path: '/images/stickers/c4_1.png' },
  { key: 'c4_2', name: 'C4 #2', path: '/images/stickers/c4_2.png' },
  { key: 'c4_3', name: 'C4 #3', path: '/images/stickers/c4_3.png' },
  { key: 'c4_4', name: 'C4 #4', path: '/images/stickers/c4_4.png' },
  { key: 'c4_5', name: 'C4 #5', path: '/images/stickers/c4_5.png' },
  { key: 'c4_6', name: 'C4 #6', path: '/images/stickers/c4_6.png' },
  { key: 'c4_7', name: 'C4 #7', path: '/images/stickers/c4_7.png' },
  { key: 'c4_8', name: 'C4 #8', path: '/images/stickers/c4_8.png' }
];

const STICKER_MAP = {};
STICKER_LIST.forEach((item) => {
  STICKER_MAP[item.key] = item;
});

function getStickerMeta(key) {
  return STICKER_MAP[key] || {
    key: String(key || ''),
    name: '攀岩贴纸',
    path: '/images/stickers/01_hold.png'
  };
}

/**
 * 将已贴记录（含槽位 0..19 与随机微偏移）转换为贴纸板上的百分比定位与旋转样式
 * 5 列 × 4 行，每格宽 20%、高 25%，叠加轻量随机偏移与倾角，既有手贴散落感又永不重叠出界
 */
function buildPlacedViewItem(rec, newlyPlacedId = '') {
  const meta = getStickerMeta(rec.k || rec.key);
  const slot = Math.max(0, Math.min(PAGE_CAPACITY - 1, Number(rec.s) || 0));
  const col = slot % GRID_COLS;
  const row = Math.floor(slot / GRID_COLS);
  const dx = Math.max(-14, Math.min(14, Number(rec.x) || 0));
  const dy = Math.max(-16, Math.min(16, Number(rec.y) || 0));
  const rot = Math.max(-15, Math.min(15, Number(rec.r) || 0));

  const leftPct = (col + 0.5) * (100 / GRID_COLS);
  const topPct = (row + 0.5) * (100 / GRID_ROWS);
  const uid = rec.id || `${rec.p}_${slot}_${rec.t || 0}`;

  return {
    id: uid,
    key: meta.key,
    name: meta.name,
    path: meta.path,
    page: Number(rec.p) || 0,
    slot,
    rot,
    isNew: Boolean(newlyPlacedId && uid === newlyPlacedId),
    posStyle: `left: calc(${leftPct.toFixed(2)}% + ${dx}rpx); top: calc(${topPct.toFixed(2)}% + ${dy}rpx);`,
    rotStyle: `transform: rotate(${rot}deg);`
  };
}

function buildUnplacedList(unplacedMap) {
  const map = unplacedMap && typeof unplacedMap === 'object' ? unplacedMap : {};
  const list = [];
  STICKER_LIST.forEach((meta) => {
    const count = Number(map[meta.key]) || 0;
    if (count > 0) {
      list.push({
        key: meta.key,
        name: meta.name,
        path: meta.path,
        count
      });
    }
  });
  return list;
}

function calcTotalUnplaced(unplacedMap) {
  const map = unplacedMap && typeof unplacedMap === 'object' ? unplacedMap : {};
  return Object.values(map).reduce((sum, n) => sum + Math.max(0, Number(n) || 0), 0);
}

module.exports = {
  PAGE_CAPACITY,
  GRID_COLS,
  GRID_ROWS,
  STICKER_LIST,
  STICKER_MAP,
  getStickerMeta,
  buildPlacedViewItem,
  buildUnplacedList,
  calcTotalUnplaced
};
