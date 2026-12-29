/**
 * 抱石静力学负载求解、真实耐力与超载跌落判定、防穿模全身 3D IK 求解器
 * 核心闭环：
 * 1. 每个支点抓握位置(spot) + 手型/脚法(grip) 决定【有效受力方向】与【受力极限 Capacity (BW)】
 * 2. 身体重量 + 仰角 + 当前重心(CoG) + 做动作三点过渡冲击 决定每条肢体的【实际承重 Load (BW)】
 * 3. Load / Capacity 唯一决定：
 *    - 重心稳定值 Stability = (1 - maxOverload) * 100%
 *    - 耐力消耗 Stamina Drain（做动作发力 + 移重心做功 + 手臂静力承重 × 手型耗力）
 *    - 跌落阈值（任意承重手超过受力极限 Capacity 持续 > 0.26s 即真实打滑脱落）
 */
const math3d = require('./math3d');
const routesData = require('./routes-data');

const LIMB_KEYS = ['LH', 'RH', 'LF', 'RF'];
const LIMB_CN = { LH: '左手', RH: '右手', LF: '左脚', RF: '右脚' };

// 真实人体比例（1.75m，含肩至指尖真实臂长 0.73m）
const UPPER_ARM = 0.34;
const FORE_ARM = 0.39;
const THIGH_LEN = 0.44;
const CALF_LEN = 0.44;
const TORSO_LEN = 0.49;

// 物理最大可触达臂展/腿长
const ARM_STATIC_REACH = 0.78;
const ARM_MAX_LUNGE = 0.94;
const LEG_STATIC_REACH = 0.95;
const LEG_MAX_LUNGE = 1.08;

class BoulderPhysics {
  constructor() {
    this.route = null;
    this.mode = 'trial'; // 'trial' 试线 | 'real' 实攀
    this.status = 'climbing'; // 'climbing' | 'topped' | 'fallen'

    this.cogInputX = 0;
    this.cogInputY = 0;
    this.smoothCogX = 0;
    this.smoothCogY = 0;
    this.prevSmoothCogX = 0;
    this.prevSmoothCogY = 0;

    // 实攀模式真实生理与力学指标
    this.stamina = 100;
    this.maxRecoverableStamina = 100;
    this.stability = 95;
    this.dynamicShockBW = 0; // 做动作/扑空产生的瞬态冲击荷载 (BW)
    this.overloadTimer = 0;
    this.overloadReason = '';
    this.lastActionFeedback = '';

    // 完攀计时与历史
    this.topHoldTimer = 0;
    this.climbElapsed = 0;
    this.moveCount = 0;
    this.hasStartedMove = false;
    this.history = [];

    // 跌落动画
    this.fallTime = 0;
    this.fallVelY = 0;
    this.fallReason = '';

    this.limbs = {
      LH: this._createEmptyLimb('LH', true),
      RH: this._createEmptyLimb('RH', true),
      LF: this._createEmptyLimb('LF', false),
      RF: this._createEmptyLimb('RF', false)
    };

    // 预分配全身骨骼坐标（零 GC）
    this.pose = {
      pelvis: new Float32Array(3),
      cogProjFloor: new Float32Array(3),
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
      holdType: 'jug',
      holdTypeLabel: '大窝点',
      holdRole: 'normal',
      overhangDeg: 0,
      fromPos: new Float32Array(3),
      targetPos: new Float32Array(3),
      currPos: new Float32Array(3),
      pullDir: new Float32Array([0, 1, 0]),
      wallNormal: new Float32Array([0, 0, 1]),
      coneRad: 1.0,
      baseMaxForce: 1.0,
      // 实时静力学诊断输出
      inContact: true,
      isWallSmear: false, // 脚离开岩点后悬空踢墙/旗帜脚抵墙状态
      isWallKickAnim: false,
      currentLoad: 0.25,
      currentCapacity: 1.0,
      loadRatio: 0.25,
      forceDir: new Float32Array([0, -1, 0]),
      // 过渡动画与扑空回弹动画
      animT: 1.0,
      animDur: 0.26,
      isFailedLunge: false,
      lungeApex: new Float32Array(3)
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
      this.dynamicShockBW = 0;
      this.overloadTimer = 0;
    }
  }

  resetClimb() {
    if (!this.route) return;
    this.status = 'climbing';
    this.cogInputX = 0;
    this.cogInputY = 0;
    this.smoothCogX = 0;
    this.smoothCogY = 0;
    this.prevSmoothCogX = 0;
    this.prevSmoothCogY = 0;
    this.stamina = 100;
    this.maxRecoverableStamina = 100;
    this.stability = 94;
    this.dynamicShockBW = 0;
    this.overloadTimer = 0;
    this.overloadReason = '';
    this.lastActionFeedback = '';
    this.topHoldTimer = 0;
    this.climbElapsed = 0;
    this.moveCount = 0;
    this.hasStartedMove = false;
    this.fallTime = 0;
    this.fallReason = '';
    this.history = [];

    const init = this.route.initialLimbs;
    for (let i = 0; i < LIMB_KEYS.length; i++) {
      const k = LIMB_KEYS[i];
      const cfg = init[k];
      this._snapLimbTo(k, cfg.holdId, cfg.spotId, cfg.grip);
    }
    this.updatePose(0.016);
    this._solveStaticsAndStamina(0);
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

  _getSpotMaxForce(spot, isHand, gripId) {
    if (!spot) return 0.5;
    if (isHand) {
      return (spot.grips && typeof spot.grips[gripId] === 'number') ? spot.grips[gripId] : 0.4;
    }
    return (spot.feet && typeof spot.feet[gripId] === 'number') ? spot.feet[gripId] : 0.6;
  }

  _applySpotSurfacePos(outVec3, hold, spot, isHand) {
    // 将手掌/鞋尖外移到支点表面外侧，彻底杜绝穿入支点模型内部
    const surfOffset = isHand ? 0.036 : 0.028;
    outVec3[0] = spot.wx + hold.nx * surfOffset;
    outVec3[1] = spot.wy + hold.ny * surfOffset;
    outVec3[2] = spot.wz + hold.nz * surfOffset;
  }

  /**
   * 为指定支点的指定抓握位置自动挑选最佳手型/脚法（选取该抓位受力极限最高的握法）
   */
  pickBestGripForSpot(hold, spot, isHand) {
    if (!spot) return isHand ? 'half' : 'edge';
    const table = isHand ? spot.grips : spot.feet;
    if (!table) return isHand ? 'half' : 'edge';
    let bestId = isHand ? 'half' : 'edge';
    let bestForce = -1;
    const keys = Object.keys(table);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const f = Number(table[k]) || 0;
      if (f > bestForce) {
        bestForce = f;
        bestId = k;
      }
    }
    return bestId;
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
    limb.holdTypeLabel = hold.typeLabel;
    limb.holdRole = hold.role;
    limb.overhangDeg = hold.overhangDeg || 0;
    limb.coneRad = spot.coneRad || 0.85;
    limb.baseMaxForce = this._getSpotMaxForce(spot, limb.isHand, limb.grip);

    this._applySpotSurfacePos(limb.targetPos, hold, spot, limb.isHand);
    limb.fromPos.set(limb.targetPos);
    limb.currPos.set(limb.targetPos);
    limb.pullDir[0] = spot.pullX;
    limb.pullDir[1] = spot.pullY;
    limb.pullDir[2] = spot.pullZ;
    limb.wallNormal[0] = hold.nx;
    limb.wallNormal[1] = hold.ny;
    limb.wallNormal[2] = hold.nz;
    limb.animT = 1.0;
    limb.isFailedLunge = false;
    limb.isWallSmear = false;
    limb.isWallKickAnim = false;
  }

  _snapFootToWallSmear(limbKey, wx, wy, wz, nx, ny, nz, overhangDeg) {
    const limb = this.limbs[limbKey];
    if (!limb || limb.isHand) return;
    limb.holdId = '';
    limb.spotId = 'wall';
    limb.grip = 'smear';
    limb.holdType = 'wall';
    limb.holdTypeLabel = '裸墙抹脚';
    limb.holdRole = 'foot';
    limb.overhangDeg = overhangDeg || 0;
    limb.coneRad = 0.85;
    limb.baseMaxForce = overhangDeg > 18 ? 0.16 : 0.34;
    limb.targetPos[0] = wx;
    limb.targetPos[1] = wy;
    limb.targetPos[2] = wz;
    limb.fromPos.set(limb.targetPos);
    limb.currPos.set(limb.targetPos);
    limb.pullDir[0] = 0;
    limb.pullDir[1] = 0.88;
    limb.pullDir[2] = 0.45;
    limb.wallNormal[0] = nx;
    limb.wallNormal[1] = ny;
    limb.wallNormal[2] = nz;
    limb.animT = 1.0;
    limb.isFailedLunge = false;
    limb.isWallSmear = true;
    limb.isWallKickAnim = false;
  }

  _captureSnapshot() {
    const pack = (l) => ({
      holdId: l.holdId,
      spotId: l.spotId,
      grip: l.grip,
      isWallSmear: Boolean(l.isWallSmear),
      wx: l.targetPos[0],
      wy: l.targetPos[1],
      wz: l.targetPos[2],
      nx: l.wallNormal[0],
      ny: l.wallNormal[1],
      nz: l.wallNormal[2],
      overhangDeg: l.overhangDeg || 0
    });
    return {
      cogX: this.cogInputX,
      cogY: this.cogInputY,
      stamina: this.stamina,
      maxRec: this.maxRecoverableStamina,
      moveCount: this.moveCount,
      limbs: {
        LH: pack(this.limbs.LH),
        RH: pack(this.limbs.RH),
        LF: pack(this.limbs.LF),
        RF: pack(this.limbs.RF)
      }
    };
  }

  getLimbRootJoint(limbKey) {
    if (limbKey === 'LH') return this.pose.shoulderL;
    if (limbKey === 'RH') return this.pose.shoulderR;
    if (limbKey === 'LF') return this.pose.hipL;
    return this.pose.hipR;
  }

  /**
   * 玩家自由尝试做动作（不做前置拦截剧透！直接尝试伸手/上脚，由物理引擎在动作执行中实时判定消耗与是否跌落）
   */
  attemptLimbAction(limbKey, holdId, spotId, gripId) {
    if (this.status !== 'climbing') {
      return { executed: false, outcome: 'ended', msg: '当前回合已结束' };
    }
    const hold = this.findHold(holdId);
    if (!hold) return { executed: false, outcome: 'none', msg: '' };
    const spot = this.findSpot(hold, spotId || hold.defaultSpotId);
    const limb = this.limbs[limbKey];
    const root = this.getLimbRootJoint(limbKey);

    const targetSurf = new Float32Array(3);
    this._applySpotSurfacePos(targetSurf, hold, spot, limb.isHand);
    const dist = Math.hypot(targetSurf[0] - root[0], targetSurf[1] - root[1], targetSurf[2] - root[2]);

    const staticLim = limb.isHand ? ARM_STATIC_REACH : LEG_STATIC_REACH;
    const maxLunge = limb.isHand
      ? (this.mode === 'trial' ? ARM_MAX_LUNGE + 0.07 : ARM_MAX_LUNGE)
      : (this.mode === 'trial' ? LEG_MAX_LUNGE + 0.06 : LEG_MAX_LUNGE);

    const maxHandY = Math.max(this.limbs.LH.targetPos[1], this.limbs.RH.targetPos[1]);
    const footTooHigh = !limb.isHand && targetSurf[1] > maxHandY + 0.24;

    // 情况 A：物理臂展/腿长未触及（扑空尝试！播放伸手够不到并缩回的真实动作，实攀模式消耗发力耐力并产生摆荡冲击）
    if (dist > maxLunge || footTooHigh) {
      const dirX = (targetSurf[0] - root[0]) / (dist || 1);
      const dirY = (targetSurf[1] - root[1]) / (dist || 1);
      const dirZ = (targetSurf[2] - root[2]) / (dist || 1);
      const reachCap = Math.min(dist * 0.85, maxLunge * 0.92);

      limb.fromPos.set(limb.currPos);
      limb.lungeApex[0] = root[0] + dirX * reachCap;
      limb.lungeApex[1] = root[1] + dirY * reachCap;
      limb.lungeApex[2] = root[2] + dirZ * reachCap;
      limb.isFailedLunge = true;
      limb.animT = 0.0;
      limb.animDur = 0.34;

      this.hasStartedMove = true;
      if (this.mode === 'real') {
        // 扑空发力消耗显著耐力，并在单手脱壁瞬间对留守肢体施加动态摆荡冲击
        this.stamina = Math.max(0, this.stamina - (limb.isHand ? 8.5 : 4.0));
        this.maxRecoverableStamina = Math.max(25, this.maxRecoverableStamina - 3.0);
        this.dynamicShockBW = Math.min(0.45, this.dynamicShockBW + (limb.isHand ? 0.32 : 0.16));
      }
      const reason = footTooHigh ? '脚点过高，动作未够到' : '距离超出臂展，动作扑空';
      this.lastActionFeedback = reason;
      return { executed: true, outcome: 'missed', msg: reason };
    }

    // 情况 B：物理可触及 -> 保存撤回快照并立刻执行动作！
    this.history.push(this._captureSnapshot());
    if (this.history.length > 24) this.history.shift();

    // 自动采用该支点此抓握位置的最佳手型/脚法
    const resolvedGrip = gripId || this.pickBestGripForSpot(hold, spot, limb.isHand);
    const isSameSpot = limb.holdId === hold.id && limb.spotId === spot.id;
    const isDyno = dist > staticLim;

    // 仅原地换手型/脚法
    if (isSameSpot && limb.grip !== resolvedGrip) {
      limb.grip = resolvedGrip;
      limb.baseMaxForce = this._getSpotMaxForce(spot, limb.isHand, limb.grip);
      this.hasStartedMove = true;
      if (this.mode === 'real') {
        this.stamina = Math.max(0, this.stamina - 1.5);
        this.dynamicShockBW = Math.min(0.42, this.dynamicShockBW + 0.08);
      }
      return { executed: true, outcome: 'regrip', msg: '' };
    }

    limb.fromPos.set(limb.currPos);
    limb.holdId = hold.id;
    limb.spotId = spot.id;
    limb.grip = resolvedGrip;
    limb.holdType = hold.type;
    limb.holdTypeLabel = hold.typeLabel;
    limb.holdRole = hold.role;
    limb.overhangDeg = hold.overhangDeg || 0;
    limb.coneRad = spot.coneRad || 0.85;
    limb.baseMaxForce = this._getSpotMaxForce(spot, limb.isHand, limb.grip);

    limb.targetPos.set(targetSurf);
    limb.pullDir[0] = spot.pullX;
    limb.pullDir[1] = spot.pullY;
    limb.pullDir[2] = spot.pullZ;
    limb.wallNormal[0] = hold.nx;
    limb.wallNormal[1] = hold.ny;
    limb.wallNormal[2] = hold.nz;
    limb.isFailedLunge = false;
    limb.isWallSmear = false;
    limb.isWallKickAnim = false;
    limb.animT = 0.0;
    limb.animDur = isDyno ? 0.30 : 0.24;

    this.hasStartedMove = true;
    if (!isSameSpot) {
      this.moveCount += 1;
    }

    // 实攀模式：出手的瞬间消耗爆发耐力，并在三点过渡期产生动量冲击荷载
    if (this.mode === 'real') {
      const gripObj = limb.isHand ? routesData.getHandGripById(limb.grip) : routesData.getFootTechById(limb.grip);
      const burstCost = limb.isHand
        ? (isDyno ? 6.8 : 2.6) * (0.7 + 0.3 * gripObj.staminaFactor)
        : (isDyno ? 3.0 : 1.1);
      this.stamina = Math.max(0, this.stamina - burstCost);
      this.maxRecoverableStamina = Math.max(25, this.maxRecoverableStamina - burstCost * 0.32);
      this.dynamicShockBW = Math.min(0.48, this.dynamicShockBW + (isDyno ? 0.26 : 0.10));
    }

    return { executed: true, outcome: isDyno ? 'dyno' : 'static', msg: '' };
  }

  /**
   * 悬空踢墙 / 旗帜脚抵墙动作 (Flag / Wall Kick Smear)：
   * 让指定脚离开原岩点，向后摆腿蓄力后悬空踢抵在空白 3D 岩壁表面：
   * - 摆腿空中过程受力为 0kg；
   * - 踢抵岩壁后提供真实轻度橡胶抹墙摩擦与防开门侧向抗旋转稳定，同时不再受原脚点位置牵制！
   */
  kickWallFoot(limbKey) {
    if (this.status !== 'climbing' || !this.route) {
      return { executed: false, limbKey: 'LF' };
    }
    // 若当前选中的是手，自动挑选位置较低或当前未在岩点上的那只脚
    let footKey = (limbKey === 'LF' || limbKey === 'RF') ? limbKey : '';
    if (!footKey) {
      footKey = this.limbs.LF.currPos[1] <= this.limbs.RF.currPos[1] ? 'LF' : 'RF';
    }
    const limb = this.limbs[footKey];
    const otherFoot = this.limbs[footKey === 'LF' ? 'RF' : 'LF'];

    this.history.push(this._captureSnapshot());
    if (this.history.length > 24) this.history.shift();

    const pelvis = this.pose.pelvis;
    const maxHandY = Math.max(this.limbs.LH.targetPos[1], this.limbs.RH.targetPos[1]);
    const sideDir = footKey === 'LF' ? -1 : 1;

    // 旗帜脚自然落点：向对应外侧展腿踢抵岩壁（若另一只脚也在同侧附近，则略微再往外展形成更稳对拉防开门）
    let spread = 0.38;
    if (otherFoot.inContact && Math.sign(otherFoot.currPos[0] - pelvis[0]) === sideDir) {
      spread = 0.46;
    }
    const targetX = Math.max(-1.68, Math.min(1.68, pelvis[0] + sideDir * spread));
    const targetY = Math.max(0.28, Math.min(maxHandY - 0.30, pelvis[1] - 0.48));

    const surf = typeof this.route.sampleWall === 'function'
      ? this.route.sampleWall(targetX, targetY)
      : { x: targetX, y: targetY, z: this._getWallZAt(targetY), nx: 0, ny: 0, nz: 1, overhangDeg: 0 };

    const surfOffset = 0.028;
    limb.fromPos.set(limb.currPos);
    limb.holdId = '';
    limb.spotId = 'wall';
    limb.grip = 'smear';
    limb.holdType = 'wall';
    limb.holdTypeLabel = '裸墙踢抵';
    limb.holdRole = 'foot';
    limb.overhangDeg = surf.overhangDeg || 0;
    limb.coneRad = 0.85;
    // 裸墙抹脚橡胶摩擦极限远低于真实脚点（直壁约 0.34 BW，大仰角极低约 0.16 BW）
    limb.baseMaxForce = surf.overhangDeg > 18 ? 0.16 : 0.34;

    limb.targetPos[0] = surf.x + surf.nx * surfOffset;
    limb.targetPos[1] = surf.y + surf.ny * surfOffset;
    limb.targetPos[2] = surf.z + surf.nz * surfOffset;
    limb.pullDir[0] = -sideDir * 0.28;
    limb.pullDir[1] = 0.86;
    limb.pullDir[2] = 0.42;
    limb.wallNormal[0] = surf.nx;
    limb.wallNormal[1] = surf.ny;
    limb.wallNormal[2] = surf.nz;

    limb.isFailedLunge = false;
    limb.isWallSmear = true;
    limb.isWallKickAnim = true;
    limb.animT = 0.0;
    limb.animDur = 0.30;

    this.hasStartedMove = true;
    this.moveCount += 1;

    if (this.mode === 'real') {
      this.stamina = Math.max(0, this.stamina - 1.2);
      this.dynamicShockBW = Math.min(0.42, this.dynamicShockBW + 0.06);
    }

    return { executed: true, limbKey: footKey };
  }

  undoLastMove() {
    if (this.history.length === 0) return false;
    const snap = this.history.pop();
    this.status = 'climbing';
    this.topHoldTimer = 0;
    this.overloadTimer = 0;
    this.dynamicShockBW = 0;
    this.cogInputX = snap.cogX;
    this.cogInputY = snap.cogY;
    this.smoothCogX = snap.cogX;
    this.smoothCogY = snap.cogY;
    this.prevSmoothCogX = snap.cogX;
    this.prevSmoothCogY = snap.cogY;
    this.stamina = this.mode === 'trial' ? 100 : snap.stamina;
    this.maxRecoverableStamina = snap.maxRec;
    this.moveCount = snap.moveCount;

    for (let i = 0; i < LIMB_KEYS.length; i++) {
      const k = LIMB_KEYS[i];
      const s = snap.limbs[k];
      if (s.isWallSmear) {
        this._snapFootToWallSmear(k, s.wx, s.wy, s.wz, s.nx, s.ny, s.nz, s.overhangDeg);
      } else {
        this._snapLimbTo(k, s.holdId, s.spotId, s.grip);
      }
    }
    this.updatePose(0.016);
    this._solveStaticsAndStamina(0);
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

    // 1. 推进四肢动作（正常抓握弧线 或 扑空折返弧线）
    for (let i = 0; i < LIMB_KEYS.length; i++) {
      const limb = this.limbs[LIMB_KEYS[i]];
      if (limb.animT < 1.0) {
        limb.animT = Math.min(1.0, limb.animT + clampedDt / limb.animDur);
        const t = limb.animT;
        if (limb.isFailedLunge) {
          // 扑空：前半段极力伸向目标，后半段落空缩回原支点
          const k = Math.sin(t * Math.PI);
          limb.currPos[0] = limb.fromPos[0] + (limb.lungeApex[0] - limb.fromPos[0]) * k;
          limb.currPos[1] = limb.fromPos[1] + (limb.lungeApex[1] - limb.fromPos[1]) * k;
          limb.currPos[2] = limb.fromPos[2] + (limb.lungeApex[2] - limb.fromPos[2]) * k + 0.08 * k;
          if (t >= 1.0) {
            limb.isFailedLunge = false;
            limb.currPos.set(limb.targetPos);
          }
        } else if (limb.isWallKickAnim) {
          // 悬空踢墙动画：先向墙外摆腿悬空抬起，再利落踢抵到空白岩壁上
          const ease = 1 - Math.pow(1 - t, 3);
          const kickArc = Math.sin(t * Math.PI) * 0.24;
          const kickUp = Math.sin(t * Math.PI) * 0.08;
          limb.currPos[0] = limb.fromPos[0] + (limb.targetPos[0] - limb.fromPos[0]) * ease + limb.wallNormal[0] * kickArc;
          limb.currPos[1] = limb.fromPos[1] + (limb.targetPos[1] - limb.fromPos[1]) * ease + kickUp;
          limb.currPos[2] = limb.fromPos[2] + (limb.targetPos[2] - limb.fromPos[2]) * ease + limb.wallNormal[2] * kickArc;
          if (t >= 1.0) {
            limb.isWallKickAnim = false;
            limb.currPos.set(limb.targetPos);
          }
        } else {
          const ease = 1 - Math.pow(1 - t, 3);
          const lift = Math.sin(t * Math.PI) * (limb.isHand ? 0.14 : 0.11);
          limb.currPos[0] = limb.fromPos[0] + (limb.targetPos[0] - limb.fromPos[0]) * ease + limb.wallNormal[0] * lift;
          limb.currPos[1] = limb.fromPos[1] + (limb.targetPos[1] - limb.fromPos[1]) * ease + limb.wallNormal[1] * lift;
          limb.currPos[2] = limb.fromPos[2] + (limb.targetPos[2] - limb.fromPos[2]) * ease + limb.wallNormal[2] * lift;
        }
      }
    }

    // 2. 更新重心与防穿模全身骨骼姿态
    this.updatePose(clampedDt);

    // 3. 求解真实静力学负载、耐力消耗与超载跌落阈值
    if (this.status === 'climbing') {
      this._solveStaticsAndStamina(clampedDt);
      this._checkTopCompletion(clampedDt);
    }
  }

  _getWallZAt(y) {
    if (this.route && typeof this.route.getWallZ === 'function') {
      return this.route.getWallZ(y);
    }
    return 0.05;
  }

  /**
   * 强制任何身体部位严格位于 3D 岩壁及所有凸出支点的外侧，彻底杜绝穿墙或胸腹/膝盖穿入岩点
   */
  _clampOutOfWall(vec3, clearance) {
    let minZ = this._getWallZAt(vec3[1]) + clearance;
    if (this.route && this.route.holds) {
      const holds = this.route.holds;
      for (let i = 0; i < holds.length; i++) {
        const h = holds[i];
        const dx = vec3[0] - h.x;
        const dy = vec3[1] - h.y;
        const avoidR = Math.max(h.scale[0], h.scale[1]) * 0.95 + clearance * 0.45;
        if (dx * dx + dy * dy < avoidR * avoidR) {
          const holdFrontZ = h.z + h.scale[2] * 0.78 + clearance * 0.55;
          if (holdFrontZ > minZ) {
            minZ = holdFrontZ;
          }
        }
      }
    }
    if (vec3[2] < minZ) {
      vec3[2] = minZ;
    }
  }

  updatePose(dt) {
    this.prevSmoothCogX = this.smoothCogX;
    this.prevSmoothCogY = this.smoothCogY;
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

    let wnx = this.limbs.LH.wallNormal[0] + this.limbs.RH.wallNormal[0] + this.limbs.LF.wallNormal[0] + this.limbs.RF.wallNormal[0];
    let wny = this.limbs.LH.wallNormal[1] + this.limbs.RH.wallNormal[1] + this.limbs.LF.wallNormal[1] + this.limbs.RF.wallNormal[1];
    let wnz = this.limbs.LH.wallNormal[2] + this.limbs.RH.wallNormal[2] + this.limbs.LF.wallNormal[2] + this.limbs.RF.wallNormal[2];
    const wnLen = Math.hypot(wnx, wny, wnz) || 1;
    wnx /= wnLen; wny /= wnLen; wnz /= wnLen;
    this.pose.wallNormal[0] = wnx;
    this.pose.wallNormal[1] = wny;
    this.pose.wallNormal[2] = wnz;

    const neutralX = footMidX * 0.56 + handMidX * 0.44;
    const spanY = Math.max(0.45, handMidY - footMidY);
    const minPelvisY = Math.min(lf[1], rf[1]) + 0.28;
    const maxPelvisY = Math.max(lh[1], rh[1]) - 0.16;
    const neutralY = Math.max(minPelvisY, Math.min(maxPelvisY, footMidY + spanY * 0.50));

    let px = neutralX + this.smoothCogX * 0.40;
    let py = Math.max(0.32, Math.min(maxPelvisY + 0.14, neutralY + this.smoothCogY * 0.30));

    const wallZAtPelvis = this._getWallZAt(py);
    const tY = Math.max(0, Math.min(1, (py - footMidY) / spanY));
    const surfZ = Math.max(wallZAtPelvis, footMidZ + (handMidZ - footMidZ) * tY);
    const hipDist = 0.28 - 0.03 * Math.max(0, this.smoothCogY);
    let pz = surfZ + wnz * hipDist;

    // 实攀模式接近受力极限时的肌肉微颤
    if (this.mode === 'real' && this.status === 'climbing' && this.stability < 32) {
      const shake = ((32 - this.stability) / 32) * 0.016;
      const tNow = this.climbElapsed * 36;
      px += Math.sin(tNow) * shake;
      pz += Math.cos(tNow * 1.25) * shake * 0.6;
    }

    const p = this.pose;
    p.pelvis[0] = px; p.pelvis[1] = py; p.pelvis[2] = pz;
    this._clampOutOfWall(p.pelvis, 0.23);

    p.cogProjFloor[0] = p.pelvis[0];
    p.cogProjFloor[1] = 0.008;
    p.cogProjFloor[2] = p.pelvis[2];

    // 脊柱自然贴墙微倾
    let spX = (handMidX - p.pelvis[0]) * 0.36 + this.smoothCogX * 0.06;
    let spY = Math.max(0.34, handMidY - p.pelvis[1]);
    let spZ = (Math.max(this._getWallZAt(handMidY), handMidZ) + wnz * 0.24) - p.pelvis[2];
    const spLen = Math.hypot(spX, spY, spZ) || 1;
    spX /= spLen; spY /= spLen; spZ /= spLen;

    p.chest[0] = p.pelvis[0] + spX * TORSO_LEN;
    p.chest[1] = p.pelvis[1] + spY * TORSO_LEN;
    p.chest[2] = p.pelvis[2] + spZ * TORSO_LEN;
    this._clampOutOfWall(p.chest, 0.20);

    p.head[0] = p.chest[0] + spX * 0.17;
    p.head[1] = p.chest[1] + spY * 0.17 + 0.02;
    p.head[2] = p.chest[2] + spZ * 0.17 + wnz * 0.03;
    this._clampOutOfWall(p.head, 0.17);

    // 肩/髋横轴 = spine × wallNormal（严格指向攀爬者身体右侧 +X）
    let rx = spY * wnz - spZ * wny;
    let ry = spZ * wnx - spX * wnz;
    let rz = spX * wny - spY * wnx;
    const rLen = Math.hypot(rx, ry, rz) || 1;
    rx /= rLen; ry /= rLen; rz /= rLen;

    const shW = 0.185;
    p.shoulderL[0] = p.chest[0] - rx * shW;
    p.shoulderL[1] = p.chest[1] - ry * shW - 0.025;
    p.shoulderL[2] = p.chest[2] - rz * shW;
    this._clampOutOfWall(p.shoulderL, 0.14);

    p.shoulderR[0] = p.chest[0] + rx * shW;
    p.shoulderR[1] = p.chest[1] + ry * shW - 0.025;
    p.shoulderR[2] = p.chest[2] + rz * shW;
    this._clampOutOfWall(p.shoulderR, 0.14);

    const hipW = 0.105;
    p.hipL[0] = p.pelvis[0] - rx * hipW;
    p.hipL[1] = p.pelvis[1] - ry * hipW - 0.02;
    p.hipL[2] = p.pelvis[2] - rz * hipW;
    this._clampOutOfWall(p.hipL, 0.15);

    p.hipR[0] = p.pelvis[0] + rx * hipW;
    p.hipR[1] = p.pelvis[1] + ry * hipW - 0.02;
    p.hipR[2] = p.pelvis[2] + rz * hipW;
    this._clampOutOfWall(p.hipR, 0.15);

    // 手臂 IK：手肘自然向两侧外展、向下、略微向身后(+wn)弯曲
    math3d.solveTwoBoneIK(
      p.elbowL, p.handL,
      p.shoulderL[0], p.shoulderL[1], p.shoulderL[2],
      lh[0], lh[1], lh[2],
      -rx * 0.78 + wnx * 0.24, -0.62, wnz * 0.28,
      UPPER_ARM, FORE_ARM
    );
    this._clampOutOfWall(p.elbowL, 0.09);

    math3d.solveTwoBoneIK(
      p.elbowR, p.handR,
      p.shoulderR[0], p.shoulderR[1], p.shoulderR[2],
      rh[0], rh[1], rh[2],
      rx * 0.78 + wnx * 0.24, -0.62, wnz * 0.28,
      UPPER_ARM, FORE_ARM
    );
    this._clampOutOfWall(p.elbowR, 0.09);

    // 腿部 IK（关键修复！）：
    // 攀爬者面朝岩壁(-wn)，因此膝盖必须向【两侧外展(±rx) + 略微朝向岩壁前方(-wn)】弯曲（标准攀岩青蛙腿）！
    // 绝不能朝身后(+wn)反弯！并严格钳位在岩壁外侧防穿墙！
    math3d.solveTwoBoneIK(
      p.kneeL, p.footL,
      p.hipL[0], p.hipL[1], p.hipL[2],
      lf[0], lf[1], lf[2],
      -rx * 0.90 - wnx * 0.35, 0.18, -wnz * 0.42,
      THIGH_LEN, CALF_LEN
    );
    this._clampOutOfWall(p.kneeL, 0.095);

    math3d.solveTwoBoneIK(
      p.kneeR, p.footR,
      p.hipR[0], p.hipR[1], p.hipR[2],
      rf[0], rf[1], rf[2],
      rx * 0.90 - wnx * 0.35, 0.18, -wnz * 0.42,
      THIGH_LEN, CALF_LEN
    );
    this._clampOutOfWall(p.kneeR, 0.095);

    // 真实接触判定：当手/脚因伸展或移重心在物理上已离开支点（IK末端与支点间距 >= 5.5cm）或正在空中移动时，视为脱点 (inContact = false)，受力必为 0！
    const contactTol = 0.055;
    this.limbs.LH.inContact = this.limbs.LH.animT >= 0.95 && !this.limbs.LH.isFailedLunge &&
      Math.hypot(p.handL[0] - lh[0], p.handL[1] - lh[1], p.handL[2] - lh[2]) < contactTol;
    this.limbs.RH.inContact = this.limbs.RH.animT >= 0.95 && !this.limbs.RH.isFailedLunge &&
      Math.hypot(p.handR[0] - rh[0], p.handR[1] - rh[1], p.handR[2] - rh[2]) < contactTol;
    this.limbs.LF.inContact = this.limbs.LF.animT >= 0.95 && !this.limbs.LF.isFailedLunge &&
      Math.hypot(p.footL[0] - lf[0], p.footL[1] - lf[1], p.footL[2] - lf[2]) < contactTol;
    this.limbs.RF.inContact = this.limbs.RF.animT >= 0.95 && !this.limbs.RF.isFailedLunge &&
      Math.hypot(p.footR[0] - rf[0], p.footR[1] - rf[1], p.footR[2] - rf[2]) < contactTol;
  }

  /**
   * 计算单个肢体在当前重心位置与疲劳状态下的【有效承载极限 Capacity (BW)】
   */
  _calcLimbEffectiveCapacity(limb, muscleFactor) {
    const pelvis = this.pose.pelvis;
    const chest = this.pose.chest;
    // 手部受力作用线参考点：骨盆重心与胸腔躯干之间（更贴近真实肩臂牵拉角）
    const refX = pelvis[0] * 0.68 + chest[0] * 0.32;
    const refY = pelvis[1] * 0.72 + chest[1] * 0.28;
    const refZ = pelvis[2] * 0.68 + chest[2] * 0.32;
    // 手部受力作用线：
    // 横向(X)由重心与支点相对位置决定（侧拉/对拉必须配合移重心）；
    // 纵向(Y)受重力向下牵拉影响：锁臂发力(Lock-off)拉到胸口时依然对支点施加向下拉力，
    // 仅漫坡点(sloper)在重心抬得过高时会损失摩擦角，反提点(under)则要求重心抬高向上顶。
    const sign = limb.isHand ? 1 : -1;
    const vx = (limb.currPos[0] - refX) * sign;
    let vy = (limb.currPos[1] - refY) * sign;
    const vz = (limb.currPos[2] - refZ) * sign;

    if (limb.isHand && limb.spotId !== 'under' && limb.pullDir[1] > 0.15) {
      if (limb.holdType !== 'sloper') {
        vy = Math.max(0.32, vy);
      } else {
        // 漫坡点要求重心保持在支点下方，若把重心抬高到漫坡旁会明显掉摩擦
        vy = Math.max(-0.15, vy);
      }
    }

    const vLen = Math.hypot(vx, vy, vz) || 1;
    const ux = vx / vLen;
    const uy = vy / vLen;
    const uz = vz / vLen;

    // 实时施加在支点上的受力方向（手点=向下拉向重心，脚点=向下蹬踩支点）
    limb.forceDir[0] = -ux;
    limb.forceDir[1] = -uy;
    limb.forceDir[2] = -uz;

    // 与支点标注的最佳受力方向 pullDir 夹角
    const dot = Math.max(-1, Math.min(1, ux * limb.pullDir[0] + uy * limb.pullDir[1] + uz * limb.pullDir[2]));
    const angle = Math.acos(dot);

    let dirFactor = 1.0;
    const cone = limb.coneRad || 0.85;
    if (angle <= cone) {
      const r = angle / cone;
      dirFactor = 1.0 - 0.12 * r * r;
    } else {
      // 超出有效受力锥角后承载力迅速衰减（例如在漫坡点上方压重心、或反方向拉侧拉点）
      const excess = angle - cone;
      dirFactor = 0.88 * Math.exp(-(excess * excess) / 0.42);
    }

    // 脚点主要承受竖直向下踩力，方向容差略宽但仰角过大时非挂脚容易脱脚
    if (!limb.isHand) {
      const overhang = Math.max(0, limb.overhangDeg);
      const footAngleFactor = limb.grip === 'hook'
        ? 1.0
        : Math.max(0.45, 1.0 - overhang * 0.012);
      return Math.max(0.08, limb.baseMaxForce * (0.45 + 0.55 * dirFactor) * footAngleFactor);
    }

    return Math.max(0.05, limb.baseMaxForce * dirFactor * muscleFactor);
  }

  /**
   * 统一静力学求解：由支点受力极限与当前重心负载唯一推导出稳定度、耐力消耗与超载跌落！
   */
  _solveStaticsAndStamina(dt) {
    const lh = this.limbs.LH;
    const rh = this.limbs.RH;
    const lf = this.limbs.LF;
    const rf = this.limbs.RF;
    const pelvis = this.pose.pelvis;

    // 疲劳导致握力衰减（耐力低于 35% 时指力逐步下滑）
    const muscleFactor = this.stamina < 35
      ? 0.72 + 0.28 * (this.stamina / 35)
      : 1.0;

    // 1. 计算四肢当前有效承载极限 Capacity (BW)
    lh.currentCapacity = this._calcLimbEffectiveCapacity(lh, muscleFactor);
    rh.currentCapacity = this._calcLimbEffectiveCapacity(rh, muscleFactor);
    lf.currentCapacity = this._calcLimbEffectiveCapacity(lf, 1.0);
    rf.currentCapacity = this._calcLimbEffectiveCapacity(rf, 1.0);

    // 2. 计算当前瞬态动量冲击衰减
    this.dynamicShockBW = Math.max(0, this.dynamicShockBW - dt * 0.95);

    // 3. 计算手/脚总承重分配（严格依据真实接触状态 inContact，支持四点/三点/两点稳定，脱点肢体受力严格归零！）
    const lhAttached = lh.inContact;
    const rhAttached = rh.inContact;
    const lfAttached = lf.inContact;
    const rfAttached = rf.inContact;

    const handCount = (lhAttached ? 1 : 0) + (rhAttached ? 1 : 0);
    const footCount = (lfAttached ? 1 : 0) + (rfAttached ? 1 : 0);

    let avgOverhang = 0;
    if (handCount === 2) {
      avgOverhang = Math.max(0, (lh.overhangDeg + rh.overhangDeg) * 0.5);
    } else if (lhAttached) {
      avgOverhang = Math.max(0, lh.overhangDeg);
    } else if (rhAttached) {
      avgOverhang = Math.max(0, rh.overhangDeg);
    }
    const hasHook = (lfAttached && lf.grip === 'hook') || (rfAttached && rf.grip === 'hook');

    const totalBW = 1.0 + this.dynamicShockBW;
    let totalFootLoad = 0;
    let totalHandLoad = 0;

    if (footCount === 0) {
      // 双脚均离点（切脚/纯手悬垂）：脚部受力严格为 0，手部承担 100% 体重！
      totalFootLoad = 0;
      totalHandLoad = totalBW;
    } else {
      const footRefX = footCount === 2
        ? (lf.currPos[0] + rf.currPos[0]) * 0.5
        : (lfAttached ? lf.currPos[0] : rf.currPos[0]);
      const footBalanceOffset = Math.abs(pelvis[0] - footRefX);
      let footShare = 0.64 - avgOverhang * 0.0082 + (hasHook ? 0.11 : 0) - Math.min(0.24, footBalanceOffset * 0.34);
      if (footCount === 1) {
        // 单脚踩点（另一脚踩空）：单脚依然能承重，但支撑面收窄略降比例
        footShare *= 0.78;
      }
      // 若踩在空白岩壁上的踢墙抹脚（非真实脚点），竖向摩擦承重远低于实体脚点
      const onlyWallSmear = (lfAttached ? lf.isWallSmear : true) && (rfAttached ? rf.isWallSmear : true);
      if (onlyWallSmear) {
        footShare = Math.min(footShare, 0.22);
      } else if ((lfAttached && lf.isWallSmear) || (rfAttached && rf.isWallSmear)) {
        // 一只脚踩实体脚点 + 另一只脚旗帜脚踢墙：主要重量落在实体脚点，踢墙脚分担轻度抵墙摩擦
        footShare *= 0.88;
      }
      footShare = Math.max(0.14, Math.min(0.74, footShare));
      totalFootLoad = totalBW * footShare;
      totalHandLoad = totalBW * (1.0 - footShare);
    }

    // 4. 左右手具体负载分配（仅对 inContact === true 的手分配负载，离点手严格为 0！）
    const handSpanX = Math.max(0.18, Math.abs(rh.currPos[0] - lh.currPos[0]));
    if (lhAttached && rhAttached) {
      const biasRight = Math.max(0.18, Math.min(0.82, 0.5 + ((pelvis[0] - (lh.currPos[0] + rh.currPos[0]) * 0.5) / handSpanX) * 0.45));
      const capSum = lh.currentCapacity + rh.currentCapacity + 0.001;
      const capShareR = rh.currentCapacity / capSum;
      const finalR = biasRight * 0.72 + capShareR * 0.28;

      let supportMinX = Math.min(lh.currPos[0], rh.currPos[0]);
      let supportMaxX = Math.max(lh.currPos[0], rh.currPos[0]);
      if (lfAttached) {
        supportMinX = Math.min(supportMinX, lf.currPos[0]);
        supportMaxX = Math.max(supportMaxX, lf.currPos[0]);
      }
      if (rfAttached) {
        supportMinX = Math.min(supportMinX, rf.currPos[0]);
        supportMaxX = Math.max(supportMaxX, rf.currPos[0]);
      }
      const outOfBox = Math.max(0, supportMinX - pelvis[0], pelvis[0] - supportMaxX);
      // 旗帜脚踢抵岩壁时有效抵消开门旋转扭矩（防开门核心技巧）
      const hasWallFlag = (lfAttached && lf.isWallSmear) || (rfAttached && rf.isWallSmear);
      const barnDoorLoad = outOfBox * (hasWallFlag ? 0.32 : 0.95);

      const crowdPenalty = (lh.holdId === rh.holdId && lh.spotId === rh.spotId) ? 1.12 : 1.0;

      lh.currentLoad = (totalHandLoad * (1 - finalR) + barnDoorLoad * 0.55) * crowdPenalty;
      rh.currentLoad = (totalHandLoad * finalR + barnDoorLoad * 0.55) * crowdPenalty;
    } else if (lhAttached && !rhAttached) {
      // 右手离开岩点：右手受力严格为 0，左手独自承担全部手部荷载 + 开门力矩！
      const leverX = Math.abs(pelvis[0] - lh.currPos[0]);
      lh.currentLoad = totalHandLoad * 0.96 + leverX * 0.24;
      rh.currentLoad = 0;
    } else if (!lhAttached && rhAttached) {
      // 左手离开岩点：左手受力严格为 0，右手独自承担全部手部荷载 + 开门力矩！
      const leverX = Math.abs(pelvis[0] - rh.currPos[0]);
      rh.currentLoad = totalHandLoad * 0.96 + leverX * 0.24;
      lh.currentLoad = 0;
    } else {
      // 双手均脱点：双手受力均为 0
      lh.currentLoad = 0;
      rh.currentLoad = 0;
    }

    // 双脚负载（仅对 inContact === true 的脚分配负载，离点脚严格为 0；裸墙踢墙脚仅承担轻度抹墙摩擦！）
    if (lfAttached && rfAttached) {
      if (lf.isWallSmear && !rf.isWallSmear) {
        lf.currentLoad = Math.min(totalFootLoad * 0.24, lf.currentCapacity * 0.72);
        rf.currentLoad = Math.max(0, totalFootLoad - lf.currentLoad);
      } else if (rf.isWallSmear && !lf.isWallSmear) {
        rf.currentLoad = Math.min(totalFootLoad * 0.24, rf.currentCapacity * 0.72);
        lf.currentLoad = Math.max(0, totalFootLoad - rf.currentLoad);
      } else {
        const footMidX = (lf.currPos[0] + rf.currPos[0]) * 0.5;
        const footBiasR = Math.max(0.2, Math.min(0.8, 0.5 + (pelvis[0] - footMidX) * 0.9));
        lf.currentLoad = totalFootLoad * (1 - footBiasR);
        rf.currentLoad = totalFootLoad * footBiasR;
      }
    } else if (lfAttached) {
      lf.currentLoad = totalFootLoad;
      rf.currentLoad = 0;
    } else if (rfAttached) {
      rf.currentLoad = totalFootLoad;
      lf.currentLoad = 0;
    } else {
      lf.currentLoad = 0;
      rf.currentLoad = 0;
    }

    // 5. 计算每条肢体的【超载率 loadRatio = Load / Capacity】（脱点肢体严格为 0）
    lh.loadRatio = lhAttached ? (lh.currentLoad / lh.currentCapacity) : 0;
    rh.loadRatio = rhAttached ? (rh.currentLoad / rh.currentCapacity) : 0;
    lf.loadRatio = lfAttached ? (lf.currentLoad / lf.currentCapacity) : 0;
    rf.loadRatio = rfAttached ? (rf.currentLoad / rf.currentCapacity) : 0;

    if (this.mode === 'trial') {
      this.stability = 100;
      this.stamina = 100;
      this.overloadTimer = 0;
      return;
    }

    // 6. 重心稳定值完全由最大负载极限余量推导（loadRatio 0.25 -> 稳定95%, loadRatio 1.0 -> 稳定0% 触底跌落！）
    let worstLimb = lh;
    let maxRatio = lh.loadRatio;
    if (rh.loadRatio > maxRatio) { maxRatio = rh.loadRatio; worstLimb = rh; }
    // 脚部滑脚也会大幅拉低稳定度
    if (lf.loadRatio * 0.88 > maxRatio) { maxRatio = lf.loadRatio * 0.88; worstLimb = lf; }
    if (rf.loadRatio * 0.88 > maxRatio) { maxRatio = rf.loadRatio * 0.88; worstLimb = rf; }

    const rawStability = Math.max(0, Math.min(100, (1.02 - maxRatio) / 0.78 * 100));
    const stabLerp = dt > 0 ? Math.min(1, dt * 10) : 1;
    this.stability += (rawStability - this.stability) * stabLerp;

    // 7. 真实耐力消耗 = 静力握持消耗(Load/Capacity × 手型耗力) + 调整重心做功消耗！
    if (dt > 0) {
      const gL = routesData.getHandGripById(lh.grip);
      const gR = routesData.getHandGripById(rh.grip);

      // 玩家正在拖动重心盘改变重心 -> 消耗真实的核心与手臂拉拽耐力
      const cogDelta = Math.hypot(this.smoothCogX - this.prevSmoothCogX, this.smoothCogY - this.prevSmoothCogY);
      const cogShiftDrain = cogDelta * (1.2 + totalHandLoad * 2.2);
      if (cogDelta > 0.008) {
        this.hasStartedMove = true;
      }

      // 静力持续抓握耐力消耗（与实际负载率严格挂钩）
      const canRest =
        lhAttached && rhAttached &&
        (lh.holdType === 'jug' || rh.holdType === 'jug') &&
        (lh.grip === 'open' || rh.grip === 'open') &&
        maxRatio < 0.42 &&
        avgOverhang < 16 &&
        cogDelta < 0.004;

      if (canRest && this.hasStartedMove) {
        this.stamina = Math.min(this.maxRecoverableStamina, this.stamina + dt * 1.5);
      } else if (this.hasStartedMove) {
        const lhEffort = lhAttached ? Math.pow(Math.min(1.5, lh.loadRatio), 1.35) * gL.staminaFactor : 0;
        const rhEffort = rhAttached ? Math.pow(Math.min(1.5, rh.loadRatio), 1.35) * gR.staminaFactor : 0;
        const holdDrain = (lhEffort + rhEffort) * 2.1 * dt;
        this.stamina = Math.max(0, this.stamina - holdDrain - cogShiftDrain);
      }

      // 8. 跌落阈值判定：耐力耗尽、双手同时脱离岩点，或任意在点肢体超过受力极限 (loadRatio >= 1.0)
      if (this.stamina <= 0.1) {
        this._triggerFall('前臂耐力耗尽（爆泵脱手）');
      } else if (handCount === 0) {
        this.overloadTimer += dt * 2.5;
        if (this.overloadTimer >= 0.24) {
          this._triggerFall('双手均已脱离岩点跌落');
        }
      } else if (maxRatio >= 1.0) {
        // 超载越多，打滑脱落越快（0.15s ~ 0.32s）
        const slipSpeed = 1.0 + (maxRatio - 1.0) * 3.5;
        this.overloadTimer += dt * slipSpeed;
        const gripLabel = worstLimb.isHand
          ? routesData.getHandGripById(worstLimb.grip).name
          : routesData.getFootTechById(worstLimb.grip).name;
        this.overloadReason = `${LIMB_CN[worstLimb.key]}[${gripLabel}]在${worstLimb.holdTypeLabel}超出受力极限打滑脱落`;
        if (this.overloadTimer >= 0.28) {
          this._triggerFall(this.overloadReason);
        }
      } else {
        this.overloadTimer = Math.max(0, this.overloadTimer - dt * 2.4);
      }
    }
  }

  _checkTopCompletion(dt) {
    const lhTop = this.limbs.LH.inContact && this.limbs.LH.holdRole === 'top';
    const rhTop = this.limbs.RH.inContact && this.limbs.RH.holdRole === 'top';
    if (lhTop && rhTop && (this.mode === 'trial' || this.overloadTimer < 0.05)) {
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
    this.fallReason = reason || '支点受力超限打滑脱落';
    this.fallTime = 0;
    this.fallVelY = -0.35;
  }

  _stepFallAnimation(dt) {
    this.fallTime += dt;
    const p = this.pose;
    if (p.pelvis[1] > 0.34) {
      this.fallVelY -= 8.8 * dt;
      const dy = this.fallVelY * dt;
      const dz = 0.58 * dt;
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
  BoulderPhysics
};
