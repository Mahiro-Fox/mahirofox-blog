import * as THREE from 'three';

/**
 * 极光夜空着色器，移植自掘金教程（原始效果来自 shadertoy XtGGRt）。
 *
 * 相对教程代码的改动：
 * 1. 降级为 GLSL ES 1.00：教程的 nmzHash33 使用 uvec3 位运算（>> / ^），
 *    WebGL1 不支持整数位运算，星星随机改用浮点哈希 hash33，视觉等价。
 * 2. 循环上界改为编译期常量，再用 uniform 提前 break：
 *    ES 1.00 要求 for 循环的边界是常量表达式，不能直接用 uSteps / iterations。
 * 3. vWorldDirection 归一化后再参与计算，消除球面顶点插值造成的长度误差。
 * 4. 视角旋转交给 mesh 自身（拖拽），不再在着色器里按 cameraDirection 二次旋转 rd。
 * 5. 亮度、色相流动改成 uniform，便于面板实时调节。
 */

/** 光线步进 / 噪声迭代的档位配置 */
export interface AuroraQuality {
  /** 光线步进采样次数：越大极光层次越细，开销越高 */
  steps: number;
  /** 噪声迭代次数：越大纹理越碎 */
  iterations: number;
}

export const auroraVertexShader = `
varying vec3 vWorldDirection;

void main() {
  vec4 worldPosition = modelMatrix * vec4(position, 1.0);
  vWorldDirection = worldPosition.xyz;
  gl_Position = projectionMatrix * viewMatrix * worldPosition;
}
`;

export const auroraFragmentShader = `
#define time uTime
#define MAX_STEPS 64
#define MAX_ITERATIONS 8

uniform float uTime;
uniform float uSteps;
uniform float uIterations;
uniform float uExposure;
uniform float uHueFlow;
uniform vec3 uHueOffset;

varying vec3 vWorldDirection;

mat2 mm2(in float a) {
  float c = cos(a), s = sin(a);
  return mat2(c, s, -s, c);
}

mat2 m2 = mat2(0.95534, 0.29552, -0.29552, 0.95534);

float tri(in float x) {
  return clamp(abs(fract(x) - 0.5), 0.01, 0.49);
}

vec2 tri2(in vec2 p) {
  return vec2(tri(p.x) + tri(p.y), tri(p.y + tri(p.x)));
}

float hash21(in vec2 n) {
  return fract(sin(dot(n, vec2(12.9898, 4.1414))) * 43758.5453);
}

/** 浮点版 3D 哈希，替代教程中依赖整数位运算的 nmzHash33 */
vec3 hash33(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.xxy + p.yxx) * p.zyx);
}

float triNoise2d(in vec2 p, float spd) {
  float z = 1.8;
  float z2 = 2.5;
  float rz = 0.0;
  p *= mm2(p.x * 0.06);
  vec2 bp = p;

  for (int i = 0; i < MAX_ITERATIONS; i++) {
    if (float(i) >= uIterations) break;
    vec2 dg = tri2(bp * 1.85) * 0.75;
    dg *= mm2(time * spd);
    p -= dg / z2;
    bp *= 1.3;
    z2 *= 0.45;
    z *= 0.42;
    p *= 1.21 + (rz - 1.0) * 0.02;

    rz += tri(p.x + tri(p.y)) * z;
    p *= -m2;
  }
  return clamp(1.0 / pow(rz * 29.0, 1.3), 0.0, 0.55);
}

vec4 aurora(vec3 ro, vec3 rd) {
  vec4 col = vec4(0.0);
  vec4 avgCol = vec4(0.0);

  // 教程的「色相动态变化」：在 uHueOffset 上叠加随时间漂移的偏移
  vec3 hue = uHueOffset;
  if (uHueFlow > 0.5) {
    hue += vec3(
      sin(time * 0.1) * 0.5,
      cos(time * 0.2) * 0.3,
      sin(time * 0.15) * 0.4
    );
  }

  for (int i = 0; i < MAX_STEPS; i++) {
    if (float(i) >= uSteps) break;
    float fi = float(i);
    // 随机偏移，打散采样带的规律性
    float of = 0.006 * hash21(gl_FragCoord.xy) * smoothstep(0.0, 15.0, fi);
    float pt = ((0.8 + pow(fi, 1.4) * 0.002) - ro.y) / (rd.y * 2.0 + 0.4);
    pt -= of;
    vec3 bpos = ro + pt * rd;
    vec2 p = bpos.zx;
    float rzt = triNoise2d(p, 0.06);

    vec4 col2 = vec4(0.0, 0.0, 0.0, rzt);
    col2.rgb = (sin(1.0 - hue + fi * 0.043) * 0.5 + 0.5) * rzt;

    avgCol = mix(avgCol, col2, 0.5);
    col += avgCol * exp2(-fi * 0.065 - 2.5) * smoothstep(0.0, 5.0, fi);
  }

  col *= clamp(rd.y * 15.0 + 0.4, 0.0, 1.0);
  return col * uExposure;
}

vec3 stars(in vec3 p) {
  vec3 c = vec3(0.0);
  float res = 1920.0;

  for (int i = 0; i < 4; i++) {
    vec3 q = fract(p * (0.15 * res)) - 0.5;
    vec3 id = floor(p * (0.15 * res));
    vec2 rn = hash33(id).xy;

    float c2 = 1.0 - smoothstep(0.0, 0.6, length(q));
    c2 *= step(rn.x, 0.0005 + float(i * i) * 0.001);
    c += c2 * (mix(vec3(1.0, 0.49, 0.1), vec3(0.75, 0.9, 1.0), rn.y) * 0.1 + 0.9);

    p *= 1.3;
  }
  return c * c * 0.8;
}

vec3 bg(in vec3 rd) {
  float sd = dot(normalize(vec3(-0.5, -0.6, 0.9)), rd) * 0.5 + 0.5;
  sd = pow(sd, 5.0);
  vec3 col = mix(vec3(0.05, 0.1, 0.2), vec3(0.1, 0.05, 0.2), sd);
  return col * 0.63;
}

void main() {
  // 视角旋转由 mesh 自身完成，这里直接使用世界空间方向
  vec3 rd = normalize(vWorldDirection);
  vec3 brd = rd;

  float fade = smoothstep(0.0, 0.01, abs(brd.y)) * 0.1 + 0.9;
  vec3 col = bg(brd) * fade;

  if (brd.y > 0.0) {
    // 上半天空：极光 + 星空
    vec4 aur = smoothstep(0.0, 1.5, aurora(vec3(0.0), brd)) * fade;
    col += stars(brd);
    col = col * (1.0 - aur.a) + aur.rgb;
  } else {
    // 下半天空：更暗的背景 + 地面反射光
    brd.y = abs(brd.y);
    col = bg(brd) * fade * 0.6;
    vec4 aur = smoothstep(0.0, 2.5, aurora(vec3(0.0), brd));
    col += stars(brd) * 0.1;
    col = col * (1.0 - aur.a) + aur.rgb;
    vec3 pos = (0.5 / brd.y) * brd;
    float nz2 = triNoise2d(pos.xz * vec2(0.5, 0.7), 0.0);
    col += mix(vec3(0.2, 0.25, 0.5) * 0.08, vec3(0.3, 0.3, 0.5) * 0.7, nz2 * 0.4);
  }

  gl_FragColor = vec4(col, 1.0);
}
`;

/** 生成材质 uniform；色相偏移沿用教程默认值 vec3(2.15, -0.5, 1.8) */
export function createAuroraUniforms(quality: AuroraQuality) {
  return {
    uTime: { value: 0 },
    uSteps: { value: quality.steps },
    uIterations: { value: quality.iterations },
    uExposure: { value: 1.8 },
    uHueFlow: { value: 0 },
    uHueOffset: { value: new THREE.Vector3(2.15, -0.5, 1.8) },
  };
}
