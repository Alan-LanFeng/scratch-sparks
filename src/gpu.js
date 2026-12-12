// 刮出火花 · WebGPU 渲染。
// 一帧的顺序：刮痕和余热画进遮罩贴图 → 计算着色器推进粒子 → 场景（霓虹背景、卡片、电弧、粒子）画进一张 HDR 贴图
// → 泛光（逐级缩小再放大）→ 合成（震屏、冲击波扭曲、色差、闪光）到画布。
// 画面参数都在下面的 WGSL 里，旁边有注释；强度类的数在 config.js 的 juice 里。
import { config, foils, tiers, goal } from './config.js';
import { drawCoat } from './faces.js';

const MASK_W = 1024, MASK_H = 640;   // 刮痕遮罩的分辨率（红：刮掉多少；绿：刚刮过的余热）
const MAX_P = 6144;                  // 粒子上限
const P_FLOATS = 16;                 // 每个粒子 16 个浮点数（64 字节）
const MAX_STAMPS = 1024;             // 一帧最多画进遮罩的刮痕数
const MAX_SEGS = 768;                // 一帧最多画的电弧线段数
const RAMP_TIME = 0.2;               // 整格揭开时，涂层化开用的秒数
const HEAT_FADE = 7;                 // 余热每秒衰减的速度
const HDR = 'rgba16float';
const BLOOM_LEVELS = 5;
const U_FLOATS = 92;

const hexRgb = hex => { const n = parseInt(hex.slice(1), 16); return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]; };
const RING_HUES = [...tiers.map(t => hexRgb(t.inkA)), hexRgb(goal.inkB)];   // 背景七圈霓虹的颜色

const NOISE = /* wgsl */`
fn hash21(p: vec2f) -> f32 {
  var p3 = fract(vec3f(p.x, p.y, p.x) * 0.1031);
  p3 = p3 + vec3f(dot(p3, p3.yzx + vec3f(33.33)));
  return fract((p3.x + p3.y) * p3.z);
}
fn vnoise(p: vec2f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let w = f * f * (vec2f(3.0) - 2.0 * f);
  let a = hash21(i);
  let b = hash21(i + vec2f(1.0, 0.0));
  let c = hash21(i + vec2f(0.0, 1.0));
  let d = hash21(i + vec2f(1.0, 1.0));
  return mix(mix(a, b, w.x), mix(c, d, w.x), w.y);
}
fn fbm(p: vec2f) -> f32 {
  var q = p;
  var amp = 0.5;
  var sum = 0.0;
  for (var i = 0; i < 4; i++) {
    sum += amp * vnoise(q);
    q = q * 2.03 + vec2f(17.1, 9.2);
    amp *= 0.5;
  }
  return sum;
}
fn sdRound(p: vec2f, b: vec2f, r: f32) -> f32 {
  let q = abs(p) - b + vec2f(r);
  return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0) - r;
}
fn rot2(p: vec2f, a: f32) -> vec2f {
  let c = cos(a);
  let s = sin(a);
  return vec2f(p.x * c - p.y * s, p.x * s + p.y * c);
}
// 彩虹色：h 每走 1 转一圈
fn pal(h: f32) -> vec3f {
  return vec3f(0.5) + 0.5 * cos(6.2832 * (vec3f(h) + vec3f(0.0, 0.33, 0.67)));
}
`;

const UNIFORMS = /* wgsl */`
struct U {
  res: vec4f,    // 画布宽、高（像素），时间（秒），这一帧的时长
  rest: vec4f,   // 卡片停稳时的中心 x、y，半宽、半高（像素）：背景的霓虹圈围着它
  card: vec4f,   // 卡片当前的中心 x、y，半宽、半高
  anim: vec4f,   // 旋转（弧度），不透明度，中奖闪光，没中变暗
  tilt: vec4f,   // 倾斜系数 x、y（每像素），高压卡（0/1），听牌的紧张度（0–1）
  ptr: vec4f,    // 刮片在卡面上的位置 x、y（逻辑像素），半径，是否显示
  ptr2: vec4f,   // 是否按下，刮的力度（0–1），预留
  motor: vec4f,  // 小马达 x、y，半径，是否显示
  foilA: vec4f,  // 涂层暗色 rgb，镭射强度
  foilB: vec4f,  // 涂层亮色 rgb，光泽度
  inkA: vec4f,   // 卡的主色 rgb，桌上有没有卡
  inkB: vec4f,   // 卡的辅色 rgb
  stage: vec4f,  // 通电进度，连击（0–1），过载（0–1），通关（0–1）
  misc: vec4f,   // 重力（像素/秒²），减弱动态，视差 x、y
  lit: array<vec4f, 2>,    // 七圈霓虹各自的亮度
  hues: array<vec4f, 7>,   // 七圈霓虹各自的颜色
};
@group(0) @binding(0) var<uniform> u: U;
`;

// ---------- 背景：七圈霓虹管围着卡片 ----------
const BG_WGSL = UNIFORMS + NOISE + /* wgsl */`
struct VOut { @builtin(position) pos: vec4f };

@vertex fn vs(@builtin(vertex_index) i: u32) -> VOut {
  var tri = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  var o: VOut;
  o.pos = vec4f(tri[i], 0.0, 1.0);
  return o;
}

@fragment fn fs(in: VOut) -> @location(0) vec4f {
  let res = u.res.xy;
  let px = in.pos.xy;
  let uv = px / res;
  let t = u.res.z;
  let calm = 1.0 - u.misc.y;              // 减弱动态时为 0
  let glow = u.stage.x;
  let over = u.stage.z;
  let won = u.stage.w;
  let energy = u.ptr2.y;

  // 底色：很暗的紫黑，加一层随进度变浓的彩雾
  var col = mix(vec3f(0.020, 0.016, 0.045), vec3f(0.050, 0.022, 0.085), uv.y);
  let fog = fbm(uv * vec2f(2.2, 1.6) + vec2f(t * 0.015 * calm, 0.0));
  col += mix(vec3f(0.11, 0.02, 0.20), vec3f(0.02, 0.10, 0.21), fog) * fog * (0.12 + 0.45 * glow + 0.25 * over);

  // 七圈霓虹：一圈套一圈围着卡片，间距以卡片半高为单位。买到第几档卡就亮到第几圈，通关全亮。
  let hh = max(u.rest.w, 1.0);
  let q = (px - u.rest.xy) / hh;
  let asp = u.rest.z / hh;
  var haze = vec3f(0.0);
  var tubes = vec3f(0.0);
  for (var k = 0; k < 7; k++) {
    let fk = f32(k);
    let m = 0.10 + 0.085 * fk;                                  // 这一圈离卡片边缘多远
    let ang = 0.012 * sin(t * 0.23 + fk * 1.3) * calm;          // 轻微摆动
    let par = u.misc.zw * (0.006 * (fk + 1.0));                 // 视差：越外圈动得越多
    let qq = rot2(q - par, ang);
    let d = abs(sdRound(qq, vec2f(asp + m, 1.0 + m), 0.11 + m));
    var lit = u.lit[k / 4][k % 4];
    var hue = u.hues[k].rgb;
    hue = mix(hue, pal(fk * 0.13 + t * 0.7), over * 0.8);       // 过载：彩虹轮转
    hue = mix(hue, pal(fk * 0.11 - t * 0.35), won);
    lit = max(lit, won * (0.55 + 0.45 * sin(t * 4.0 - fk * 0.9)));
    let a = atan2(qq.y, qq.x);
    let chase = 0.70 + 0.30 * sin(a * 2.0 - t * (1.1 + 0.22 * fk) * calm + fk * 2.1);   // 沿着灯管跑的亮点
    let w = 0.0075;
    let core = 1.0 - smoothstep(w * 0.4, w, d);
    let halo = exp(-d * 17.0);
    let on = lit * chase * (1.0 + energy * 0.5 + over * 0.6);
    tubes += hue * core * on * 2.4 + vec3f(0.085, 0.075, 0.130) * core * (1.0 - min(lit, 1.0));
    haze += hue * halo * on * 0.16;
  }
  // 光晕打在墙上，带一层印刷网点
  let hl = clamp(dot(haze, vec3f(0.6)), 0.0, 1.0);
  let hc = fract(rot2(px, 0.6) / (res.y / 120.0)) - vec2f(0.5);
  let dotr = 0.10 + 0.36 * hl;
  let dots = 1.0 - smoothstep(dotr - 0.06, dotr, length(hc));
  col += haze * (0.45 + 0.85 * dots);
  col += tubes;

  // 中奖的一瞬间、过载和通关时，从卡片后面扫出来的光束
  let ba = atan2(q.y, q.x);
  let b1 = pow(max(0.0, sin(ba * 5.0 + t * 0.5 * calm)), 14.0);
  let b2 = pow(max(0.0, sin(ba * 3.0 - t * 0.37 * calm + 1.3)), 18.0);
  col += pal(ba * 0.16 + t * 0.12) * (b1 + b2) * exp(-length(q) * 0.25) * (over * 0.55 + won * 0.6 + u.anim.z * 0.4);

  // 卡片底下的灯光和贴着桌面的影子
  let rel = rot2(px - u.card.xy, -u.anim.x);
  let sd = sdRound(rel, u.card.zw, u.card.w * 0.11);
  let vis = u.anim.y * u.inkA.w;
  let under = exp(-max(sd, 0.0) / (u.card.w * 0.30)) * vis;
  let ucol = mix(u.inkA.rgb, u.inkB.rgb, 0.5 + 0.5 * sin(t * 1.1 + rel.x / max(u.card.z, 1.0) * 2.0));
  col += ucol * under * (0.16 + 0.45 * energy + 0.30 * u.tilt.w + 0.5 * u.anim.z) * (1.0 - u.anim.w * 0.7);
  col *= 1.0 - 0.55 * (1.0 - smoothstep(-u.card.w * 0.04, u.card.w * 0.10, sd)) * vis;

  // 四角压暗，再加一点抖动防色带
  let v = uv - vec2f(0.5);
  col *= 1.0 - 0.9 * dot(v, v);
  col += vec3f((hash21(px) - 0.5) / 255.0);
  return vec4f(max(col, vec3f(0.0)), 1.0);
}
`;

// ---------- 卡片 ----------
const CARD_WGSL = UNIFORMS + NOISE + /* wgsl */`
@group(1) @binding(0) var samp: sampler;
@group(1) @binding(1) var faceTex: texture_2d<f32>;   // 印在卡上的内容
@group(1) @binding(2) var coatTex: texture_2d<f32>;   // 红：哪里有涂层；绿：涂层上的花纹
@group(1) @binding(3) var maskTex: texture_2d<f32>;   // 红：刮掉了多少；绿：刚刮过的余热

const CARD = vec2f(${config.cardW}.0, ${config.cardH}.0);

struct COut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };

@vertex fn vs(@builtin(vertex_index) i: u32) -> COut {
  var quad = array<vec2f, 4>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0), vec2f(1.0, 1.0));
  let k = quad[i];
  let l = rot2(k * u.card.zw, u.anim.x);
  let w = 1.0 + dot(l, u.tilt.xy);          // 倾斜：一边近一边远
  let p = u.card.xy + l / w;
  let ndc = vec2f(p.x / u.res.x * 2.0 - 1.0, 1.0 - p.y / u.res.y * 2.0);
  var o: COut;
  o.pos = vec4f(ndc * w, 0.0, w);
  o.uv = k * 0.5 + vec2f(0.5);
  return o;
}

// 刮开的阈值加一点噪声，边缘就是毛的；力度不够时只会刮出零星的点
fn edgeAt(lp: vec2f) -> f32 {
  return 0.5 + (vnoise(lp * 0.85) - 0.5) * 0.24 + (vnoise(lp * 0.21 + vec2f(31.7, 11.3)) - 0.5) * 0.16;
}

@fragment fn fs(in: COut) -> @location(0) vec4f {
  let uv = in.uv;
  let lp = uv * CARD;
  let t = u.res.z;
  let shift = vec2f(-3.0, -4.0);
  let face = textureSample(faceTex, samp, uv).rgb;
  let coat = textureSample(coatTex, samp, uv);
  let mk = textureSample(maskTex, samp, uv);
  let coatS = textureSample(coatTex, samp, uv + shift / CARD).r;
  let mS = textureSample(maskTex, samp, uv + shift / CARD).r;

  let unit = ${config.cardW / 2}.0 / max(u.card.z, 1.0);     // 一个屏幕像素合多少逻辑像素
  let d = sdRound(lp - CARD * 0.5, CARD * 0.5, 22.0);
  let alpha = (1.0 - smoothstep(-unit, unit, d)) * u.anim.y;
  let charge = u.tilt.z;
  let tension = u.tilt.w;
  let energy = u.ptr2.y;

  let thr = edgeAt(lp);
  let rev = smoothstep(thr - 0.05, thr + 0.05, mk.r);
  let covered = coat.r * (1.0 - rev);
  let thrS = edgeAt(lp + shift);
  let coveredS = coatS * (1.0 - smoothstep(thrS - 0.05, thrS + 0.05, mS));

  // 卡面：黑底上的霓虹油墨。越亮越艳的地方越往 HDR 里推，泛光会让它发光。
  var paper = face;
  let lum = dot(paper, vec3f(0.299, 0.587, 0.114));
  let sat = max(paper.r, max(paper.g, paper.b)) - min(paper.r, min(paper.g, paper.b));
  paper += paper * (sat * 0.9 + lum * 0.25) * (0.30 + 0.5 * u.anim.z);
  paper *= 1.0 - 0.45 * coveredS * (1.0 - covered);          // 涂层有厚度，在卡面上留一道影子
  let grey = dot(paper, vec3f(0.299, 0.587, 0.114));
  paper = mix(paper, vec3f(grey) * 0.55, u.anim.w * 0.75);   // 没中：断电变灰
  paper += u.inkB.rgb * u.anim.z * 0.16;                     // 中奖：闪一下

  // 涂层：拉丝金属 + 镭射彩虹（跟着花纹、刮片位置和卡片倾斜变色）+ 闪粉
  let brush = vnoise(vec2f(lp.x * 0.045, lp.y * 1.7)) * 0.62 + vnoise(vec2f(lp.x * 0.33, lp.y * 4.3)) * 0.38;
  var foil = mix(u.foilA.rgb, u.foilB.rgb, brush);
  let span = CARD.x + CARD.y * 0.55;
  let diag = (lp.x + lp.y * 0.55) / span;
  let idle = fract(t * 0.09) * 1.8 - 0.4;
  let follow = (u.ptr.x + u.ptr.y * 0.55) / span;
  let mid = mix(idle, follow, u.ptr.w);
  let tiltPh = (u.tilt.x * u.card.z + u.tilt.y * u.card.w) * 9.0;
  let irid = clamp(u.foilA.a + charge * 0.6, 0.0, 1.0);
  let hue = diag * 1.7 + brush * 0.35 + coat.g * 0.42 + mid * 0.7 + tiltPh + charge * t * 0.35;
  foil = mix(foil, foil * 0.45 + pal(hue) * 0.75, irid * (0.55 + 0.45 * coat.g));
  foil *= 1.0 - coat.g * 0.16;
  let bd = (diag - mid) * 6.0;
  let band = exp(-bd * bd);                                  // 扫过去的一道高光
  foil += vec3f(1.0) * band * u.foilB.a * 0.20 * (0.5 + 0.5 * brush);
  let gh = hash21(floor(lp * 0.55));
  let tw = pow(max(0.0, sin(t * (2.0 + gh * 5.0) + gh * 40.0 + diag * 30.0 + tiltPh * 20.0)), 24.0);
  foil += pal(gh * 3.0 + hue) * step(0.90, gh) * tw * (0.35 + band * 1.2 + charge * 0.8) * 2.2;
  foil += u.inkB.rgb * tension * (0.10 + 0.10 * sin(t * 9.0));   // 听牌：没刮的地方一下一下地亮
  // 高压卡：涂层上爬着电丝
  let fil = pow(1.0 - abs(vnoise(lp * 0.035 + vec2f(t * 0.9, t * 0.4)) - 0.5) * 2.0, 34.0);
  foil += vec3f(0.75, 0.95, 1.0) * fil * charge * 1.1;
  foil += vec3f(0.9, 0.95, 1.0) * rev * (1.0 - rev) * 2.4;   // 刮痕边上的亮边

  var col = mix(paper, foil, covered);

  // 余热：刚刮过的地方发亮，几百毫秒内退掉
  let heat = max(mk.g - 0.06, 0.0);          // 8 位贴图衰减到最后会剩一点零头，减掉
  let hot = mix(mix(u.inkA.rgb, u.inkB.rgb, 0.35), vec3f(1.0), clamp(heat * 1.4, 0.0, 1.0));
  col += hot * heat * heat * 3.0 * coat.r * (1.0 - 0.65 * u.misc.y);

  // 卡边的霓虹描边：刮得越猛越亮，高压卡是流动的彩虹
  let edge = 1.0 - smoothstep(0.0, 2.4, abs(d + 3.5));
  let around = atan2(lp.y - CARD.y * 0.5, lp.x - CARD.x * 0.5);
  var edgeC = mix(u.inkA.rgb, u.inkB.rgb, 0.5 + 0.5 * sin(around * 2.0 + t * 1.5));
  edgeC = mix(edgeC, pal(t * 0.6 + around * 0.32), charge);
  col += edgeC * edge * (0.8 + 1.5 * energy + 1.2 * tension + 1.5 * charge + 1.2 * u.anim.z) * (1.0 - u.anim.w * 0.8);

  // 刮片：一圈细线标出范围，按下时中心发亮
  let dp = distance(lp, u.ptr.xy);
  let ring = (1.0 - smoothstep(0.0, 1.5 * unit, abs(dp - u.ptr.z))) * u.ptr.w;
  let tip = exp(-dp * dp / max(u.ptr.z * u.ptr.z * 0.10, 1.0)) * u.ptr.w * u.ptr2.x;
  col = mix(col, vec3f(1.0), ring * 0.55);
  col += mix(u.inkA.rgb, vec3f(1.0), 0.6) * tip * 1.6;

  // 小马达：三条旋转的弧
  let mq = lp - u.motor.xy;
  let rad = length(mq) / max(u.motor.z, 1.0);
  let arms = 0.5 + 0.5 * cos(atan2(mq.y, mq.x + 0.00001) * 3.0 - rad * 8.0 + t * 16.0);
  let swirl = (1.0 - smoothstep(0.15, 1.0, rad)) * smoothstep(0.45, 0.95, arms) * u.motor.w;
  col += mix(u.inkB.rgb, vec3f(1.0), 0.4) * swirl * 1.5;

  return vec4f(col * alpha, alpha);
}
`;

// ---------- 刮痕：往遮罩贴图里叠加（红：刮掉多少；绿：余热） ----------
const STAMP_WGSL = /* wgsl */`
fn sdRound(p: vec2f, b: vec2f, r: f32) -> f32 {
  let q = abs(p) - b + vec2f(r);
  return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0) - r;
}
struct SIn { @location(0) a: vec4f, @location(1) b: vec4f };   // a: x、y、半宽、半高；b: 力度、形状、余热多亮
struct SOut { @builtin(position) pos: vec4f, @location(0) q: vec2f, @location(1) r: vec2f, @location(2) sb: vec3f };

@vertex fn vs(@builtin(vertex_index) i: u32, in: SIn) -> SOut {
  var quad = array<vec2f, 4>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0), vec2f(1.0, 1.0));
  let k = quad[i];
  let ext = in.a.zw * 1.3 + vec2f(2.0);
  let p = in.a.xy + k * ext;
  var o: SOut;
  o.pos = vec4f(p.x / ${config.cardW}.0 * 2.0 - 1.0, 1.0 - p.y / ${config.cardH}.0 * 2.0, 0.0, 1.0);
  o.q = k * ext;
  o.r = in.a.zw;
  o.sb = in.b.xyz;
  return o;
}

@fragment fn fs(in: SOut) -> @location(0) vec4f {
  let rr = length(in.q) / max(in.r.x, 0.001);
  let dot1 = 1.0 - smoothstep(0.55, 1.0, rr);
  let heat1 = (1.0 - smoothstep(0.2, 1.25, rr)) * 0.5;
  let cell = 1.0 - smoothstep(-1.5, 1.5, sdRound(in.q, in.r, 12.0));
  let isCell = step(0.5, in.sb.y);
  let f = mix(dot1, cell, isCell);
  let h = mix(heat1 * in.sb.z, cell * 0.5 * in.sb.x, isCell);
  return vec4f(in.sb.x * f, h, 0.0, 1.0);
}

// 余热衰减：整张遮罩的绿色通道乘一个小于 1 的数（用混合常量实现）
struct ZOut { @builtin(position) pos: vec4f };
@vertex fn vsFull(@builtin(vertex_index) i: u32) -> ZOut {
  var tri = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  var o: ZOut;
  o.pos = vec4f(tri[i], 0.0, 1.0);
  return o;
}
@fragment fn fsZero(in: ZOut) -> @location(0) vec4f {
  return vec4f(0.0);
}
`;

// ---------- 粒子 ----------
const P_STRUCT = /* wgsl */`
struct P {
  pos: vec2f,      // 位置（像素）；飞向计数器的光点存的是出发点
  vel: vec2f,      // 速度
  life: f32,       // 剩余寿命
  span: f32,       // 总寿命
  size: f32,
  kind: f32,       // 0 刮屑，1 电光点，2 火花点，3 飞溅的火星，4 闪片，5 光环
  color: vec4f,
  dest: vec2f,     // 光点飞向的位置
  rot: f32,
  spin: f32,
};
`;

const SIM_WGSL = UNIFORMS + P_STRUCT + /* wgsl */`
@group(1) @binding(0) var<storage, read_write> ps: array<P>;

@compute @workgroup_size(64) fn simulate(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= arrayLength(&ps)) { return; }
  var p = ps[i];
  if (p.life <= 0.0) { return; }
  let dt = u.res.w;
  let g = u.misc.x;
  p.life = p.life - dt;
  if (p.kind < 0.5) {                       // 刮屑：下落、减速、翻转
    p.vel.y = p.vel.y + g * dt;
    p.vel = p.vel * exp(-1.4 * dt);
    p.pos = p.pos + p.vel * dt;
    p.rot = p.rot + p.spin * dt;
  } else if (p.kind > 2.5 && p.kind < 3.5) {   // 火星：飞出去，带一点下坠
    p.vel.y = p.vel.y + g * 0.55 * dt;
    p.vel = p.vel * exp(-2.4 * dt);
    p.pos = p.pos + p.vel * dt;
  } else if (p.kind > 3.5 && p.kind < 4.5) {   // 闪片：慢慢飘落
    p.vel.y = p.vel.y + g * 0.30 * dt;
    p.vel.x = p.vel.x + sin(p.rot * 2.0) * 70.0 * dt;
    p.vel = p.vel * exp(-1.1 * dt);
    p.pos = p.pos + p.vel * dt;
    p.rot = p.rot + p.spin * dt;
  }
  ps[i] = p;
}
`;

const PART_WGSL = UNIFORMS + /* wgsl */`
fn rot2v(p: vec2f, a: f32) -> vec2f {
  let c = cos(a);
  let s = sin(a);
  return vec2f(p.x * c - p.y * s, p.x * s + p.y * c);
}
struct PIn { @location(0) pv: vec4f, @location(1) lm: vec4f, @location(2) color: vec4f, @location(3) dr: vec4f };
struct POut { @builtin(position) pos: vec4f, @location(0) uv: vec2f, @location(1) color: vec4f, @location(2) ka: vec2f };

@vertex fn vs(@builtin(vertex_index) vi: u32, in: PIn) -> POut {
  var quad = array<vec2f, 6>(vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(-1.0, 1.0), vec2f(-1.0, 1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0));
  var o: POut;
  let life = in.lm.x;
  if (life <= 0.0) {
    o.pos = vec4f(2.0, 2.0, 2.0, 1.0);      // 已经消失的粒子挪到画面外
    return o;
  }
  let k = quad[vi];
  let kind = in.lm.w;
  let age = clamp(1.0 - life / max(in.lm.y, 0.0001), 0.0, 1.0);
  var mid = in.pv.xy;
  var size = in.lm.z;
  var fade = 1.0;
  var off = k * size;
  if (kind < 0.5) {                         // 刮屑：细长的金属条，翻转时变窄
    let rot = in.dr.z;
    fade = 1.0 - smoothstep(0.7, 1.0, age);
    var q = k * vec2f(1.0, 0.42);
    q.x = q.x * (0.35 + 0.65 * abs(cos(rot * 1.7 + in.dr.w)));
    off = rot2v(q, rot) * size;
  } else if (kind < 2.5) {                  // 光点：先散开一下，再飞向计数器
    let burst = in.pv.xy + in.pv.zw * (1.0 - exp(-age * 7.0));
    let e = smoothstep(0.20, 1.0, age);
    mid = mix(burst, in.dr.xy, e * e);
    size = size * mix(1.0, 0.55, e);
    fade = smoothstep(0.0, 0.08, age);
    off = k * size;
  } else if (kind < 3.5) {                  // 火星：沿着飞行方向拉长
    let sp = length(in.pv.zw);
    let dir = in.pv.zw / max(sp, 0.001);
    let len = clamp(sp * 0.028, size, size * 10.0);
    fade = 1.0 - age * age;
    off = dir * k.x * len + vec2f(-dir.y, dir.x) * k.y * size * 0.55;
  } else if (kind < 4.5) {                  // 闪片：翻转着闪
    let rot = in.dr.z;
    fade = (1.0 - smoothstep(0.75, 1.0, age)) * (0.55 + 0.45 * sin(rot * 6.0 + in.dr.w));
    var q = k;
    q.x = q.x * (0.25 + 0.75 * abs(cos(rot * 1.3)));
    off = rot2v(q, rot) * size;
  } else {                                  // 光环：越扩越大
    let e = 1.0 - pow(1.0 - age, 3.0);
    fade = 1.0 - age;
    off = k * size * (0.15 + 0.85 * e);
  }
  let px = mid + off;
  o.pos = vec4f(px.x / u.res.x * 2.0 - 1.0, 1.0 - px.y / u.res.y * 2.0, 0.0, 1.0);
  o.uv = k;
  o.color = vec4f(in.color.rgb, in.color.a * fade);
  o.ka = vec2f(kind, age);
  return o;
}

@fragment fn fs(in: POut) -> @location(0) vec4f {
  let kind = in.ka.x;
  var a = in.color.a;
  var col = in.color.rgb;
  var add = 0.0;                            // 1：叠加发光；0：普通遮挡
  if (kind < 0.5) {
    col = col * (0.75 + 0.6 * smoothstep(-0.5, 0.9, in.uv.x + in.uv.y * 0.6));
  } else if (kind < 2.5) {
    let d = length(in.uv);
    let core = 1.0 - smoothstep(0.0, 0.45, d);
    let halo = exp(-d * d * 3.5);
    a = a * clamp(core + halo * 0.7, 0.0, 1.0) * (1.0 - smoothstep(0.85, 1.0, d));
    col = mix(col, vec3f(1.0), core * 0.7) * 2.2;
    add = 1.0;
  } else if (kind < 3.5) {
    let v = abs(in.uv.y);
    let h = 1.0 - smoothstep(0.55, 1.0, abs(in.uv.x));
    a = a * exp(-v * v * 5.0) * h;
    col = mix(col, vec3f(1.0), exp(-v * v * 18.0) * 0.8) * 2.6;
    add = 1.0;
  } else if (kind < 4.5) {
    let d = abs(in.uv.x) + abs(in.uv.y);
    a = a * (1.0 - smoothstep(0.75, 1.0, d));
    col = col * 1.7;
  } else {
    let d = length(in.uv);
    let band = exp(-pow((d - 0.88) / 0.045, 2.0));
    a = a * band;
    col = col * 1.4;
    add = 1.0;
  }
  return vec4f(col * a, a * (1.0 - add));
}
`;

// ---------- 电弧：一段一段的发光线 ----------
const SEG_WGSL = UNIFORMS + /* wgsl */`
struct GIn { @location(0) ab: vec4f, @location(1) wc: vec4f };   // ab: 起点和终点；wc: 线宽、颜色
struct GOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f, @location(1) col: vec3f };

@vertex fn vs(@builtin(vertex_index) i: u32, in: GIn) -> GOut {
  var quad = array<vec2f, 4>(vec2f(0.0, -1.0), vec2f(1.0, -1.0), vec2f(0.0, 1.0), vec2f(1.0, 1.0));
  let k = quad[i];
  let a = in.ab.xy;
  let dir = in.ab.zw - a;
  let len = max(length(dir), 0.001);
  let n = vec2f(-dir.y, dir.x) / len;
  let hw = in.wc.x * 3.0;
  let ext = dir / len * hw * 0.4;
  let p = a - ext + (dir + ext * 2.0) * k.x + n * hw * k.y;
  var o: GOut;
  o.pos = vec4f(p.x / u.res.x * 2.0 - 1.0, 1.0 - p.y / u.res.y * 2.0, 0.0, 1.0);
  o.uv = k;
  o.col = in.wc.yzw;
  return o;
}

@fragment fn fs(in: GOut) -> @location(0) vec4f {
  let v = abs(in.uv.y);
  let core = exp(-v * v * 22.0);
  let halo = exp(-v * v * 3.0) * 0.4;
  return vec4f(mix(in.col, vec3f(1.0), core * 0.75) * (core + halo) * 2.4, 0.0);
}
`;

// ---------- 后期：泛光 + 合成 ----------
const POST_VS = /* wgsl */`
struct VOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VOut {
  var tri = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  var o: VOut;
  o.pos = vec4f(tri[i], 0.0, 1.0);
  o.uv = vec2f(tri[i].x * 0.5 + 0.5, 0.5 - tri[i].y * 0.5);
  return o;
}
`;

const BLOOM_WGSL = POST_VS + /* wgsl */`
@group(0) @binding(0) var samp: sampler;
@group(0) @binding(1) var src: texture_2d<f32>;

fn tap4(uv: vec2f, o: vec2f) -> vec3f {
  return (textureSampleLevel(src, samp, uv + vec2f(-o.x, -o.y), 0.0).rgb
        + textureSampleLevel(src, samp, uv + vec2f(o.x, -o.y), 0.0).rgb
        + textureSampleLevel(src, samp, uv + vec2f(-o.x, o.y), 0.0).rgb
        + textureSampleLevel(src, samp, uv + vec2f(o.x, o.y), 0.0).rgb) * 0.25;
}
// 第一级：只留下够亮的部分
@fragment fn fsFirst(in: VOut) -> @location(0) vec4f {
  let ts = 1.0 / vec2f(textureDimensions(src));
  var c = min(tap4(in.uv, ts), vec3f(6.0));
  let br = max(c.r, max(c.g, c.b));
  c = c * smoothstep(0.9, 1.6, br);
  return vec4f(c, 1.0);
}
@fragment fn fsDown(in: VOut) -> @location(0) vec4f {
  let ts = 1.0 / vec2f(textureDimensions(src));
  return vec4f(tap4(in.uv, ts), 1.0);
}
@fragment fn fsUp(in: VOut) -> @location(0) vec4f {
  let ts = 1.0 / vec2f(textureDimensions(src));
  return vec4f(tap4(in.uv, ts * 0.75) * 0.72, 1.0);
}
`;

const COMP_WGSL = POST_VS + /* wgsl */`
struct Post {
  res: vec4f,     // 画布宽、高，时间，预留
  shake: vec4f,   // 震屏位移 x、y（像素），旋转（弧度），缩放
  fx: vec4f,      // 色差，泛光强度，饱和度，暗角
  flash: vec4f,   // 闪光颜色 rgb，强度
  misc: vec4f,    // 扫描线，颗粒，预留
  waves: array<vec4f, 4>,   // 冲击波：中心 x、y，半径，推开多少像素
};
@group(0) @binding(0) var<uniform> p: Post;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var sceneTex: texture_2d<f32>;
@group(0) @binding(3) var bloomTex: texture_2d<f32>;

fn hash21(q: vec2f) -> f32 {
  var p3 = fract(vec3f(q.x, q.y, q.x) * 0.1031);
  p3 = p3 + vec3f(dot(p3, p3.yzx + vec3f(33.33)));
  return fract((p3.x + p3.y) * p3.z);
}

@fragment fn fs(in: VOut) -> @location(0) vec4f {
  let res = p.res.xy;
  let c0 = res * 0.5;
  var d = in.pos.xy - c0;
  let cs = cos(p.shake.z);
  let sn = sin(p.shake.z);
  d = vec2f(d.x * cs - d.y * sn, d.x * sn + d.y * cs) / max(p.shake.w, 0.5);
  var px = c0 + d + p.shake.xy;
  var ab = p.fx.x;
  for (var i = 0; i < 4; i++) {             // 冲击波：一圈把画面往外推的环
    let w = p.waves[i];
    let v = px - w.xy;
    let dist = length(v);
    let width = 36.0 + w.z * 0.10;
    let band = exp(-pow((dist - w.z) / width, 2.0));
    px -= v / max(dist, 0.001) * band * w.w;
    ab += band * abs(w.w) * 0.03;
  }
  let uv = px / res;
  let dir = (uv - vec2f(0.5)) * ab * 0.012;  // 色差：红蓝两个通道往两边错开
  let r = textureSampleLevel(sceneTex, samp, uv + dir, 0.0).r;
  let g = textureSampleLevel(sceneTex, samp, uv, 0.0).g;
  let b = textureSampleLevel(sceneTex, samp, uv - dir, 0.0).b;
  var col = min(vec3f(r, g, b), vec3f(1.0));
  let bl = textureSampleLevel(bloomTex, samp, uv, 0.0).rgb * p.fx.y;
  col = vec3f(1.0) - (vec3f(1.0) - col) * exp(-bl);          // 泛光用滤色叠上去，不会一下爆白
  let lum = dot(col, vec3f(0.299, 0.587, 0.114));
  col = mix(vec3f(lum), col, p.fx.z);
  let v2 = in.uv - vec2f(0.5);
  col *= 1.0 - p.fx.w * dot(v2, v2);
  col *= 1.0 - p.misc.x * (0.5 + 0.5 * sin(in.pos.y * 3.14159));
  col += vec3f((hash21(in.pos.xy + vec2f(p.res.z * 61.0, 0.0)) - 0.5) * p.misc.y);
  col += p.flash.rgb * p.flash.a;
  return vec4f(clamp(col, vec3f(0.0), vec3f(1.0)), 1.0);
}
`;

async function compile(device, label, code) {
  const module = device.createShaderModule({ label, code });
  const info = await module.getCompilationInfo();
  const errors = info.messages.filter(m => m.type === 'error');
  if (errors.length) {
    const first = errors[0];
    throw new Error(`着色器 ${label} 编译失败：${first.message}（第 ${first.lineNum} 行）`);
  }
  return module;
}

// 浏览器不支持 WebGPU 时返回 null（画布还没被占用，可以改用 Canvas 2D）。
// 拿到设备之后再出错会抛异常，这时画布已经被 WebGPU 占用，调用方要换一块画布。
export async function createGpuRenderer(canvas, { onLost } = {}) {
  if (!navigator.gpu) return null;
  let adapter = null;
  try { adapter = await navigator.gpu.requestAdapter(); } catch { adapter = null; }
  if (!adapter) return null;
  let device = null;
  try { device = await adapter.requestDevice(); } catch { device = null; }
  if (!device) return null;

  const ctx = canvas.getContext('webgpu');
  if (!ctx) { device.destroy(); return null; }
  const format = navigator.gpu.getPreferredCanvasFormat();
  ctx.configure({ device, format, alphaMode: 'opaque' });

  let dead = false;
  let errorCount = 0;
  const fail = message => {
    if (dead) return;
    dead = true;
    onLost?.(message);
  };
  device.lost.then(info => { if (info.reason !== 'destroyed') fail('显卡设备丢失：' + info.message); });
  device.addEventListener('uncapturederror', e => { errorCount++; fail('WebGPU 报错：' + e.error.message); });

  device.pushErrorScope('validation');

  const [bgMod, cardMod, stampMod, simMod, partMod, segMod, bloomMod, compMod] = await Promise.all([
    compile(device, 'background', BG_WGSL), compile(device, 'card', CARD_WGSL), compile(device, 'stamp', STAMP_WGSL),
    compile(device, 'sim', SIM_WGSL), compile(device, 'particles', PART_WGSL), compile(device, 'arcs', SEG_WGSL),
    compile(device, 'bloom', BLOOM_WGSL), compile(device, 'composite', COMP_WGSL),
  ]);

  const uniLayout = device.createBindGroupLayout({
    entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT | GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } }],
  });
  const cardLayout = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
    ],
  });
  const simLayout = device.createBindGroupLayout({
    entries: [{ binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } }],
  });
  const bloomLayout = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
    ],
  });
  const compLayout = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
    ],
  });

  const premul = { color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' } };
  const additive = { color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' }, alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' } };
  const decay = { color: { srcFactor: 'zero', dstFactor: 'constant', operation: 'add' }, alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' } };
  const sceneLayout = device.createPipelineLayout({ bindGroupLayouts: [uniLayout] });
  const inst = (stride, n) => [{ arrayStride: stride, stepMode: 'instance', attributes: Array.from({ length: n }, (_, i) => ({ shaderLocation: i, offset: i * 16, format: 'float32x4' })) }];

  const bgPipe = device.createRenderPipeline({
    label: 'background', layout: sceneLayout,
    vertex: { module: bgMod, entryPoint: 'vs' },
    fragment: { module: bgMod, entryPoint: 'fs', targets: [{ format: HDR }] },
    primitive: { topology: 'triangle-list' },
  });
  const cardPipe = device.createRenderPipeline({
    label: 'card', layout: device.createPipelineLayout({ bindGroupLayouts: [uniLayout, cardLayout] }),
    vertex: { module: cardMod, entryPoint: 'vs' },
    fragment: { module: cardMod, entryPoint: 'fs', targets: [{ format: HDR, blend: premul }] },
    primitive: { topology: 'triangle-strip' },
  });
  const stampPipe = device.createRenderPipeline({
    label: 'stamp', layout: device.createPipelineLayout({ bindGroupLayouts: [] }),
    vertex: { module: stampMod, entryPoint: 'vs', buffers: inst(32, 2) },
    fragment: { module: stampMod, entryPoint: 'fs', targets: [{ format: 'rg8unorm', blend: additive }] },
    primitive: { topology: 'triangle-strip' },
  });
  const decayPipe = device.createRenderPipeline({
    label: 'heat-decay', layout: device.createPipelineLayout({ bindGroupLayouts: [] }),
    vertex: { module: stampMod, entryPoint: 'vsFull' },
    fragment: { module: stampMod, entryPoint: 'fsZero', targets: [{ format: 'rg8unorm', blend: decay, writeMask: GPUColorWrite.GREEN }] },
    primitive: { topology: 'triangle-list' },
  });
  const simPipe = device.createComputePipeline({
    label: 'sim', layout: device.createPipelineLayout({ bindGroupLayouts: [uniLayout, simLayout] }),
    compute: { module: simMod, entryPoint: 'simulate' },
  });
  const partPipe = device.createRenderPipeline({
    label: 'particles', layout: sceneLayout,
    vertex: { module: partMod, entryPoint: 'vs', buffers: inst(P_FLOATS * 4, 4) },
    fragment: { module: partMod, entryPoint: 'fs', targets: [{ format: HDR, blend: premul }] },
    primitive: { topology: 'triangle-list' },
  });
  const segPipe = device.createRenderPipeline({
    label: 'arcs', layout: sceneLayout,
    vertex: { module: segMod, entryPoint: 'vs', buffers: inst(32, 2) },
    fragment: { module: segMod, entryPoint: 'fs', targets: [{ format: HDR, blend: premul }] },
    primitive: { topology: 'triangle-strip' },
  });
  const bloomPipeLayout = device.createPipelineLayout({ bindGroupLayouts: [bloomLayout] });
  const bloomPipe = (entry, blend) => device.createRenderPipeline({
    label: 'bloom-' + entry, layout: bloomPipeLayout,
    vertex: { module: bloomMod, entryPoint: 'vs' },
    fragment: { module: bloomMod, entryPoint: entry, targets: [blend ? { format: HDR, blend } : { format: HDR }] },
    primitive: { topology: 'triangle-list' },
  });
  const firstPipe = bloomPipe('fsFirst'), downPipe = bloomPipe('fsDown'), upPipe = bloomPipe('fsUp', additive);
  const compPipe = device.createRenderPipeline({
    label: 'composite', layout: device.createPipelineLayout({ bindGroupLayouts: [compLayout] }),
    vertex: { module: compMod, entryPoint: 'vs' },
    fragment: { module: compMod, entryPoint: 'fs', targets: [{ format }] },
    primitive: { topology: 'triangle-list' },
  });

  // 缓冲区和贴图
  const uni = new Float32Array(U_FLOATS);
  const uniBuf = device.createBuffer({ size: uni.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const post = new Float32Array(36);
  const postBuf = device.createBuffer({ size: post.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const stampData = new Float32Array(MAX_STAMPS * 8);
  const stampBuf = device.createBuffer({ size: stampData.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
  const segData = new Float32Array(MAX_SEGS * 8);
  const segBuf = device.createBuffer({ size: segData.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
  const partData = new Float32Array(MAX_P * P_FLOATS);
  const partBuf = device.createBuffer({ size: partData.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const texUsage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT;
  const faceTex = device.createTexture({ size: [config.cardW * 2, config.cardH * 2], format: 'rgba8unorm', usage: texUsage });
  const coatCanvas = document.createElement('canvas');
  coatCanvas.width = Math.round(config.cardW * 1.6);
  coatCanvas.height = Math.round(config.cardH * 1.6);
  const coatTex = device.createTexture({ size: [coatCanvas.width, coatCanvas.height], format: 'rgba8unorm', usage: texUsage });
  const maskTex = device.createTexture({ size: [MASK_W, MASK_H], format: 'rg8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT });
  const maskView = maskTex.createView();
  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });

  const uniGroup = device.createBindGroup({ layout: uniLayout, entries: [{ binding: 0, resource: { buffer: uniBuf } }] });
  const cardGroup = device.createBindGroup({
    layout: cardLayout,
    entries: [
      { binding: 0, resource: sampler },
      { binding: 1, resource: faceTex.createView() },
      { binding: 2, resource: coatTex.createView() },
      { binding: 3, resource: maskView },
    ],
  });
  const simGroup = device.createBindGroup({ layout: simLayout, entries: [{ binding: 0, resource: { buffer: partBuf } }] });
  for (let k = 0; k < 7; k++) uni.set([...RING_HUES[k], 1], 64 + k * 4);

  // 跟画布一样大的 HDR 场景贴图，和一串逐级减半的泛光贴图；画布大小变了就重建
  let W = Math.max(1, canvas.width), H = Math.max(1, canvas.height);
  let targets = null;
  function buildTargets() {
    if (targets) { targets.scene.destroy(); for (const t of targets.bloom) t.destroy(); }
    const usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT;
    const scene = device.createTexture({ size: [W, H], format: HDR, usage });
    const bloom = [];
    let w = W, h = H;
    for (let i = 0; i < BLOOM_LEVELS; i++) {
      w = Math.max(1, w >> 1); h = Math.max(1, h >> 1);
      bloom.push(device.createTexture({ size: [w, h], format: HDR, usage }));
    }
    const sceneView = scene.createView(), bloomViews = bloom.map(t => t.createView());
    const srcGroup = view => device.createBindGroup({ layout: bloomLayout, entries: [{ binding: 0, resource: sampler }, { binding: 1, resource: view }] });
    targets = {
      w: W, h: H, scene, bloom, sceneView, bloomViews,
      fromScene: srcGroup(sceneView),
      fromBloom: bloomViews.map(srcGroup),
      comp: device.createBindGroup({
        layout: compLayout,
        entries: [{ binding: 0, resource: { buffer: postBuf } }, { binding: 1, resource: sampler }, { binding: 2, resource: sceneView }, { binding: 3, resource: bloomViews[0] }],
      }),
    };
  }
  buildTargets();

  const setupError = await device.popErrorScope();
  if (setupError) throw new Error('WebGPU 初始化失败：' + setupError.message);

  // 运行时状态
  let hasCard = false;
  let maskClear = true;
  let foil = foils[0];
  let inkA = [1, 1, 1], inkB = [1, 1, 1];
  let pending = [];           // 还没画进遮罩的刮痕
  let ramps = [];             // 正在化开的整格
  let cursor = 0;             // 粒子环形缓冲的写入位置
  let dirtyFrom = -1, dirtyCount = 0;
  const until = new Float64Array(MAX_P);   // 每个粒子大约活到什么时候（只用来统计数量）
  let clock = 0;
  let frames = 0;
  let lastDraws = 0, lastTris = 0;

  function resize(w, h) {
    W = Math.max(1, Math.round(w));
    H = Math.max(1, Math.round(h));
    if (canvas.width !== W) canvas.width = W;
    if (canvas.height !== H) canvas.height = H;
  }

  function upload(texture, source) {
    device.queue.copyExternalImageToTexture({ source }, { texture }, [source.width, source.height]);
  }

  // 换一张新卡：上传卡面和涂层，清空遮罩。
  function setCard({ face, card, tier }) {
    upload(faceTex, face);
    drawCoat(card, tier, coatCanvas);
    upload(coatTex, coatCanvas);
    foil = foils[tier.foil] || foils[0];
    inkA = hexRgb(tier.inkA);
    inkB = hexRgb(tier.inkB);
    pending = [];
    ramps = [];
    maskClear = true;
    hasCard = true;
  }

  function updateFace(face) { upload(faceTex, face); }
  function clearCard() { hasCard = false; pending = []; ramps = []; }

  // 刮痕列表（卡面逻辑坐标）。形状 1 是整格揭开，分几帧化开。
  function stamp(list) {
    for (const s of list) {
      if (s.shape === 1) ramps.push({ x: s.x, y: s.y, rx: s.rx, ry: s.ry, acc: 0 });
      else pending.push(s);
    }
  }

  // 放一个粒子。位置和速度的单位是画布像素。
  function spawn(kind, x, y, vx, vy, life, size, color, destX = 0, destY = 0, rot = 0, spin = 0) {
    const i = cursor;
    cursor = (cursor + 1) % MAX_P;
    const o = i * P_FLOATS;
    partData[o] = x; partData[o + 1] = y; partData[o + 2] = vx; partData[o + 3] = vy;
    partData[o + 4] = life; partData[o + 5] = life; partData[o + 6] = size; partData[o + 7] = kind;
    partData[o + 8] = color[0]; partData[o + 9] = color[1]; partData[o + 10] = color[2]; partData[o + 11] = color[3];
    partData[o + 12] = destX; partData[o + 13] = destY; partData[o + 14] = rot; partData[o + 15] = spin;
    until[i] = clock + life;
    if (dirtyCount === 0) dirtyFrom = i;
    dirtyCount = Math.min(MAX_P, dirtyCount + 1);
  }

  function flushSpawns() {
    if (!dirtyCount) return;
    if (dirtyCount >= MAX_P) {
      device.queue.writeBuffer(partBuf, 0, partData);
    } else {
      const first = Math.min(dirtyCount, MAX_P - dirtyFrom);
      device.queue.writeBuffer(partBuf, dirtyFrom * P_FLOATS * 4, partData, dirtyFrom * P_FLOATS, first * P_FLOATS);
      if (dirtyCount > first) device.queue.writeBuffer(partBuf, 0, partData, 0, (dirtyCount - first) * P_FLOATS);
    }
    dirtyCount = 0;
  }

  function frame(st) {
    if (dead) return;
    if (!targets || targets.w !== W || targets.h !== H) buildTargets();
    clock = st.time;
    const c = st.card, s = st.stage, f = st.post;
    uni.set([
      W, H, st.time % 4096, st.dt,
      st.rest.cx, st.rest.cy, st.rest.hw, st.rest.hh,
      c.cx, c.cy, c.hw, c.hh,
      c.rot, hasCard ? c.alpha : 0, c.flash, c.dim,
      c.tiltX, c.tiltY, c.charge, c.tension,
      st.ptr.x, st.ptr.y, st.ptr.r, st.ptr.show ? 1 : 0,
      st.ptr.down ? 1 : 0, s.energy, 0, 0,
      st.motor.x, st.motor.y, st.motor.r, st.motor.show ? 1 : 0,
      foil.a[0], foil.a[1], foil.a[2], foil.irid,
      foil.b[0], foil.b[1], foil.b[2], foil.gloss,
      inkA[0], inkA[1], inkA[2], hasCard ? 1 : 0,
      inkB[0], inkB[1], inkB[2], 0,
      s.glow, s.combo, s.overload, s.won,
      st.gravity, st.calm ? 1 : 0, s.parX, s.parY,
    ]);
    for (let k = 0; k < 7; k++) uni[56 + k] = s.lit[k];
    device.queue.writeBuffer(uniBuf, 0, uni);

    post.set([
      W, H, st.time % 4096, 0,
      f.shakeX, f.shakeY, f.rot, f.zoom,
      f.aberr, f.bloom, f.saturation, f.vignette,
      f.flash[0], f.flash[1], f.flash[2], f.flash[3],
      f.scanline, f.grain, 0, 0,
    ]);
    for (let i = 0; i < 4; i++) {
      const w = f.waves[i];
      post.set(w ? [w.x, w.y, w.r, w.push] : [0, 0, -9999, 0], 20 + i * 4);
    }
    device.queue.writeBuffer(postBuf, 0, post);
    flushSpawns();

    // 这一帧要画进遮罩的刮痕
    let n = 0;
    const put = (x, y, rx, ry, k, shape, heat = 1) => {
      const o = n * 8;
      stampData[o] = x; stampData[o + 1] = y; stampData[o + 2] = rx; stampData[o + 3] = ry;
      stampData[o + 4] = k; stampData[o + 5] = shape; stampData[o + 6] = heat; stampData[o + 7] = 0;
      n++;
    };
    if (ramps.length) {
      const add = Math.min(1, st.dt / RAMP_TIME);
      if (add > 0) for (const r of ramps) { put(r.x, r.y, r.rx, r.ry, add, 1); r.acc += add; }
      ramps = ramps.filter(r => r.acc < 1.1);
    }
    const take = Math.min(pending.length, MAX_STAMPS - n);
    for (let i = 0; i < take; i++) { const p = pending[i]; put(p.x, p.y, p.rx, p.ry, p.s, 0, p.heat ?? 1); }
    if (take) pending = pending.slice(take);

    // 电弧线段
    let segs = 0;
    for (const arc of st.arcs) {
      const pts = arc.pts, col = arc.col, a = arc.a;
      for (let i = 0; i + 3 < pts.length && segs < MAX_SEGS; i += 2) {
        const o = segs * 8;
        segData[o] = pts[i]; segData[o + 1] = pts[i + 1]; segData[o + 2] = pts[i + 2]; segData[o + 3] = pts[i + 3];
        segData[o + 4] = arc.w; segData[o + 5] = col[0] * a; segData[o + 6] = col[1] * a; segData[o + 7] = col[2] * a;
        segs++;
      }
    }
    if (segs) device.queue.writeBuffer(segBuf, 0, segData, 0, segs * 8);

    const enc = device.createCommandEncoder();
    let draws = 0, tris = 0;
    if (maskClear || hasCard) {
      if (n) device.queue.writeBuffer(stampBuf, 0, stampData, 0, n * 8);
      const pass = enc.beginRenderPass({ colorAttachments: [{ view: maskView, loadOp: maskClear ? 'clear' : 'load', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }] });
      if (!maskClear && st.dt > 0) {
        const keep = Math.exp(-st.dt * HEAT_FADE);
        pass.setPipeline(decayPipe);
        pass.setBlendConstant({ r: keep, g: keep, b: keep, a: keep });
        pass.draw(3);
        draws++; tris++;
      }
      if (n) { pass.setPipeline(stampPipe); pass.setVertexBuffer(0, stampBuf); pass.draw(4, n); draws++; tris += n * 2; }
      pass.end();
      maskClear = false;
    }

    const cp = enc.beginComputePass();
    cp.setPipeline(simPipe);
    cp.setBindGroup(0, uniGroup);
    cp.setBindGroup(1, simGroup);
    cp.dispatchWorkgroups(Math.ceil(MAX_P / 64));
    cp.end();

    // 场景 → HDR 贴图
    const scene = enc.beginRenderPass({ colorAttachments: [{ view: targets.sceneView, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }] });
    scene.setBindGroup(0, uniGroup);
    scene.setPipeline(bgPipe);
    scene.draw(3);
    draws++; tris++;
    if (hasCard && c.alpha > 0.001) {
      scene.setPipeline(cardPipe);
      scene.setBindGroup(1, cardGroup);
      scene.draw(4);
      draws++; tris += 2;
    }
    if (segs) {
      scene.setPipeline(segPipe);
      scene.setVertexBuffer(0, segBuf);
      scene.draw(4, segs);
      draws++; tris += segs * 2;
    }
    scene.setPipeline(partPipe);
    scene.setVertexBuffer(0, partBuf);
    scene.draw(6, MAX_P);
    draws++;
    scene.end();

    // 泛光：逐级缩小，再逐级放大叠回去
    const blit = (view, pipe, group, load) => {
      const p = enc.beginRenderPass({ colorAttachments: [{ view, loadOp: load ? 'load' : 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }] });
      p.setPipeline(pipe);
      p.setBindGroup(0, group);
      p.draw(3);
      p.end();
      draws++; tris++;
    };
    blit(targets.bloomViews[0], firstPipe, targets.fromScene, false);
    for (let i = 1; i < BLOOM_LEVELS; i++) blit(targets.bloomViews[i], downPipe, targets.fromBloom[i - 1], false);
    for (let i = BLOOM_LEVELS - 2; i >= 0; i--) blit(targets.bloomViews[i], upPipe, targets.fromBloom[i + 1], true);

    // 合成到画布
    const out = enc.beginRenderPass({ colorAttachments: [{ view: ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 } }] });
    out.setPipeline(compPipe);
    out.setBindGroup(0, targets.comp);
    out.draw(3);
    out.end();
    draws++; tris++;

    device.queue.submit([enc.finish()]);
    frames++;
    lastDraws = draws;
    lastTris = tris;
  }

  function stats() {
    let alive = 0;
    for (let i = 0; i < MAX_P; i++) if (until[i] > clock) alive++;
    return { drawCalls: lastDraws, triangles: lastTris + alive * 2, particles: alive, frames, errors: errorCount };
  }

  function destroy() {
    dead = true;
    try { device.destroy(); } catch { /* 已经销毁 */ }
  }

  const info = adapter.info || {};
  return {
    kind: 'webgpu',
    label: 'WebGPU',
    detail: [info.vendor, info.architecture].filter(Boolean).join(' · '),
    resize, setCard, updateFace, clearCard, stamp, spawn, frame, stats, destroy,
  };
}
