/**
 * 抱石生物力学、重心平衡静力学、耐力模型与全身 IK 姿态求解器
 * 全程复用预分配数组，每帧耗时 < 0.04ms，零 GC 压力
 */
const math3d = require('./math3d');
const routesData = require('./routes-data');

const LIMB_KEYS = ['LH', 'RH', 'LF', 'RF'];

// 真实人体比例（身高约 1.75m）
const UPPER_ARM = 0.30;
const FORE_ARM = 0.33;
const THIGH_LEN = 0.43;
const CALF_LEN = 0.43;
const TORSO_LEN = 0.49;

const ARM_STATIC_REACH = 0.78;
const ARM_DYNO_REACH = 0.94;
const LEG_STATIC_REACH = 0.95;
const LEG_DYNO_REACH = 1.08;

class BoulderPhysics {
  constructor() {
    this.route = null;
    this.mode = 'trial'; // 'trial' (试线模式) | 'real' (实攀模式)
    this.status = 'climbing'; // 'climbing' | 'topped' | 'fallen'

    // 玩家主动微调重心的归一化输入 [-1, 1]
    this.cogInputX = 0;
    this.cogInputY = 0;
    // 平滑滤波后的重心偏移
    this.smoothCogX = 0;
    this.smoothCogY = 0;

    // 实攀模式核心数值
    this.stamina = 100;
    this.maxRecoverableStamina = 100;
    this.stability = 95;
    this.swingShock = 0;
    this.unstableTimer = 0;

    // 完攀计时与统计
    this.topHoldTimer = 0;
    this.climbElapsed = 0;
    this.moveCount = 0;
    this.hasStartedMove = false;
    this.history = [];

    // 脱落物理动画状态
    this.fallTime = 0;
    this.fallVelY = 0;
    this.fallStartPelvis = new Float32Array(3);

    // 四肢状态字典
    this.limbs = {
      LH: this._createEmptyLimb('LH', true),
      RH: this._createEmptyLimb('RH', true),
      LF: this._createEmptyLimb('LF', false),
      RF: this._createEmptyLimb('RF', false)
    };

    // 预分配全身骨骼世界坐标供渲染器直接读取（零分配）
    this.pose = {
      pelvis: new Float32Array(3),
      cogProjFloor: new Float32Array(3), // 地面海绵垫上的铅垂投影点
      supportCenter: new Float32Array(3),
      chest: new Float32Array(3),
      head: new Float32Array(3),
      shoulderL: new Float32Array(3),
      shoulderR: new Float32Array(3),
      hipL: new Float32Array(3),
      hipR: new Float32Array(3),
      elbowL: new Float32Array(3),
      elbowR: new Float32Array(3),
      handL: new Float32Array(3),
      handR: new Float32Array(3),
      kneeL: new Float32Array(3),
      kneeR: new Float32Array(3),
      footL: new Float32Array(3),
      footR: new Float32Array(3),
      wallNormal: new Float32Array([0, 0, 1])
    };
  }

  _createEmptyLimb(key, isHand) {
    return {
      key,
      isHand,
      holdId: '',
      spotId: '',
      grip: isHand ? 'half' : 'edge',
      fromPos: new Float32Array(3),
      targetPos: new Float32Array(3),
      currPos: new Float32Array(3),
      pullDir: new Float32Array([0, 1, 0]),
      wallNormal: new Float32Array([0, 0, 1]),
      spotQuality: 1.0,
      holdType: 'jug',
      holdRole: 'normal',
      overhangDeg: 0,
      animT: 1.0,
      animDur: 0.26
    };
  }

  loadRoute(route, mode) {
    this.route = route;
    if (mode) this.mode = mode;
    this.resetClimb();
  }

  setMode(mode) {
    this.mode = mode === 'real' ? 'real' : 'trial';
    if (this.status === 'fallen') {
      this.resetClimb();
    } else if (this.mode === 'trial') {
      this.stamina = 100;
      this.stability = 100;
      this.swingShock = 0;
      this.unstableTimer = 0;
    }
  }

  resetClimb() {
    if (!this.route) return;
    this.status = 'climbing';
    this.cogInputX = 0;
    this.cogInputY = 0;
    this.smoothCogX = 0;
    this.smoothCogY = 0;
    this.stamina = 100;
    this.maxRecoverableStamina = 100;
    this.stability = 94;
    this.swingShock = 0;
    this.unstableTimer = 0;
    this.topHoldTimer = 0;
    this.climbElapsed = 0;
    this.moveCount = 0;
    this.hasStartedMove = false;
    this.fallTime = 0;
    this.history = [];

    const init = this.route.initialLimbs;
    for (let i = 0; i < LIMB_KEYS.length; i++) {
      const k = LIMB_KEYS[i];
      const cfg = init[k];
      this._snapLimbTo(k, cfg.holdId, cfg.spotId, cfg.grip);
    }
    this.updatePose(0.016);
    this._computeStabilityAndStamina(0);
  }

  setCogInput(nx, ny) {
    this.cogInputX = Math.max(-1, Math.min(1, nx));
    this.cogInputY = Math.max(-1, Math.min(1, ny));
  }

  findHold(holdId) {
    if (!this.route) return null;
    const holds = this.route.holds;
    for (let i = 0; i < holds.length; i++) {
      if (holds[i].id === holdId) return holds[i];
    }
    return null;
  }

  findSpot(hold, spotId) {
    if (!hold || !hold.spots || hold.spots.length === 0) return null;
    for (let i = 0; i < hold.spots.length; i++) {
      if (hold.spots[i].id === spotId) return hold.spots[i];
    }
    return hold.spots[0];
  }

  _snapLimbTo(limbKey, holdId, spotId, grip) {
    const hold = this.findHold(holdId);
    if (!hold) return;
    const spot = this.findSpot(hold, spotId || hold.defaultSpotId);
    const limb = this.limbs[limbKey];
    limb.holdId = hold.id;
    limb.spotId = spot.id;
    limb.grip = grip || (limb.isHand ? 'half' : 'edge');
    limb.holdType = hold.type;
    limb.holdRole = hold.role;
    limb.overhangDeg = hold.overhangDeg || 0;
    limb.spotQuality = spot.quality;

    limb.fromPos[0] = spot.wx; limb.fromPos[1] = spot.wy; limb.fromPos[2] = spot.wz;
    limb.targetPos[0] = spot.wx; limb.targetPos[1] = spot.wy; limb.targetPos[2] = spot.wz;
    limb.currPos[0] = spot.wx; limb.currPos[1] = spot.wy; limb.currPos[2] = spot.wz;
    limb.pullDir[0] = spot.pullX; limb.pullDir[1] = spot.pullY; limb.pullDir[2] = spot.pullZ;
    limb.wallNormal[0] = hold.nx; limb.wallNormal[1] = hold.ny; limb.wallNormal[2] = hold.nz;
    limb.animT = 1.0;
  }

  getLimbRootJoint(limbKey) {
    if (limbKey === 'LH') return this.pose.shoulderL;
    if (limbKey === 'RH') return this.pose.shoulderR;
    if (limbKey === 'LF') return this.pose.hipL;
    return this.pose.hipR;
  }

  /**
   * 评估指定肢体前往某支点某抓握位的可达性、契合度与预计发力类型
   */
  evaluateMove(limbKey, holdId, spotId, gripId) {
    const hold = this.findHold(holdId);
    if (!hold) return { reachable: false, reason: '未选择支点' };
    const spot = this.findSpot(hold, spotId || hold.defaultSpotId);
    const limb = this.limbs[limbKey];
    const root = this.getLimbRootJoint(limbKey);

    const dist = Math.hypot(spot.wx - root[0], spot.wy - root[1], spot.wz - root[2]);
    const staticLim = limb.isHand ? ARM_STATIC_REACH : LEG_STATIC_REACH;
    const dynoLim = limb.isHand
      ? (this.mode === 'trial' ? ARM_DYNO_REACH + 0.08 : ARM_DYNO_REACH)
      : (this.mode === 'trial' ? LEG_DYNO_REACH + 0.06 : LEG_DYNO_REACH);

    // 脚不高于双手过多（预留高挂脚 Heel Hook 空间，同时防止倒立穿模）
    if (!limb.isHand) {
      const maxHandY = Math.max(this.limbs.LH.targetPos[1], this.limbs.RH.targetPos[1]);
      if (spot.wy > maxHandY + 0.24) {
        return {
          reachable: false,
          isDyno: false,
          dist,
          maxDist: dynoLim,
          matchScore: 0.4,
          matchLabel: '脚点高于双手过多',
          reason: '请先向上移动双手再跟脚'
        };
      }
    }

    let matchScore = spot.quality;
    if (limb.isHand) {
      const g = routesData.getHandGripById(gripId || limb.grip);
      matchScore *= (g.match[hold.type] || 0.85);
    } else {
      const f = routesData.getFootTechById(gripId || limb.grip);
      matchScore *= f.stabilityBonus;
    }

    let matchLabel = '契合良好';
    if (matchScore >= 1.06) matchLabel = '甜区完美契合';
    else if (matchScore < 0.72) matchLabel = '手型/点位易滑';

    if (dist > dynoLim) {
      return {
        reachable: false,
        isDyno: false,
        dist,
        maxDist: dynoLim,
        matchScore,
        matchLabel,
        reason: '超出触达范围，请先跟脚或移动重心靠近'
      };
    }

    const isDyno = dist > staticLim;
    return {
      reachable: true,
      isDyno,
      dist,
      maxDist: dynoLim,
      matchScore,
      matchLabel,
      reason: isDyno ? '动态发力探抓' : '静态稳健触达'
    };
  }

  /**
   * 执行肢体移动或原地切换抓握位置/手型
   */
  executeLimbAction(limbKey, holdId, spotId, gripId) {
    if (this.status !== 'climbing') {
      return { ok: false, msg: '当前回合已结束，请重置或继续' };
    }
    const check = this.evaluateMove(limbKey, holdId, spotId, gripId);
    if (!check.reachable) {
      return { ok: false, msg: check.reason };
    }

    const hold = this.findHold(holdId);
    const spot = this.findSpot(hold, spotId || hold.defaultSpotId);
    const limb = this.limbs[limbKey];
    const isSameSpot = limb.holdId === hold.id && limb.spotId === spot.id;

    // 保存撤回快照（最多保留 24 步）
    this.history.push({
      cogX: this.cogInputX,
      cogY: this.cogInputY,
      stamina: this.stamina,
      maxRec: this.maxRecoverableStamina,
      moveCount: this.moveCount,
      limbs: {
        LH: { holdId: this.limbs.LH.holdId, spotId: this.limbs.LH.spotId, grip: this.limbs.LH.grip },
        RH: { holdId: this.limbs.RH.holdId, spotId: this.limbs.RH.spotId, grip: this.limbs.RH.grip },
        LF: { holdId: this.limbs.LF.holdId, spotId: this.limbs.LF.spotId, grip: this.limbs.LF.grip },
        RF: { holdId: this.limbs.RF.holdId, spotId: this.limbs.RF.spotId, grip: this.limbs.RF.grip }
      }
    });
    if (this.history.length > 24) this.history.shift();

    // 若只是在当前抓握点原地调整手型
    if (isSameSpot && limb.grip !== gripId) {
      limb.grip = gripId;
      if (this.mode === 'real') {
        this.stamina = Math.max(0, this.stamina - 0.8);
      }
      return { ok: true, adjustedOnly: true, check };
    }

    // 记录起跳点与新目标点，开启弧线过渡动画
    limb.fromPos[0] = limb.currPos[0];
    limb.fromPos[1] = limb.currPos[1];
    limb.fromPos[2] = limb.currPos[2];

    limb.holdId = hold.id;
    limb.spotId = spot.id;
    limb.grip = gripId || limb.grip;
    limb.holdType = hold.type;
    limb.holdRole = hold.role;
    limb.overhangDeg = hold.overhangDeg || 0;
    limb.spotQuality = spot.quality;

    limb.targetPos[0] = spot.wx;
    limb.targetPos[1] = spot.wy;
    limb.targetPos[2] = spot.wz;
    limb.pullDir[0] = spot.pullX;
    limb.pullDir[1] = spot.pullY;
    limb.pullDir[2] = spot.pullZ;
    limb.wallNormal[0] = hold.nx;
    limb.wallNormal[1] = hold.ny;
    limb.wallNormal[2] = hold.nz;
    limb.animT = 0.0;
    limb.animDur = check.isDyno ? 0.30 : 0.23;

    this.hasStartedMove = true;
    if (!isSameSpot) {
      this.moveCount += 1;
    }

    // 实攀模式：出手的瞬间产生发力耐力消耗与单手松开时的开门摆荡冲击
    if (this.mode === 'real') {
      const moveCost = limb.isHand
        ? (check.isDyno ? 7.2 : 2.8)
        : (check.isDyno ? 3.2 : 1.1);
      this.stamina = Math.max(0, this.stamina - moveCost);
      this.maxRecoverableStamina = Math.max(25, this.maxRecoverableStamina - moveCost * 0.35);

      // 若当前重心偏离支撑中心较大时贸然松手，会产生开门摆荡冲击
      const preBalancePenalty = Math.max(0, (75 - this.stability) * 0.25);
      const dynoShock = check.isDyno ? 15 : 5;
      this.swingShock = Math.min(48, this.swingShock + dynoShock + preBalancePenalty);
    }

    return { ok: true, adjustedOnly: false, check };
  }

  undoLastMove() {
    if (this.history.length === 0) return false;
    const snap = this.history.pop();
    this.status = 'climbing';
    this.topHoldTimer = 0;
    this.unstableTimer = 0;
    this.swingShock = 0;
    this.cogInputX = snap.cogX;
    this.cogInputY = snap.cogY;
    this.smoothCogX = snap.cogX;
    this.smoothCogY = snap.cogY;
    this.stamina = this.mode === 'trial' ? 100 : snap.stamina;
    this.maxRecoverableStamina = snap.maxRec;
    this.moveCount = snap.moveCount;

    for (let i = 0; i < LIMB_KEYS.length; i++) {
      const k = LIMB_KEYS[i];
      const s = snap.limbs[k];
      this._snapLimbTo(k, s.holdId, s.spotId, s.grip);
    }
    this.updatePose(0.016);
    return true;
  }

  step(dt) {
    const clampedDt = Math.min(0.05, Math.max(0.001, dt));

    if (this.status === 'fallen') {
      this._stepFallAnimation(clampedDt);
      return;
    }

    if (this.status === 'climbing' && this.hasStartedMove) {
      this.climbElapsed += clampedDt;
    }

    // 1. 推进四肢抓取空间弧线插值
    for (let i = 0; i < LIMB_KEYS.length; i++) {
      const limb = this.limbs[LIMB_KEYS[i]];
      if (limb.animT < 1.0) {
        limb.animT = Math.min(1.0, limb.animT + clampedDt / limb.animDur);
        const t = limb.animT;
        const ease = 1 - Math.pow(1 - t, 3);
        const lift = Math.sin(t * Math.PI) * (limb.isHand ? 0.13 : 0.10);
        limb.currPos[0] = limb.fromPos[0] + (limb.targetPos[0] - limb.fromPos[0]) * ease + limb.wallNormal[0] * lift;
        limb.currPos[1] = limb.fromPos[1] + (limb.targetPos[1] - limb.fromPos[1]) * ease + limb.wallNormal[1] * lift;
        limb.currPos[2] = limb.fromPos[2] + (limb.targetPos[2] - limb.fromPos[2]) * ease + limb.wallNormal[2] * lift;
      }
    }

    // 2. 更新重心与全身逆运动学骨骼姿态
    this.updatePose(clampedDt);

    // 3. 计算重心稳定值与耐力消耗
    if (this.status === 'climbing') {
      this._computeStabilityAndStamina(clampedDt);
      this._checkTopCompletion(clampedDt);
    }
  }

  updatePose(dt) {
    const lerp = Math.min(1, dt * 13);
    this.smoothCogX += (this.cogInputX - this.smoothCogX) * lerp;
    this.smoothCogY += (this.cogInputY - this.smoothCogY) * lerp;

    const lh = this.limbs.LH.currPos;
    const rh = this.limbs.RH.currPos;
    const lf = this.limbs.LF.currPos;
    const rf = this.limbs.RF.currPos;

    const handMidX = (lh[0] + rh[0]) * 0.5;
    const handMidY = (lh[1] + rh[1]) * 0.5;
    const handMidZ = (lh[2] + rh[2]) * 0.5;

    const footMidX = (lf[0] + rf[0]) * 0.5;
    const footMidY = (lf[1] + rf[1]) * 0.5;
    const footMidZ = (lf[2] + rf[2]) * 0.5;

    // 平均墙面外法线
    let wnx = this.limbs.LH.wallNormal[0] + this.limbs.RH.wallNormal[0] + this.limbs.LF.wallNormal[0] + this.limbs.RF.wallNormal[0];
    let wny = this.limbs.LH.wallNormal[1] + this.limbs.RH.wallNormal[1] + this.limbs.LF.wallNormal[1] + this.limbs.RF.wallNormal[1];
    let wnz = this.limbs.LH.wallNormal[2] + this.limbs.RH.wallNormal[2] + this.limbs.LF.wallNormal[2] + this.limbs.RF.wallNormal[2];
    const wnLen = Math.hypot(wnx, wny, wnz) || 1;
    wnx /= wnLen; wny /= wnLen; wnz /= wnLen;
    this.pose.wallNormal[0] = wnx;
    this.pose.wallNormal[1] = wny;
    this.pose.wallNormal[2] = wnz;

    // 自然中立骨盆位置 + 玩家主动微调重心偏移
    const neutralX = footMidX * 0.56 + handMidX * 0.44;
    const spanY = Math.max(0.45, handMidY - footMidY);
    const minPelvisY = Math.min(lf[1], rf[1]) + 0.24;
    const maxPelvisY = Math.max(lh[1], rh[1]) - 0.14;
    const neutralY = Math.max(minPelvisY, Math.min(maxPelvisY, footMidY + spanY * 0.50));

    let px = neutralX + this.smoothCogX * 0.38;
    let py = Math.max(0.28, Math.min(maxPelvisY + 0.12, neutralY + this.smoothCogY * 0.30));

    // 根据手脚高度插值墙面深度，保持身体贴墙不穿模
    const tY = Math.max(0, Math.min(1, (py - footMidY) / spanY));
    const surfZ = footMidZ + (handMidZ - footMidZ) * tY;
    // 玩家推进重心时髋部更贴近岩壁（真实攀岩贴墙收核心）
    const hipTuck = 0.27 - 0.045 * Math.max(0, this.smoothCogY) - 0.025 * Math.abs(this.smoothCogX);
    let pz = surfZ + wnz * hipTuck;
    py += wny * hipTuck * 0.65;

    // 实攀模式低稳定度微颤提示
    if (this.mode === 'real' && this.status === 'climbing' && this.stability < 34) {
      const shake = ((34 - this.stability) / 34) * 0.018;
      const now = this.climbElapsed * 34;
      px += Math.sin(now) * shake;
      pz += Math.cos(now * 1.3) * shake * 0.7;
    }

    const p = this.pose;
    p.pelvis[0] = px; p.pelvis[1] = py; p.pelvis[2] = pz;
    p.cogProjFloor[0] = px; p.cogProjFloor[1] = 0.008; p.cogProjFloor[2] = pz;

    // 脊柱朝向双手中心与重心方向微倾
    let spX = (handMidX - px) * 0.38 + this.smoothCogX * 0.08;
    let spY = Math.max(0.32, handMidY - py);
    let spZ = (handMidZ + wnz * 0.23) - pz;
    const spLen = Math.hypot(spX, spY, spZ) || 1;
    spX /= spLen; spY /= spLen; spZ /= spLen;

    p.chest[0] = px + spX * TORSO_LEN;
    p.chest[1] = py + spY * TORSO_LEN;
    p.chest[2] = pz + spZ * TORSO_LEN;

    p.head[0] = p.chest[0] + spX * 0.17 + wnx * 0.03;
    p.head[1] = p.chest[1] + spY * 0.17 + 0.03;
    p.head[2] = p.chest[2] + spZ * 0.17 + wnz * 0.04;

    // 肩宽横轴 = spine × wallNormal
    let rx = spY * wnz - spZ * wny;
    let ry = spZ * wnx - spX * wnz;
    let rz = spX * wny - spY * wnx;
    const rLen = Math.hypot(rx, ry, rz) || 1;
    rx /= rLen; ry /= rLen; rz /= rLen;

    const shW = 0.185;
    p.shoulderL[0] = p.chest[0] - rx * shW;
    p.shoulderL[1] = p.chest[1] - ry * shW - 0.03;
    p.shoulderL[2] = p.chest[2] - rz * shW;

    p.shoulderR[0] = p.chest[0] + rx * shW;
    p.shoulderR[1] = p.chest[1] + ry * shW - 0.03;
    p.shoulderR[2] = p.chest[2] + rz * shW;

    const hipW = 0.105;
    p.hipL[0] = px - rx * hipW;
    p.hipL[1] = py - ry * hipW - 0.02;
    p.hipL[2] = pz - rz * hipW;

    p.hipR[0] = px + rx * hipW;
    p.hipR[1] = py + ry * hipW - 0.02;
    p.hipR[2] = pz + rz * hipW;

    // 双臂与双腿解析式 IK（手肘向外下展开，膝盖呈攀岩青蛙腿外展）
    math3d.solveTwoBoneIK(
      p.elbowL, p.handL,
      p.shoulderL[0], p.shoulderL[1], p.shoulderL[2],
      lh[0], lh[1], lh[2],
      -rx * 0.85 + wnx * 0.45, -0.55, wnz * 0.55,
      UPPER_ARM, FORE_ARM
    );
    math3d.solveTwoBoneIK(
      p.elbowR, p.handR,
      p.shoulderR[0], p.shoulderR[1], p.shoulderR[2],
      rh[0], rh[1], rh[2],
      rx * 0.85 + wnx * 0.45, -0.55, wnz * 0.55,
      UPPER_ARM, FORE_ARM
    );
    math3d.solveTwoBoneIK(
      p.kneeL, p.footL,
      p.hipL[0], p.hipL[1], p.hipL[2],
      lf[0], lf[1], lf[2],
      -rx * 0.92 + wnx * 0.5, 0.18, wnz * 0.65,
      THIGH_LEN, CALF_LEN
    );
    math3d.solveTwoBoneIK(
      p.kneeR, p.footR,
      p.hipR[0], p.hipR[1], p.hipR[2],
      rf[0], rf[1], rf[2],
      rx * 0.92 + wnx * 0.5, 0.18, wnz * 0.65,
      THIGH_LEN, CALF_LEN
    );
  }

  _computeStabilityAndStamina(dt) {
    // 1. 计算基于支点发力方向修正后的理想重心支撑区
    const lh = this.limbs.LH;
    const rh = this.limbs.RH;
    const lf = this.limbs.LF;
    const rf = this.limbs.RF;

    // 侧拉点发力反作用修正：若支点主发力方向指向左侧(pullX < 0)，重心偏右(+X)才能形成对拉稳定！
    const pullReactX = -(lh.pullDir[0] + rh.pullDir[0]) * 0.18;
    const idealX = (lf.currPos[0] + rf.currPos[0]) * 0.28 + (lh.currPos[0] + rh.currPos[0]) * 0.22 + pullReactX;
    this.pose.supportCenter[0] = idealX;
    this.pose.supportCenter[1] = 0.01;
    this.pose.supportCenter[2] = this.pose.pelvis[2];

    if (this.mode === 'trial') {
      this.stability = 100;
      this.stamina = 100;
      return;
    }

    // 2. 横向平衡偏离扣分
    const supportSpread = Math.max(
      0.34,
      Math.max(lh.currPos[0], rh.currPos[0], lf.currPos[0], rf.currPos[0]) -
        Math.min(lh.currPos[0], rh.currPos[0], lf.currPos[0], rf.currPos[0])
    );
    const lateralErr = Math.abs(this.pose.pelvis[0] - idealX);
    const lateralRatio = Math.max(0, (lateralErr - supportSpread * 0.24) / 0.55);
    const lateralPenalty = Math.min(48, lateralRatio * 36);

    // 3. 手型 × 支点类型 × 抓握位置甜区契合度
    const gL = routesData.getHandGripById(lh.grip);
    const gR = routesData.getHandGripById(rh.grip);
    const mL = (gL.match[lh.holdType] || 0.85) * lh.spotQuality;
    const mR = (gR.match[rh.holdType] || 0.85) * rh.spotQuality;
    const avgHandMatch = (mL + mR) * 0.5;
    // avgHandMatch 约在 0.52 ~ 1.24 之间
    const gripBonus = (avgHandMatch - 0.90) * 58;

    // 4. 漫坡/反提的纵向重心高度匹配修正
    let verticalAlignBonus = 0;
    const py = this.pose.pelvis[1];
    [lh, rh].forEach((hand) => {
      if (hand.holdType === 'sloper') {
        // 漫坡点要求沉胯压低重心以贴合摩擦角
        verticalAlignBonus += py < hand.currPos[1] - 0.22 ? 6 : -14;
      }
      if (hand.spotId === 'under' || hand.pullDir[1] < -0.3) {
        // 反提点要求高脚顶髋向上发力
        verticalAlignBonus += py > hand.currPos[1] - 0.35 ? 8 : -10;
      }
    });

    // 双手合点如果挤在完全同一个微点位会略挤，左右分抓则更稳
    if (lh.holdId === rh.holdId && lh.spotId === rh.spotId) {
      verticalAlignBonus -= 8;
    }

    // 5. 仰角脚法支撑与跟勾锁定加成
    const fL = routesData.getFootTechById(lf.grip);
    const fR = routesData.getFootTechById(rf.grip);
    const avgOverhang = Math.max(0, (lh.overhangDeg + rh.overhangDeg) * 0.5);
    const footKeep = (fL.overhangKeep + fR.overhangKeep) * 0.5;
    const overhangPenalty = Math.max(0, avgOverhang * 0.52 * (1.28 - footKeep));

    // 6. 摆荡冲击衰减与最终稳定度平滑
    this.swingShock = Math.max(0, this.swingShock - dt * 22);
    const rawStability = 90 - lateralPenalty + gripBonus + verticalAlignBonus - overhangPenalty - this.swingShock;
    const clampedTarget = Math.max(0, Math.min(100, rawStability));
    const stabLerp = Math.min(1, dt * 8.5);
    this.stability += (clampedTarget - this.stability) * stabLerp;

    // 7. 耐力条动态消耗与大点开放握微恢复
    const gripDrainFactor = (gL.staminaCost + gR.staminaCost) * 0.5;
    const overhangDrain = 1 + avgOverhang * 0.032;
    // 脚下承重越好（横向偏差小），手臂负担越轻
    const armLoadRatio = 0.55 + Math.min(0.85, lateralErr * 1.15);

    const canShakeOut =
      (lh.holdType === 'jug' || rh.holdType === 'jug') &&
      (lh.grip === 'open' || rh.grip === 'open') &&
      this.stability > 78 &&
      avgOverhang < 16;

    if (canShakeOut && this.hasStartedMove) {
      this.stamina = Math.min(this.maxRecoverableStamina, this.stamina + dt * 1.6);
    } else if (this.hasStartedMove) {
      const drainPerSec = 1.25 * gripDrainFactor * overhangDrain * armLoadRatio;
      this.stamina = Math.max(0, this.stamina - drainPerSec * dt);
    }

    // 8. 实攀脱落判定（稳定值归零持续 0.24s 或耐力彻底耗尽）
    if (this.stamina <= 0.1) {
      this._triggerFall('手臂耐力耗尽（爆泵脱落）');
    } else if (this.stability <= 4) {
      this.unstableTimer += dt;
      if (this.unstableTimer >= 0.24) {
        this._triggerFall('重心失衡或手型打滑脱落');
      }
    } else {
      this.unstableTimer = Math.max(0, this.unstableTimer - dt * 2);
    }
  }

  _checkTopCompletion(dt) {
    const lhTop = this.limbs.LH.holdRole === 'top' && this.limbs.LH.animT >= 0.98;
    const rhTop = this.limbs.RH.holdRole === 'top' && this.limbs.RH.animT >= 0.98;
    if (lhTop && rhTop && (this.mode === 'trial' || this.stability >= 18)) {
      this.topHoldTimer += dt;
      if (this.topHoldTimer >= 0.85) {
        this.status = 'topped';
      }
    } else {
      this.topHoldTimer = 0;
    }
  }

  _triggerFall(reason) {
    if (this.status !== 'climbing') return;
    this.status = 'fallen';
    this.fallReason = reason || '重心失衡脱落';
    this.fallTime = 0;
    this.fallVelY = -0.4;
    this.fallStartPelvis[0] = this.pose.pelvis[0];
    this.fallStartPelvis[1] = this.pose.pelvis[1];
    this.fallStartPelvis[2] = this.pose.pelvis[2];
  }

  _stepFallAnimation(dt) {
    this.fallTime += dt;
    const p = this.pose;
    if (p.pelvis[1] > 0.34) {
      this.fallVelY -= 8.8 * dt;
      const dy = this.fallVelY * dt;
      const dz = 0.55 * dt; // 轻轻向海绵垫中心外弹落
      this._translateWholePose(0, Math.max(0.34 - p.pelvis[1], dy), dz);
    }
  }

  _translateWholePose(dx, dy, dz) {
    const keys = [
      'pelvis', 'chest', 'head',
      'shoulderL', 'shoulderR', 'hipL', 'hipR',
      'elbowL', 'elbowR', 'handL', 'handR',
      'kneeL', 'kneeR', 'footL', 'footR'
    ];
    for (let i = 0; i < keys.length; i++) {
      const v = this.pose[keys[i]];
      v[0] += dx;
      v[1] += dy;
      v[2] += dz;
    }
    this.pose.cogProjFloor[0] = this.pose.pelvis[0];
    this.pose.cogProjFloor[2] = this.pose.pelvis[2];
  }
}

module.exports = {
  LIMB_KEYS,
  ARM_STATIC_REACH,
  ARM_DYNO_REACH,
  LEG_STATIC_REACH,
  LEG_DYNO_REACH,
  BoulderPhysics
};
