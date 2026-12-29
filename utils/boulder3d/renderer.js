/**
 * 高性能零 GC WebGL 1.0 3D 渲染引擎
 * - 静态合批岩壁/棱体Volume/海绵垫 + T-Nut 螺孔细节与人物投影阴影
 * - 支点砂岩微颗粒、Dual-Tex 镜面拼色、内六角沉孔、程序化镁粉擦痕着色器
 * - 3D 关节攀岩者、四肢标记环、支点表面可点选抓握点位球、重心核心球与铅垂投影线
 */
const math3d = require('./math3d');
const meshes = require('./meshes');

const PRECISION_HEADER = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
`;

const ENV_VS = `
attribute vec3 aPos;
attribute vec3 aNormal;
attribute vec3 aColor;
attribute float aMatId;
uniform mat4 uVP;
varying vec3 vWorldPos;
varying vec3 vNormal;
varying vec3 vColor;
varying float vMatId;
void main() {
  vWorldPos = aPos;
  vNormal = aNormal;
  vColor = aColor;
  vMatId = aMatId;
  gl_Position = uVP * vec4(aPos, 1.0);
}
`;

const ENV_FS = PRECISION_HEADER + `
uniform vec3 uEyePos;
uniform vec3 uClimberPos;
varying vec3 vWorldPos;
varying vec3 vNormal;
varying vec3 vColor;
varying float vMatId;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

void main() {
  vec3 N = normalize(vNormal);
  vec3 V = normalize(uEyePos - vWorldPos);
  vec3 L1 = normalize(vec3(0.38, 0.76, 0.64));
  vec3 L2 = normalize(vec3(-0.45, 0.35, 0.82));

  float diff1 = max(dot(N, L1), 0.0);
  float diff2 = max(dot(N, L2), 0.0) * 0.32;
  float hemi = 0.52 + 0.24 * N.y;

  vec3 base = vColor;
  float camDist = length(uEyePos - vWorldPos);

  // 1. 岩壁面板：T-nut 螺孔网格 + 胶合板微磨砂质感 + 攀爬者墙面柔影
  if (vMatId > 0.5 && vMatId < 1.5) {
    float detailFade = 1.0 - smoothstep(1.6, 4.6, camDist);
    vec2 gridUV = fract(vWorldPos.xy / 0.24 + 0.5) - 0.5;
    float holeDist = length(gridUV * 0.24);
    float tnut = (1.0 - smoothstep(0.0055, 0.0095, holeDist)) * detailFade;
    base = mix(base, vec3(0.28, 0.32, 0.36), tnut * 0.72);

    // 胶合板接缝线 (每 1.2m)
    vec2 panelSeam = abs(fract(vWorldPos.xy / 1.22 + 0.5) - 0.5) * 1.22;
    float seam = (1.0 - smoothstep(0.003, 0.008, min(panelSeam.x, panelSeam.y))) * 0.14;
    base -= vec3(seam);

    // 微颗粒防滑涂层感
    float grain = (hash21(floor(vWorldPos.xy * 110.0)) - 0.5) * 0.025 * detailFade;
    base += vec3(grain);

    // 人物贴墙环境光遮蔽柔影
    float wallShadowDist = length(vec2((vWorldPos.x - uClimberPos.x) * 1.15, (vWorldPos.y - uClimberPos.y) * 0.72));
    float wallAO = 1.0 - 0.17 * exp(-wallShadowDist * wallShadowDist * 3.2);
    base *= wallAO;
  }
  // 2. 抱石海绵垫：分块缝线 + 安全边带 + 人物铅垂落地投影
  else if (vMatId > 1.5 && vMatId < 2.5) {
    vec2 matSeam = abs(fract(vWorldPos.xz / 1.18) - 0.5) * 1.18;
    float stitch = (1.0 - smoothstep(0.006, 0.014, min(matSeam.x, matSeam.y))) * 0.18;
    base -= vec3(stitch);

    // 边缘警示浅青条
    float edgeDist = min(2.35 - abs(vWorldPos.x), 2.95 - vWorldPos.z);
    if (edgeDist > 0.06 && edgeDist < 0.11) {
      base = mix(base, vec3(0.32, 0.85, 0.78), 0.35);
    }

    // 攀爬者垂直地面软阴影
    vec2 dPad = vWorldPos.xz - uClimberPos.xz;
    float shadowR = length(dPad * vec2(1.1, 1.25));
    float heightAtten = clamp(1.0 - uClimberPos.y * 0.14, 0.35, 1.0);
    float dropShadow = 0.34 * heightAtten * exp(-shadowR * shadowR * 5.2);
    base *= (1.0 - dropShadow);
  }
  // 4. 立体棱体 Volume：深岩灰磨砂面 + 棱线高光
  else if (vMatId > 3.5) {
    float fres = pow(1.0 - max(dot(N, V), 0.0), 3.0);
    base += vec3(0.08, 0.11, 0.14) * fres;
  }

  vec3 lit = base * (hemi * 0.62 + diff1 * 0.52 + diff2);
  gl_FragColor = vec4(lit, 1.0);
}
`;

const HOLD_VS = `
attribute vec3 aPos;
attribute vec3 aNormal;
attribute float aChalk;
attribute float aDetail;
uniform mat4 uVP;
uniform mat4 uModel;
varying vec3 vWorldPos;
varying vec3 vLocalPos;
varying vec3 vNormal;
varying float vChalk;
varying float vDetail;
void main() {
  vec4 wp = uModel * vec4(aPos, 1.0);
  vWorldPos = wp.xyz;
  vLocalPos = aPos;
  vec3 c0 = uModel[0].xyz;
  vec3 c1 = uModel[1].xyz;
  vec3 c2 = uModel[2].xyz;
  vNormal = normalize(
    c0 * (aNormal.x / max(dot(c0, c0), 1e-6)) +
    c1 * (aNormal.y / max(dot(c1, c1), 1e-6)) +
    c2 * (aNormal.z / max(dot(c2, c2), 1e-6))
  );
  vChalk = aChalk;
  vDetail = aDetail;
  gl_Position = uVP * wp;
}
`;

const HOLD_FS = PRECISION_HEADER + `
uniform vec3 uBaseColor;
uniform vec3 uEyePos;
uniform float uHighlight; // 0=普通, 1=当前选中支点, 0.45=可达高亮
uniform float uRoleFlag;  // 0=普通, 1=起步点, 2=TOP完攀点
varying vec3 vWorldPos;
varying vec3 vLocalPos;
varying vec3 vNormal;
varying float vChalk;
varying float vDetail;

float hash31(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}

float noise3(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = hash31(i + vec3(0.0, 0.0, 0.0));
  float n100 = hash31(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash31(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash31(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash31(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash31(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash31(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash31(i + vec3(1.0, 1.0, 1.0));
  float nx00 = mix(n000, n100, f.x);
  float nx10 = mix(n010, n110, f.x);
  float nx01 = mix(n001, n101, f.x);
  float nx11 = mix(n011, n111, f.x);
  float nxy0 = mix(nx00, nx10, f.y);
  float nxy1 = mix(nx01, nx11, f.y);
  return mix(nxy0, nxy1, f.z);
}

void main() {
  vec3 N = normalize(vNormal);
  vec3 V = normalize(uEyePos - vWorldPos);
  vec3 L1 = normalize(vec3(0.36, 0.78, 0.65));
  vec3 L2 = normalize(vec3(-0.52, 0.25, 0.80));

  float camDist = length(uEyePos - vWorldPos);
  float closeFade = 1.0 - smoothstep(0.9, 3.4, camDist);

  // 内六角固定螺丝沉孔金属质感
  if (vDetail < -0.75) {
    vec3 boltCol = vec3(0.15, 0.17, 0.20);
    vec3 H = normalize(L1 + V);
    float bSpec = pow(max(dot(N, H), 0.0), 28.0) * 0.45;
    gl_FragColor = vec4(boltCol + vec3(bSpec), 1.0);
    return;
  }

  bool isDualTexGlossy = vDetail > 0.62;
  float pocketAO = vDetail < -0.2 ? 0.52 : 1.0;

  // 树脂砂岩颗粒微凹凸感（放大观察时极其清晰细腻）
  float sandGrain = 0.0;
  if (!isDualTexGlossy) {
    float g1 = noise3(vLocalPos * 26.0);
    float g2 = noise3(vLocalPos * 58.0);
    sandGrain = ((g1 * 0.65 + g2 * 0.35) - 0.5) * 0.15 * (0.35 + 0.65 * closeFade);
  }

  vec3 col = uBaseColor + vec3(sandGrain);
  if (isDualTexGlossy) {
    col *= 0.90; // Dual-Tex 镜面区深邃平滑
  }

  // 程序化自然指印镁粉痕迹
  float chalkNoise = 0.55 + 0.45 * noise3(vLocalPos * 9.5 + vec3(2.1, 4.3, 1.7));
  float chalkMask = clamp(vChalk * chalkNoise, 0.0, 0.88);
  if (!isDualTexGlossy) {
    col = mix(col, vec3(0.96, 0.97, 0.98), chalkMask * 0.68);
  }

  // 贴墙边缘环境光遮蔽 (z 接近 0 时微暗，增强支点立体浮雕感)
  float baseAO = 0.72 + 0.28 * smoothstep(0.0, 0.22, vLocalPos.z);

  float diff1 = max(dot(N, L1), 0.0);
  float diff2 = max(dot(N, L2), 0.0) * 0.32;
  float hemi = 0.44 + 0.22 * N.y;

  vec3 H = normalize(L1 + V);
  float specPow = isDualTexGlossy ? 42.0 : 12.0;
  float specAmp = isDualTexGlossy ? 0.44 : 0.08 * (1.0 - chalkMask * 0.7);
  float spec = pow(max(dot(N, H), 0.0), specPow) * specAmp;

  vec3 lit = col * (hemi + diff1 * 0.68 + diff2) * baseAO * pocketAO + vec3(spec);

  // 菲涅尔边缘轮廓光：TOP 点自带淡金辉光，当前选中支点带醒目青白轮廓光
  float fresnel = pow(1.0 - max(dot(N, V), 0.0), 2.6);
  if (uRoleFlag > 1.5) {
    lit += vec3(1.0, 0.82, 0.24) * fresnel * 0.38;
  }
  if (uHighlight > 0.7) {
    lit += vec3(0.32, 0.96, 0.88) * (fresnel * 0.72 + 0.10);
  } else if (uHighlight > 0.2) {
    lit += vec3(0.25, 0.85, 0.95) * fresnel * 0.28;
  }

  gl_FragColor = vec4(lit, 1.0);
}
`;

const PRIM_VS = `
attribute vec3 aPos;
attribute vec3 aNormal;
uniform mat4 uVP;
uniform mat4 uModel;
varying vec3 vWorldPos;
varying vec3 vNormal;
void main() {
  vec4 wp = uModel * vec4(aPos, 1.0);
  vWorldPos = wp.xyz;
  vec3 c0 = uModel[0].xyz;
  vec3 c1 = uModel[1].xyz;
  vec3 c2 = uModel[2].xyz;
  vNormal = normalize(
    c0 * (aNormal.x / max(dot(c0, c0), 1e-6)) +
    c1 * (aNormal.y / max(dot(c1, c1), 1e-6)) +
    c2 * (aNormal.z / max(dot(c2, c2), 1e-6))
  );
  gl_Position = uVP * wp;
}
`;

const PRIM_FS = PRECISION_HEADER + `
uniform vec4 uColor;
uniform vec3 uEyePos;
uniform float uEmissive;
varying vec3 vWorldPos;
varying vec3 vNormal;
void main() {
  vec3 N = normalize(vNormal);
  vec3 V = normalize(uEyePos - vWorldPos);
  vec3 L = normalize(vec3(0.35, 0.78, 0.62));
  float diff = max(dot(N, L), 0.0);
  float hemi = 0.50 + 0.24 * N.y;
  float rim = pow(1.0 - max(dot(N, V), 0.0), 2.5) * 0.18;
  vec3 shaded = uColor.rgb * (hemi + diff * 0.55) + vec3(rim);
  vec3 finalCol = mix(shaded, uColor.rgb, uEmissive);
  gl_FragColor = vec4(finalCol, uColor.a);
}
`;

function compileShader(gl, type, source) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, source);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error('WebGL Shader compile failed: ' + info);
  }
  return sh;
}

function createProgram(gl, vsSrc, fsSrc, attrNames, uniformNames) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(prog);
    throw new Error('WebGL Program link failed: ' + info);
  }
  const attrs = {};
  attrNames.forEach((n) => {
    attrs[n] = gl.getAttribLocation(prog, n);
  });
  const uniforms = {};
  uniformNames.forEach((n) => {
    uniforms[n] = gl.getUniformLocation(prog, n);
  });
  return { prog, attrs, uniforms };
}

function uploadStaticMesh(gl, meshData) {
  const vbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, meshData.vertices, gl.STATIC_DRAW);

  const ibo = gl.createBuffer();
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, meshData.indices, gl.STATIC_DRAW);

  return {
    vbo,
    ibo,
    indexCount: meshData.indices.length
  };
}

// 四肢专属色环：左手冰蓝、右手薄荷绿、左脚琥珀黄、右脚珊瑚橙
const LIMB_COLORS = {
  LH: [0.22, 0.74, 0.97, 0.92],
  RH: [0.18, 0.86, 0.74, 0.92],
  LF: [0.98, 0.75, 0.14, 0.90],
  RF: [0.98, 0.56, 0.24, 0.90]
};

class BoulderRenderer {
  constructor(gl) {
    this.gl = gl;
    this.width = 375;
    this.height = 667;
    this.dpr = 2;

    // 预分配全部相机与临时模型矩阵，渲染循环内零 new
    this.projMat = math3d.createMat4();
    this.viewMat = math3d.createMat4();
    this.vpMat = math3d.createMat4();
    this.invVpMat = math3d.createMat4();
    this.tmpMat = math3d.createMat4();
    this.eyePos = new Float32Array([0, 1.8, 3.6]);
    this.timeSec = 0;

    this.envBuffers = null;
    this._initGL();
  }

  _initGL() {
    const gl = this.gl;
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);

    this.envProg = createProgram(
      gl,
      ENV_VS,
      ENV_FS,
      ['aPos', 'aNormal', 'aColor', 'aMatId'],
      ['uVP', 'uEyePos', 'uClimberPos']
    );

    this.holdProg = createProgram(
      gl,
      HOLD_VS,
      HOLD_FS,
      ['aPos', 'aNormal', 'aChalk', 'aDetail'],
      ['uVP', 'uModel', 'uBaseColor', 'uEyePos', 'uHighlight', 'uRoleFlag']
    );

    this.primProg = createProgram(
      gl,
      PRIM_VS,
      PRIM_FS,
      ['aPos', 'aNormal'],
      ['uVP', 'uModel', 'uColor', 'uEyePos', 'uEmissive']
    );

    // 上传 6 种雕塑支点原型网格
    const templates = meshes.buildHoldMeshTemplates();
    this.holdBuffers = {};
    Object.keys(templates).forEach((type) => {
      this.holdBuffers[type] = uploadStaticMesh(gl, templates[type]);
    });

    // 上传人体与指示器通用原语
    this.sphereBuf = uploadStaticMesh(gl, meshes.buildUnitSphereMesh(12, 16));
    this.limbBuf = uploadStaticMesh(gl, meshes.buildUnitLimbMesh(12, 4, 0.78));
    this.torusBuf = uploadStaticMesh(gl, meshes.buildUnitTorusMesh(26, 8, 0.14));
    this.coneBuf = uploadStaticMesh(gl, meshes.buildUnitConeMesh(12));
  }

  resize(width, height, dpr) {
    this.width = width || 375;
    this.height = height || 667;
    this.dpr = dpr || 2;
    const gl = this.gl;
    const vw = gl.drawingBufferWidth || Math.round(this.width * this.dpr);
    const vh = gl.drawingBufferHeight || Math.round(this.height * this.dpr);
    gl.viewport(0, 0, vw, vh);
  }

  setRouteEnvironment(route) {
    const gl = this.gl;
    if (this.envBuffers) {
      gl.deleteBuffer(this.envBuffers.vbo);
      gl.deleteBuffer(this.envBuffers.ibo);
    }
    const envMesh = meshes.buildEnvironmentMesh(route);
    this.envBuffers = uploadStaticMesh(gl, envMesh);
  }

  updateCamera(targetX, targetY, targetZ, yaw, pitch, dist) {
    const gl = this.gl;
    const vw = (gl && gl.drawingBufferWidth) || this.width;
    const vh = (gl && gl.drawingBufferHeight) || Math.max(1, this.height);
    const aspect = vw / Math.max(1, vh);
    math3d.perspectiveMat4(this.projMat, (46 * Math.PI) / 180, aspect, 0.12, 26.0);

    const cosP = Math.cos(pitch);
    const ex = targetX + Math.sin(yaw) * cosP * dist;
    const ey = Math.max(0.14, targetY + Math.sin(pitch) * dist);
    const ez = targetZ + Math.cos(yaw) * cosP * dist;

    this.eyePos[0] = ex;
    this.eyePos[1] = ey;
    this.eyePos[2] = ez;

    math3d.lookAtMat4(this.viewMat, ex, ey, ez, targetX, targetY, targetZ, 0, 1, 0);
    math3d.multiplyMat4(this.vpMat, this.projMat, this.viewMat);
    math3d.invertMat4(this.invVpMat, this.vpMat);
  }

  render(dt, route, physics, uiState) {
    const gl = this.gl;
    if (!gl || !route || !this.envBuffers) return;
    this.timeSec += dt;

    gl.clearColor(0.09, 0.13, 0.17, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.disable(gl.BLEND);

    // 1. 绘制整座 3D 岩壁、棱体 Volume、抱石垫与落地阴影（单次合批 DrawCall）
    this._drawEnvironment(physics.pose.pelvis);

    // 2. 绘制起步胶条与 TOP 完攀标识牌（贴合岩壁）
    this._bindPrimProgram();
    this._drawStartAndTopTags(route);

    // 3. 绘制全部精细 3D 雕塑支点
    this._drawHolds(route, physics, uiState);

    // 4. 绘制 3D 关节攀岩者与重心/抓握点位交互层
    this._bindPrimProgram();
    this._drawClimber(physics);

    // 开启混合绘制半透明战术标记：四肢色环、支点表面抓握点位球、重心核心球与铅垂线
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    this._drawTacticalOverlays(route, physics, uiState);
    gl.disable(gl.BLEND);
  }

  _drawEnvironment(climberPelvis) {
    const gl = this.gl;
    const p = this.envProg;
    gl.useProgram(p.prog);
    gl.uniformMatrix4fv(p.uniforms.uVP, false, this.vpMat);
    gl.uniform3fv(p.uniforms.uEyePos, this.eyePos);
    gl.uniform3fv(p.uniforms.uClimberPos, climberPelvis);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.envBuffers.vbo);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.envBuffers.ibo);

    const stride = 40; // 10 floats
    this._enableAttr(p.attrs.aPos, 3, stride, 0);
    this._enableAttr(p.attrs.aNormal, 3, stride, 12);
    this._enableAttr(p.attrs.aColor, 3, stride, 24);
    this._enableAttr(p.attrs.aMatId, 1, stride, 36);

    // 环境双面可见以防极端仰角边缘裁切
    gl.disable(gl.CULL_FACE);
    gl.drawElements(gl.TRIANGLES, this.envBuffers.indexCount, gl.UNSIGNED_SHORT, 0);
    gl.enable(gl.CULL_FACE);

    this._disableAttrs([p.attrs.aPos, p.attrs.aNormal, p.attrs.aColor, p.attrs.aMatId]);
  }

  _drawHolds(route, physics, uiState) {
    const gl = this.gl;
    const p = this.holdProg;
    gl.useProgram(p.prog);
    gl.uniformMatrix4fv(p.uniforms.uVP, false, this.vpMat);
    gl.uniform3fv(p.uniforms.uEyePos, this.eyePos);

    const holds = route.holds;
    const selectedHoldId = uiState.selectedHoldId;
    const activeLimb = uiState.activeLimb;
    let lastType = '';

    gl.disable(gl.CULL_FACE);
    for (let i = 0; i < holds.length; i++) {
      const h = holds[i];
      if (h.type !== lastType) {
        const buf = this.holdBuffers[h.type] || this.holdBuffers.jug;
        gl.bindBuffer(gl.ARRAY_BUFFER, buf.vbo);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buf.ibo);
        const stride = 32; // 8 floats
        this._enableAttr(p.attrs.aPos, 3, stride, 0);
        this._enableAttr(p.attrs.aNormal, 3, stride, 12);
        this._enableAttr(p.attrs.aChalk, 1, stride, 24);
        this._enableAttr(p.attrs.aDetail, 1, stride, 28);
        this._currHoldIndexCount = buf.indexCount;
        lastType = h.type;
      }

      let highlight = 0.0;
      if (h.id === selectedHoldId) {
        highlight = 1.0;
      }

      const roleFlag = h.role === 'top' ? 2.0 : (h.role === 'start' ? 1.0 : 0.0);

      gl.uniformMatrix4fv(p.uniforms.uModel, false, h.modelMat);
      gl.uniform3fv(p.uniforms.uBaseColor, h.color);
      gl.uniform1f(p.uniforms.uHighlight, highlight);
      gl.uniform1f(p.uniforms.uRoleFlag, roleFlag);

      gl.drawElements(gl.TRIANGLES, this._currHoldIndexCount, gl.UNSIGNED_SHORT, 0);
    }
    gl.enable(gl.CULL_FACE);
    this._disableAttrs([p.attrs.aPos, p.attrs.aNormal, p.attrs.aChalk, p.attrs.aDetail]);
  }

  _bindPrimProgram() {
    const gl = this.gl;
    const p = this.primProg;
    gl.useProgram(p.prog);
    gl.uniformMatrix4fv(p.uniforms.uVP, false, this.vpMat);
    gl.uniform3fv(p.uniforms.uEyePos, this.eyePos);
  }

  _bindPrimBuffer(buf) {
    const gl = this.gl;
    const p = this.primProg;
    gl.bindBuffer(gl.ARRAY_BUFFER, buf.vbo);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buf.ibo);
    this._enableAttr(p.attrs.aPos, 3, 24, 0);
    this._enableAttr(p.attrs.aNormal, 3, 24, 12);
    this._currPrimCount = buf.indexCount;
  }

  _drawPrim(modelMat, r, g, b, a, emissive) {
    const gl = this.gl;
    const p = this.primProg;
    gl.uniformMatrix4fv(p.uniforms.uModel, false, modelMat);
    gl.uniform4f(p.uniforms.uColor, r, g, b, a);
    gl.uniform1f(p.uniforms.uEmissive, emissive || 0.0);
    gl.drawElements(gl.TRIANGLES, this._currPrimCount, gl.UNSIGNED_SHORT, 0);
  }

  _drawStartAndTopTags(route) {
    this._bindPrimBuffer(this.limbBuf);
    const holds = route.holds;
    for (let i = 0; i < holds.length; i++) {
      const h = holds[i];
      const offX = h.nx * 0.008;
      const offY = h.ny * 0.008;
      const offZ = h.nz * 0.008;

      if (h.role === 'start') {
        // IFSC 竞赛风格起步白色胶带条
        const bx = h.x + offX - 0.12;
        const by = h.y + offY - 0.14;
        const bz = h.z + offZ;
        math3d.composeBoneMatrix(this.tmpMat, bx, by, bz, bx - 0.07, by - 0.11, bz, 0.011, 0.004);
        this._drawPrim(this.tmpMat, 0.96, 0.98, 0.99, 1.0, 0.65);

        if (h.startTag === 'BOTH') {
          // 双手合点起步贴两条 V 字胶条
          math3d.composeBoneMatrix(this.tmpMat, bx + 0.03, by, bz, bx + 0.10, by - 0.11, bz, 0.011, 0.004);
          this._drawPrim(this.tmpMat, 0.96, 0.98, 0.99, 1.0, 0.65);
        }
      } else if (h.role === 'top') {
        // TOP 点上方金色环冠标记
        this._bindPrimBuffer(this.torusBuf);
        math3d.composeHoldMatrix(
          this.tmpMat,
          h.x + h.nx * 0.012,
          h.y + h.ny * 0.012,
          h.z + h.nz * 0.012,
          h.nx, h.ny, h.nz,
          0,
          h.scale[0] * 1.48,
          h.scale[1] * 1.48,
          0.03
        );
        this._drawPrim(this.tmpMat, 0.99, 0.80, 0.18, 1.0, 0.72);
        this._bindPrimBuffer(this.limbBuf);
      }
    }
  }

  _drawClimber(physics) {
    const pose = physics.pose;
    // 当相机拉得极近微距观察支点时，人体自动转为轻微半透明，绝不挡住视线！
    const distToClimber = Math.hypot(
      this.eyePos[0] - pose.chest[0],
      this.eyePos[1] - pose.chest[1],
      this.eyePos[2] - pose.chest[2]
    );
    const alpha = distToClimber < 1.35 ? Math.max(0.24, (distToClimber - 0.55) / 0.8) : 1.0;
    if (alpha < 0.99) {
      this.gl.enable(this.gl.BLEND);
      this.gl.blendFunc(this.gl.SRC_ALPHA, this.gl.ONE_MINUS_SRC_ALPHA);
    }

    // 配色：清爽运动风（青蓝背心、深灰弹力攀岩短裤、自然肤色手臂、黑黄专业攀岩鞋、腰后镁粉袋）
    const skin = [0.94, 0.76, 0.64];
    const shirt = [0.08, 0.62, 0.58];
    const shorts = [0.17, 0.22, 0.29];
    const shoeMain = [0.13, 0.15, 0.19];
    const shoeAccent = [0.98, 0.78, 0.15];

    // 1. 骨骼胶囊段
    this._bindPrimBuffer(this.limbBuf);

    // 躯干 (骨盆 -> 胸腔，倒三角运动背心，精准内嵌于骨盆与肩关节球内不穿模)
    math3d.composeBoneMatrix(
      this.tmpMat,
      pose.chest[0], pose.chest[1], pose.chest[2],
      pose.pelvis[0], pose.pelvis[1], pose.pelvis[2],
      0.122, 0.074
    );
    this._drawPrim(this.tmpMat, shirt[0], shirt[1], shirt[2], alpha, 0.08);

    // 颈部连接段
    math3d.composeBoneMatrix(
      this.tmpMat,
      pose.chest[0], pose.chest[1] + 0.015, pose.chest[2],
      pose.head[0], pose.head[1] - 0.065, pose.head[2],
      0.036, 0.036
    );
    this._drawPrim(this.tmpMat, skin[0], skin[1], skin[2], alpha, 0.06);

    // 肩带横梁
    math3d.composeBoneMatrix(
      this.tmpMat,
      pose.shoulderL[0], pose.shoulderL[1], pose.shoulderL[2],
      pose.shoulderR[0], pose.shoulderR[1], pose.shoulderR[2],
      0.046, 0.046
    );
    this._drawPrim(this.tmpMat, shirt[0], shirt[1], shirt[2], alpha, 0.08);

    // 左右上臂 + 前臂（严格小于关节包覆球半径，彻底消除肩肘接缝露边穿模）
    math3d.composeBoneMatrix(this.tmpMat, pose.shoulderL[0], pose.shoulderL[1], pose.shoulderL[2], pose.elbowL[0], pose.elbowL[1], pose.elbowL[2], 0.037, 0.037);
    this._drawPrim(this.tmpMat, skin[0], skin[1], skin[2], alpha, 0.06);
    math3d.composeBoneMatrix(this.tmpMat, pose.elbowL[0], pose.elbowL[1], pose.elbowL[2], pose.handL[0], pose.handL[1], pose.handL[2], 0.033, 0.033);
    this._drawPrim(this.tmpMat, skin[0], skin[1], skin[2], alpha, 0.06);

    math3d.composeBoneMatrix(this.tmpMat, pose.shoulderR[0], pose.shoulderR[1], pose.shoulderR[2], pose.elbowR[0], pose.elbowR[1], pose.elbowR[2], 0.037, 0.037);
    this._drawPrim(this.tmpMat, skin[0], skin[1], skin[2], alpha, 0.06);
    math3d.composeBoneMatrix(this.tmpMat, pose.elbowR[0], pose.elbowR[1], pose.elbowR[2], pose.handR[0], pose.handR[1], pose.handR[2], 0.033, 0.033);
    this._drawPrim(this.tmpMat, skin[0], skin[1], skin[2], alpha, 0.06);

    // 左右大腿(短裤) + 小腿
    math3d.composeBoneMatrix(this.tmpMat, pose.hipL[0], pose.hipL[1], pose.hipL[2], pose.kneeL[0], pose.kneeL[1], pose.kneeL[2], 0.054, 0.054);
    this._drawPrim(this.tmpMat, shorts[0], shorts[1], shorts[2], alpha, 0.05);
    math3d.composeBoneMatrix(this.tmpMat, pose.kneeL[0], pose.kneeL[1], pose.kneeL[2], pose.footL[0], pose.footL[1], pose.footL[2], 0.040, 0.040);
    this._drawPrim(this.tmpMat, skin[0], skin[1], skin[2], alpha, 0.06);

    math3d.composeBoneMatrix(this.tmpMat, pose.hipR[0], pose.hipR[1], pose.hipR[2], pose.kneeR[0], pose.kneeR[1], pose.kneeR[2], 0.054, 0.054);
    this._drawPrim(this.tmpMat, shorts[0], shorts[1], shorts[2], alpha, 0.05);
    math3d.composeBoneMatrix(this.tmpMat, pose.kneeR[0], pose.kneeR[1], pose.kneeR[2], pose.footR[0], pose.footR[1], pose.footR[2], 0.040, 0.040);
    this._drawPrim(this.tmpMat, skin[0], skin[1], skin[2], alpha, 0.06);

    // 双脚专业攀岩鞋：鞋尖精准点在支点表面，鞋身向岩壁外侧 (+wn) 延伸，彻底杜绝穿墙穿点！
    const wn = pose.wallNormal;
    math3d.composeBoneMatrix(
      this.tmpMat,
      pose.footL[0], pose.footL[1], pose.footL[2],
      pose.footL[0] + wn[0] * 0.125, pose.footL[1] - 0.018, pose.footL[2] + wn[2] * 0.125,
      0.040, 0.032
    );
    this._drawPrim(this.tmpMat, shoeMain[0], shoeMain[1], shoeMain[2], alpha, 0.08);

    math3d.composeBoneMatrix(
      this.tmpMat,
      pose.footR[0], pose.footR[1], pose.footR[2],
      pose.footR[0] + wn[0] * 0.125, pose.footR[1] - 0.018, pose.footR[2] + wn[2] * 0.125,
      0.040, 0.032
    );
    this._drawPrim(this.tmpMat, shoeMain[0], shoeMain[1], shoeMain[2], alpha, 0.08);

    // 2. 球形关节、头部、双手、鞋尖橡胶头与腰后镁粉袋
    this._bindPrimBuffer(this.sphereBuf);

    // 骨盆短裤底座
    math3d.composeTranslationScale(this.tmpMat, pose.pelvis[0], pose.pelvis[1], pose.pelvis[2], 0.130, 0.092, 0.084);
    this._drawPrim(this.tmpMat, shorts[0], shorts[1], shorts[2], alpha, 0.05);

    // 腰后红色小镁粉袋（紧贴短裤后腰外侧，与重心环错开不穿模）
    math3d.composeTranslationScale(
      this.tmpMat,
      pose.pelvis[0] + wn[0] * 0.125,
      pose.pelvis[1] - 0.01,
      pose.pelvis[2] + wn[2] * 0.125,
      0.042, 0.056, 0.040
    );
    this._drawPrim(this.tmpMat, 0.92, 0.30, 0.28, alpha, 0.12);

    // 头部：干净利落的雕塑头型 + 运动发带（彻底消除之前双球体互穿产生的花斑穿模）
    math3d.composeTranslationScale(this.tmpMat, pose.head[0], pose.head[1], pose.head[2], 0.092, 0.104, 0.094);
    this._drawPrim(this.tmpMat, skin[0], skin[1], skin[2], alpha, 0.08);

    // 肩、髋、肘、膝全关节包覆球，无缝衔接
    math3d.composeTranslationScale(this.tmpMat, pose.shoulderL[0], pose.shoulderL[1], pose.shoulderL[2], 0.056, 0.056, 0.056);
    this._drawPrim(this.tmpMat, shirt[0], shirt[1], shirt[2], alpha, 0.08);
    math3d.composeTranslationScale(this.tmpMat, pose.shoulderR[0], pose.shoulderR[1], pose.shoulderR[2], 0.056, 0.056, 0.056);
    this._drawPrim(this.tmpMat, shirt[0], shirt[1], shirt[2], alpha, 0.08);
    math3d.composeTranslationScale(this.tmpMat, pose.hipL[0], pose.hipL[1], pose.hipL[2], 0.064, 0.064, 0.064);
    this._drawPrim(this.tmpMat, shorts[0], shorts[1], shorts[2], alpha, 0.05);
    math3d.composeTranslationScale(this.tmpMat, pose.hipR[0], pose.hipR[1], pose.hipR[2], 0.064, 0.064, 0.064);
    this._drawPrim(this.tmpMat, shorts[0], shorts[1], shorts[2], alpha, 0.05);

    math3d.composeTranslationScale(this.tmpMat, pose.elbowL[0], pose.elbowL[1], pose.elbowL[2], 0.043, 0.043, 0.043);
    this._drawPrim(this.tmpMat, skin[0], skin[1], skin[2], alpha, 0.06);
    math3d.composeTranslationScale(this.tmpMat, pose.elbowR[0], pose.elbowR[1], pose.elbowR[2], 0.043, 0.043, 0.043);
    this._drawPrim(this.tmpMat, skin[0], skin[1], skin[2], alpha, 0.06);
    math3d.composeTranslationScale(this.tmpMat, pose.kneeL[0], pose.kneeL[1], pose.kneeL[2], 0.052, 0.052, 0.052);
    this._drawPrim(this.tmpMat, skin[0], skin[1], skin[2], alpha, 0.06);
    math3d.composeTranslationScale(this.tmpMat, pose.kneeR[0], pose.kneeR[1], pose.kneeR[2], 0.052, 0.052, 0.052);
    this._drawPrim(this.tmpMat, skin[0], skin[1], skin[2], alpha, 0.06);

    // 双手掌指球（贴合在支点外表面）
    math3d.composeTranslationScale(this.tmpMat, pose.handL[0], pose.handL[1], pose.handL[2], 0.036, 0.040, 0.030);
    this._drawPrim(this.tmpMat, 0.96, 0.89, 0.84, alpha, 0.14);
    math3d.composeTranslationScale(this.tmpMat, pose.handR[0], pose.handR[1], pose.handR[2], 0.036, 0.040, 0.030);
    this._drawPrim(this.tmpMat, 0.96, 0.89, 0.84, alpha, 0.14);

    // 攀岩鞋黄色橡胶鞋尖
    math3d.composeTranslationScale(this.tmpMat, pose.footL[0], pose.footL[1], pose.footL[2], 0.034, 0.028, 0.034);
    this._drawPrim(this.tmpMat, shoeAccent[0], shoeAccent[1], shoeAccent[2], alpha, 0.18);
    math3d.composeTranslationScale(this.tmpMat, pose.footR[0], pose.footR[1], pose.footR[2], 0.034, 0.028, 0.034);
    this._drawPrim(this.tmpMat, shoeAccent[0], shoeAccent[1], shoeAccent[2], alpha, 0.18);

    // 额头运动发带圆环（半径略大于头部，干净包覆无穿模）
    this._bindPrimBuffer(this.torusBuf);
    math3d.composeHoldMatrix(
      this.tmpMat,
      pose.head[0], pose.head[1] + 0.028, pose.head[2],
      0, 1, 0,
      0,
      0.098, 0.098, 0.085
    );
    this._drawPrim(this.tmpMat, 0.08, 0.72, 0.65, alpha, 0.25);

    if (alpha < 0.99) {
      this.gl.disable(this.gl.BLEND);
    }
  }

  _drawTacticalOverlays(route, physics, uiState) {
    const pose = physics.pose;
    const pulse = 0.5 + 0.5 * Math.sin(this.timeSec * 5.2);

    // 1. 四肢位置标识色环（严格跟随手脚实际位置；离开岩点时淡化，不再遗留在空岩点上）
    this._bindPrimBuffer(this.torusBuf);
    const limbKeys = ['LH', 'RH', 'LF', 'RF'];
    const poseEnds = [pose.handL, pose.handR, pose.footL, pose.footR];
    for (let i = 0; i < 4; i++) {
      const k = limbKeys[i];
      const limb = physics.limbs[k];
      const endPos = poseEnds[i];
      const col = LIMB_COLORS[k];
      const isAct = uiState.activeLimb === k;
      const rScale = isAct ? (0.060 + 0.008 * pulse) : 0.046;
      const ringAlpha = limb.inContact ? (isAct ? 0.96 : 0.62) : (isAct ? 0.45 : 0.22);
      math3d.composeHoldMatrix(
        this.tmpMat,
        endPos[0] + limb.wallNormal[0] * 0.036,
        endPos[1] + limb.wallNormal[1] * 0.036,
        endPos[2] + limb.wallNormal[2] * 0.036,
        limb.wallNormal[0], limb.wallNormal[1], limb.wallNormal[2],
        0,
        rScale, rScale, 0.022
      );
      this._drawPrim(this.tmpMat, col[0], col[1], col[2], ringAlpha, 0.85);

      // 若脚正处于空白岩壁悬空踢抵/旗帜脚状态，在墙面落点绘制一圈淡淡的橡胶抵墙印记环
      if (!limb.isHand && limb.isWallSmear && limb.inContact) {
        math3d.composeHoldMatrix(
          this.tmpMat,
          limb.currPos[0] - limb.wallNormal[0] * 0.012,
          limb.currPos[1] - limb.wallNormal[1] * 0.012,
          limb.currPos[2] - limb.wallNormal[2] * 0.012,
          limb.wallNormal[0], limb.wallNormal[1], limb.wallNormal[2],
          0,
          0.075, 0.075, 0.015
        );
        this._drawPrim(this.tmpMat, 0.92, 0.96, 0.98, 0.45, 0.85);
      }
    }

    // 1.5 手点与脚点实时 3D 受力矢量箭头（仅对真实接触岩点的肢体绘制；离点肢体受力为 0，不显示箭头）
    if (uiState.showForceVectors !== false && physics.status !== 'fallen') {
      for (let i = 0; i < 4; i++) {
        const limb = physics.limbs[limbKeys[i]];
        if (!limb.inContact || limb.currentLoad <= 0.01) continue;

        const ratio = limb.loadRatio || 0;
        let fr = 0.20, fg = 0.90, fb = 0.72; // 安全青绿
        if (ratio >= 0.85) {
          fr = 0.98; fg = 0.28; fb = 0.32; // 超载警戒红
        } else if (ratio >= 0.55) {
          fr = 0.99; fg = 0.74; fb = 0.16; // 中高负载琥珀黄
        }

        // 起点略微外移到岩壁外侧确保脚点箭头清晰可见不穿墙
        const ox = limb.currPos[0] + limb.wallNormal[0] * 0.042;
        const oy = limb.currPos[1] + limb.wallNormal[1] * 0.042;
        const oz = limb.currPos[2] + limb.wallNormal[2] * 0.042;

        // 箭头总长随实际受力大小 (BW) 实时伸缩
        const totalLen = Math.min(0.46, 0.09 + limb.currentLoad * 0.34);
        const shaftLen = totalLen * 0.72;
        const dx = limb.forceDir[0];
        const dy = limb.forceDir[1];
        // 脚点箭头 Z 分量略微外偏避免扎进墙内被遮挡
        const dz = limb.isHand ? limb.forceDir[2] : Math.max(-0.08, limb.forceDir[2]);
        const dLen = Math.hypot(dx, dy, dz) || 1;
        const nx = dx / dLen;
        const ny = dy / dLen;
        const nz = dz / dLen;

        const mx = ox + nx * shaftLen;
        const my = oy + ny * shaftLen;
        const mz = oz + nz * shaftLen;
        const ex = ox + nx * totalLen;
        const ey = oy + ny * totalLen;
        const ez = oz + nz * totalLen;

        const shaftR = 0.0085 + Math.min(0.006, limb.currentLoad * 0.008);
        const headR = shaftR * 2.25;

        this._bindPrimBuffer(this.limbBuf);
        math3d.composeBoneMatrix(this.tmpMat, ox, oy, oz, mx, my, mz, shaftR, shaftR);
        this._drawPrim(this.tmpMat, fr, fg, fb, 0.92, 0.85);

        this._bindPrimBuffer(this.coneBuf);
        math3d.composeBoneMatrix(this.tmpMat, mx, my, mz, ex, ey, ez, headR, headR);
        this._drawPrim(this.tmpMat, fr, fg, fb, 0.96, 0.90);
      }
      this._bindPrimBuffer(this.torusBuf);
    }

    // 2. 重心核心球 + 地面铅垂线 + 支撑落点环
    let cogR = 0.16, cogG = 0.92, cogB = 0.78;
    if (physics.mode === 'real') {
      if (physics.stability < 32) {
        cogR = 0.98; cogG = 0.26; cogB = 0.30; // 危险红
      } else if (physics.stability < 62) {
        cogR = 0.98; cogG = 0.74; cogB = 0.15; // 警戒琥珀
      }
    } else {
      cogR = 0.28; cogG = 0.84; cogB = 0.98; // 试线冰蓝
    }

    // 海绵垫上的重心投影环
    math3d.composeHoldMatrix(
      this.tmpMat,
      pose.cogProjFloor[0], 0.008, pose.cogProjFloor[2],
      0, 1, 0, 0,
      0.11, 0.11, 0.03
    );
    this._drawPrim(this.tmpMat, cogR, cogG, cogB, 0.55, 0.9);

    // 骨盆腰围重心光环（环绕骨盆不与镁粉袋相交穿模）
    this._bindPrimBuffer(this.torusBuf);
    math3d.composeHoldMatrix(
      this.tmpMat,
      pose.pelvis[0],
      pose.pelvis[1] - 0.02,
      pose.pelvis[2],
      0, 1, 0,
      0,
      0.165, 0.165, 0.06
    );
    this._drawPrim(this.tmpMat, cogR, cogG, cogB, 0.72, 0.92);

    // 重心铅垂细光束
    this._bindPrimBuffer(this.limbBuf);
    math3d.composeBoneMatrix(
      this.tmpMat,
      pose.pelvis[0], pose.pelvis[1] - 0.09, pose.pelvis[2],
      pose.cogProjFloor[0], 0.01, pose.cogProjFloor[2],
      0.005, 0.005
    );
    this._drawPrim(this.tmpMat, cogR, cogG, cogB, 0.34, 0.95);

    // 3. 当前选中支点表面的【所有可选抓握位置】3D 靶点标记（可直接点击 3D 点位切换抓握位置！）
    if (uiState.selectedHoldId) {
      const hold = physics.findHold(uiState.selectedHoldId);
      if (hold && hold.spots) {
        for (let i = 0; i < hold.spots.length; i++) {
          const sp = hold.spots[i];
          const isChosen = sp.id === uiState.selectedSpotId;
          const lift = 0.016;
          const sx = sp.wx + hold.nx * lift;
          const sy = sp.wy + hold.ny * lift;
          const sz = sp.wz + hold.nz * lift;

          this._bindPrimBuffer(this.sphereBuf);
          const rad = isChosen ? (0.024 + 0.004 * pulse) : 0.017;
          math3d.composeTranslationScale(this.tmpMat, sx, sy, sz, rad, rad, rad);
          if (isChosen) {
            this._drawPrim(this.tmpMat, 0.20, 0.98, 0.84, 0.96, 0.95);
          } else {
            this._drawPrim(this.tmpMat, 1.0, 1.0, 1.0, 0.72, 0.88);
          }

          if (isChosen) {
            // 绘制该抓握位置的外发光靶环 + 最佳发力方向指示短针
            this._bindPrimBuffer(this.torusBuf);
            math3d.composeHoldMatrix(
              this.tmpMat,
              sx, sy, sz,
              hold.nx, hold.ny, hold.nz,
              0,
              0.044 + 0.006 * pulse,
              0.044 + 0.006 * pulse,
              0.03
            );
            this._drawPrim(this.tmpMat, 0.20, 0.98, 0.84, 0.92, 0.95);

            this._bindPrimBuffer(this.limbBuf);
            math3d.composeBoneMatrix(
              this.tmpMat,
              sx, sy, sz,
              sx - sp.pullX * 0.085,
              sy - sp.pullY * 0.085,
              sz - sp.pullZ * 0.085,
              0.006, 0.006
            );
            this._drawPrim(this.tmpMat, 0.99, 0.88, 0.30, 0.88, 0.95);
          }
        }
      }
    }

    this._disableAttrs([this.primProg.attrs.aPos, this.primProg.attrs.aNormal]);
  }

  _enableAttr(loc, size, stride, offset) {
    if (loc < 0) return;
    const gl = this.gl;
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride, offset);
  }

  _disableAttrs(locs) {
    const gl = this.gl;
    for (let i = 0; i < locs.length; i++) {
      if (locs[i] >= 0) gl.disableVertexAttribArray(locs[i]);
    }
  }

  destroy() {
    const gl = this.gl;
    if (!gl) return;
    try {
      if (this.envBuffers) {
        gl.deleteBuffer(this.envBuffers.vbo);
        gl.deleteBuffer(this.envBuffers.ibo);
      }
      Object.keys(this.holdBuffers || {}).forEach((k) => {
        gl.deleteBuffer(this.holdBuffers[k].vbo);
        gl.deleteBuffer(this.holdBuffers[k].ibo);
      });
    } catch (e) {
      // ignore cleanup errors on page unload
    }
  }
}

module.exports = {
  LIMB_COLORS,
  BoulderRenderer
};
