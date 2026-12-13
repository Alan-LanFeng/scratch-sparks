// 刮出火花 · 主程序：把游戏核心、渲染、声音和界面接在一起。
// 打击感（震屏、顿帧、闪光、冲击波、电弧、飞字、火花）也都在这个文件里，强度在 config.js 的 juice。
// 桌上的东西（发卡机、回炉口、放电线圈、电鳗缸）是 DOM 元素，摆位在 layout()，抓卡甩卡在「指针」那一段。
// 剧情的三样（寻呼机、霓虹街、电鳗缸）在「剧情和小组件」那一段，文字在 story.js。
// 数值在 config.js，规则在 rules.js / game.js，画面在 gpu.js（WebGPU）和 fallback.js（Canvas 2D）。
import { config, juice, tiers, goal, upgrades, edgeNames, foils, unlocks } from './config.js';
import { people, beats, sides, street as STREET, news as NEWS, streetDark, vanLines } from './story.js';
import { createGame } from './game.js';
import { fmt, winChance, upgradeCost, scratchRadius, scratchStrength, comboMult, LINES } from './rules.js';
import { drawFace, iconDataUrl, BADGE } from './faces.js';
import { createGpuRenderer } from './gpu.js';
import { createCanvasRenderer } from './fallback.js';
import { createAudio } from './audio.js';
import { runLogicTests, saveIsFinite } from './selftest.js';

const SAVE_KEY = 'sparkscratch.save.v2';
const PHASES = ['loading', 'ready', 'playing', 'win'];
const CUR = { power: '电', spark: '火花' };
const RAILS_W = 236 + 256 + 24;      // 两边的栏加上间隔一共占多宽（和 style.css 里 #app 的三列一致）
const DOCK_SPACE = 46;      // 卡片下方留给一行提示的高度
const $ = id => document.getElementById(id);
const getSdk = () => window.OpenDesignGameSDK;
const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
const rand = (a, b) => a + Math.random() * (b - a);
const pick = arr => arr[Math.floor(Math.random() * arr.length)];
const newSeed = () => ((Date.now() & 0x7fffffff) ^ Math.floor(Math.random() * 0x7fffffff)) >>> 0;
const hexRgb = hex => { const n = parseInt(hex.slice(1), 16); return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]; };
const ACID = [0.914, 1, 0.227], CYAN = [0.18, 0.9, 1], PINK = [1, 0.247, 0.643], WHITE = [1, 1, 1];
const UN = Object.fromEntries(unlocks.map(u => [u.id, u]));
const BEAT = Object.assign(Object.create(null), Object.fromEntries([...beats, ...sides].map(b => [b.id, b])));
const TIP_COL = { 新功能: '#e9ff3a', 新玩法: '#ff3fa4', 新升级: '#2ee6ff', 新卡: '#e9ff3a', 新目标: '#ffffff', 小建议: '#b9a8ff' };
const NARROW = window.matchMedia('(max-width: 900px), (max-height: 520px)');
const BUBBLE = window.matchMedia('(max-width: 900px) and (min-height: 521px)');      // 竖着拿的窄屏：寻呼机的消息在顶栏下面弹气泡（和样式表一致）      // 和样式表里手机那一段的条件一样：卡架和升级收在下面两个按钮里
const CAN_HOVER = window.matchMedia?.('(hover: hover)').matches ?? true;
const RAINBOW = [PINK, [1, 0.88, 0.29], [0.72, 1, 0.24], CYAN, [0.61, 0.48, 1]];

let canvas = $('game');
const appEl = $('app');
let renderer = null;
let game = createGame({ seed: newSeed() });
const audio = createAudio();

let booted = false, hydrated = false, hostPaused = false, firstFrameSent = false;
let view = { w: 1, h: 1, dpr: 1 };
let rest = { cx: 0, cy: 0, hw: config.cardW / 2, hh: config.cardH / 2 };                    // 卡片停稳时的位置（CSS 像素）
let pose = { cx: 0, cy: 0, hw: config.cardW / 2, hh: config.cardH / 2, rot: 0, alpha: 0 };  // 卡片这一帧的位置
const tilt = { x: 0, y: 0, vx: 0, vy: 0 };      // 卡片的倾斜（每 CSS 像素远近变化多少），带一点弹性
const ptr = { x: config.cardW / 2, y: config.cardH / 2, sx: 0, sy: 0, inside: false, down: false, id: -1, type: 'mouse' };
const par = { x: 0, y: 0 };                     // 背景跟着鼠标的视差
// 画面状态：卡片闪光、变暗、通电进度、通关、连击、过载、刮的劲头、听牌、高压卡
const fx = { flash: 0, dim: 0, dimTo: 0, glow: 0, won: 0, combo: 0, over: 0, energy: 0, scratch: 0, tension: 0, tensionTo: 0, charge: 0 };
// 打击感：震动、顿帧剩余时间、全屏闪光、色差、镜头一推、冲击波、电弧
const jz = { trauma: 0, stop: 0, flash: 0, flashCol: WHITE, aberr: 0, zoom: 0, waves: [], arcs: [] };
const lit = new Float32Array(7), flick = new Float32Array(7);   // 背景七圈霓虹的亮度，和刚点亮时还要闪多久
const shown = { power: config.startPower, spark: 0 };
let inFlight = { power: 0, spark: 0 };          // 光点还在路上的数量，到了再加到显示的数字上
const dest = { power: [0, 0], spark: [0, 0] };
let clock = 0, visTime = 0, realTime = 0, fps = 60, lastNow = 0, landAt = -9;
let faceCanvas = null;
let timers = [];
let cardFx = null;                              // 桌上这张卡已经放过哪些特效（成对、连线、对决的局）
let popRoll = null;                             // 结算数字正在往上滚
let lastScratch = { x: config.cardW / 2, y: config.cardH / 2 };
let goalSeen = false, fallbackNoted = false;
// 逐步解锁：等这张卡刮完再摆出来的新东西；排队的提示卡和正在显示的那一张；挂着「新」字的东西（键 → 还挂几秒）
let pending = [];
const tipQ = [];
let tip = null;
const fresh = new Map();
let wasOpen = { rack: false, shop: false };
let sparkBudget = 4, lastSparkPulse = 0;
let toastTimer = 0, saveTimer = 0;
let renderWhy = '';
// 桌上的东西。desk：它们摆在哪儿（CSS 像素，圆心）；grab：手里抓着的卡；drag：卡被拖离原位多少；toss：甩出去的那一下
const dealerEl = $('dealer'), binEl = $('bin'), coilEl = $('coil'), eelEl = $('eel'), pagerEl = $('pager'), streetEl = $('street');
const desk = { mode: 'row', ds: 60, dealer: { x: 0, y: 0 }, bin: { x: 0, y: 0, r: 30 }, coil: { x: 0, y: 0 }, eel: { x: 0, y: 0 } };
const drag = { x: 0, y: 0, rot: 0, lift: 0 };
let grab = null, toss = null, tossFx = null, coilNudged = false;

// ---------- 小工具 ----------
function setText(el, str) { if (el._t !== str) { el._t = str; el.textContent = str; } }
function setClass(el, name, on) { const k = '_c_' + name; if (el[k] !== on) { el[k] = on; el.classList.toggle(name, on); } }
function setHidden(el, on) { if (el.hidden !== on) el.hidden = on; }
function replay(el, name) { el.classList.remove(name); void el.offsetWidth; el.classList.add(name); }
function span(cls, text) { const s = document.createElement('span'); s.className = cls; s.textContent = text; return s; }
function after(sec, fn) { timers.push({ at: clock + sec, fn }); }
function runTimers() {
  if (!timers.length) return;
  const due = timers.filter(t => t.at <= clock);
  if (!due.length) return;
  timers = timers.filter(t => t.at > clock);
  for (const t of due) t.fn();
}
function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}
function setStatus(msg) { setText($('status'), msg); }
function sdkCall(fn) { try { fn(getSdk()); } catch { /* 宿主没有这个接口 */ } }
const isCalm = () => reduced || game.state.save.calm;               // 「减弱闪光和震动」
const fxScale = () => (isCalm() ? juice.calmScale : 1);
const amount = n => Math.max(1, Math.round(n * (isCalm() ? 0.4 : 1)));
const cardK = () => rest.hw * 2 / config.cardW;                      // 卡面逻辑像素合多少 CSS 像素
const grain = () => view.dpr * Math.min(1.2, Math.max(0.55, cardK()));   // 粒子大小跟着卡片大小走（手机上卡小，粒子也小）
function applyCalm() { document.body.classList.toggle('calm', isCalm()); }

// 卡面逻辑坐标 → 屏幕（CSS 像素），带上这一帧的位置和倾斜
function toCss(lx, ly) {
  const k = pose.hw * 2 / config.cardW;
  const x = (lx - config.cardW / 2) * k, y = (ly - config.cardH / 2) * k;
  const w = 1 + x * tilt.x + y * tilt.y;
  return [pose.cx + x / w, pose.cy + y / w];
}
const toPx = (lx, ly) => { const p = toCss(lx, ly); return [p[0] * view.dpr, p[1] * view.dpr]; };
// 屏幕 → 卡面逻辑坐标（倾斜的逆变换）
function toLogical(clientX, clientY) {
  const sx = clientX - pose.cx, sy = clientY - pose.cy;
  const w = 1 / Math.max(0.5, 1 - (sx * tilt.x + sy * tilt.y));
  const k = config.cardW / (pose.hw * 2);
  return { x: sx * w * k + config.cardW / 2, y: sy * w * k + config.cardH / 2 };
}

// ---------- 打击感的几样基本动作 ----------
function addTrauma(x) { jz.trauma = Math.min(1, jz.trauma + x * fxScale()); }
function flashScreen(a, col = WHITE) { const v = a * fxScale(); if (v > jz.flash) { jz.flash = v; jz.flashCol = col; } }
function hitStop(sec) { if (!isCalm() && sec > jz.stop) jz.stop = sec; }
function punch(aberr, zoom) { jz.aberr = Math.max(jz.aberr, aberr * fxScale()); jz.zoom = Math.max(jz.zoom, zoom * fxScale()); }
// 冲击波：从 (x, y)（CSS 像素）往外扩的一圈，经过的地方画面被推开
function shockwave(x, y, power = 1) {
  if (jz.waves.length >= 4) jz.waves.shift();
  jz.waves.push({ x, y, r: 0, push: 24 * power * fxScale(), max: Math.hypot(view.w, view.h) * 0.8 });
}
// 电弧：两点之间一道抖动的折线，每隔几十毫秒重新抖一次
function addArc(ax, ay, bx, by, col, { w = 2.2, life = 0.34, jag = 0.14 } = {}) {
  if (jz.arcs.length >= 28) jz.arcs.shift();
  jz.arcs.push({ ax, ay, bx, by, col, w, life, span: life, jag, pts: [], next: 0 });
}
function buildArc(a) {
  const d = view.dpr, dx = a.bx - a.ax, dy = a.by - a.ay, len = Math.hypot(dx, dy) || 1;
  const n = Math.max(4, Math.min(20, Math.round(len / 28))), nx = -dy / len, ny = dx / len, pts = new Array((n + 1) * 2);
  for (let i = 0; i <= n; i++) {
    const t = i / n, off = i === 0 || i === n ? 0 : rand(-1, 1) * a.jag * len * (0.35 + 0.65 * Math.sin(Math.PI * t)) * 0.5;
    pts[i * 2] = (a.ax + dx * t + nx * off) * d;
    pts[i * 2 + 1] = (a.ay + dy * t + ny * off) * d;
  }
  a.pts = pts;
}
// 沿着卡片的边跳几道电弧
function edgeArcs(n, col = CYAN) {
  const at = (side, t) => (side === 0 ? [pose.cx - pose.hw + t * pose.hw * 2, pose.cy - pose.hh] : side === 1 ? [pose.cx + pose.hw, pose.cy - pose.hh + t * pose.hh * 2]
    : side === 2 ? [pose.cx + pose.hw - t * pose.hw * 2, pose.cy + pose.hh] : [pose.cx - pose.hw, pose.cy + pose.hh - t * pose.hh * 2]);
  for (let i = 0; i < n; i++) {
    const side = Math.floor(rand(0, 4)), t0 = rand(0, 0.6), a = at(side, t0), b = at(side, Math.min(1, t0 + rand(0.2, 0.4)));
    addArc(a[0], a[1], b[0], b[1], col, { w: 2, life: rand(0.18, 0.4), jag: 0.3 });
  }
}
// 从外面的霓虹圈四角打到卡片四角
function cornerArcs(col) {
  const m = rest.hh * 0.42;
  for (const [ux, uy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    addArc(rest.cx + ux * (rest.hw + m), rest.cy + uy * (rest.hh + m), pose.cx + ux * pose.hw * 0.96, pose.cy + uy * pose.hh * 0.94, col, { w: 2.6, life: 0.45, jag: 0.34 });
  }
}
// 中间的大字：b2 带劲，b3 爆表，bc 高压卡，bo 过载
function banner(str, cls, y = rest.cy) {
  const el = $('banner');
  el.textContent = str;
  el.className = cls;
  el.style.left = rest.cx + 'px';
  el.style.top = y + 'px';
  void el.offsetWidth;
  el.classList.add('show');
}
// 飘起来的小字（CSS 像素坐标）
function floatText(str, x, y, cls = '') {
  const box = $('floats');
  while (box.childElementCount >= 26) box.firstElementChild.remove();
  const el = document.createElement('span');
  el.className = 'float ' + cls;
  el.textContent = str;
  el.style.left = x.toFixed(1) + 'px';
  el.style.top = y.toFixed(1) + 'px';
  el.style.setProperty('--r', rand(-9, 9).toFixed(1) + 'deg');
  el.addEventListener('animationend', () => el.remove(), { once: true });
  box.append(el);
}
const floatAt = (rect, str, cls) => { const p = toCss(rect.x + rect.w / 2, rect.y + rect.h / 2); floatText(str, p[0], p[1], cls); };
function showPop(value, size) {
  const el = $('pop');
  el.className = 's' + size;
  popRoll = size >= 2 && !isCalm() ? { to: value, t: 0, dur: size === 3 ? 0.55 : 0.35 } : null;   // 大一点的奖，数字滚上去
  el._t = null;
  el.textContent = '+' + fmt(popRoll ? 0 : value);
  void el.offsetWidth;
  el.classList.add('show');
}

// ---------- 存档：优先走宿主的存储，本地存储只做后备 ----------
async function loadSave() {
  const storage = getSdk()?.storage;
  if (storage?.getJson) {
    try { const v = await storage.getJson(SAVE_KEY, null); if (v) return v; } catch { /* 用后备 */ }
  }
  try { const raw = window.localStorage?.getItem(SAVE_KEY); return raw ? JSON.parse(raw) : null; } catch { return null; }
}
async function writeSave(value) {
  const storage = getSdk()?.storage;
  if (storage?.setJson) {
    try { await storage.setJson(SAVE_KEY, value); return; } catch { /* 用后备 */ }
  }
  try { window.localStorage?.setItem(SAVE_KEY, JSON.stringify(value)); } catch { /* 存不了就算了 */ }
}
function snapshot() {
  const s = game.state, v = JSON.parse(JSON.stringify(s.save)), c = s.card;
  if (c && (c.state === 'enter' || c.state === 'active')) {      // 没刮完的卡，下次打开时退钱
    v.power += c.tier.cost;
    if (c.tier === goal) delete v.flags.goal;      // 退掉的是总闸：「总闸上桌了」也撤掉
  }
  return v;
}
function saveNow() {
  clearTimeout(saveTimer);
  saveTimer = 0;
  if (hydrated) writeSave(snapshot());
}
function saveSoon() { if (!saveTimer) saveTimer = setTimeout(saveNow, 500); }

function glowTarget() {
  const sv = game.state.save;
  return sv.won ? 1 : Math.min(0.9, Math.log10(1 + sv.totalPower) / Math.log10(goal.cost * 2));
}
function markSeen() {
  const sv = game.state.save;
  goalSeen = sv.power >= goal.cost || sv.won;
  resetWidgets();
  clearTips();
  applyUnlocks(true);
  layout();      // 卡架出没出来，桌面的宽度不一样
}
function refreshTitle() {
  const sv = game.state.save;
  const has = sv.cards > 0;
  if (has) setText($('title-sub'), `上次刮了 ${sv.cards} 张，手里还有 ${fmt(sv.power)} 电。`);
  if (booted) setText($('start'), has ? '接着刮' : '开始刮');
}
function hydrate() {
  const done = raw => {
    if (hydrated) return;
    hydrated = true;
    if (!raw) return;
    const s = game.state;
    if (s.save.cards > 0 || s.save.totalPower > 0) return;      // 已经刮出进度了，不拿旧存档盖掉
    const playing = s.phase === 'playing';
    renderer?.clearCard();
    cardFx = null;
    game = createGame({ seed: newSeed(), save: raw });
    const sv = game.state.save;
    audio.setMuted(sv.muted);
    shown.power = sv.power; shown.spark = sv.spark;
    inFlight = { power: 0, spark: 0 };
    fx.glow = glowTarget();
    markSeen();
    refreshTitle();
    applyCalm();
    if (playing) game.start();
  };
  loadSave().then(done, () => done(null));
  setTimeout(() => done(null), 3000);
}

// ---------- 宿主 SDK ----------
function initSdk() {
  const sdk = getSdk(), p = sdk?.platform;
  try {
    if (p?.isAudioEnabled?.() === false) audio.setHostMuted(true);
    if (p?.isPaused?.() === true) hostPaused = true;
    p?.onAudioChange?.(enabled => audio.setHostMuted(!enabled));
    p?.onPauseChange?.(paused => { hostPaused = !!paused; audio.setPaused(hostPaused || document.hidden); });
  } catch { /* 没有宿主也能玩 */ }
  Promise.resolve().then(() => sdk?.init?.()).catch(() => {});
}

// ---------- 渲染器 ----------
function setRenderer(r, why) {
  renderer = r;
  renderWhy = why || '';
  setText($('badge'), r.kind === 'webgpu' ? 'WEBGPU' : '兼容模式 · CANVAS 2D');
  setText($('render-info'), r.kind === 'webgpu'
    ? `画面：WebGPU${r.detail ? '（' + r.detail + '）' : ''}`
    : `画面：兼容模式（Canvas 2D），没有泛光和画面扭曲。${renderWhy || '这个浏览器没有可用的 WebGPU'}`);
  layout();
}
function swapCanvas() {
  const fresh = document.createElement('canvas');
  fresh.id = 'game';
  fresh.setAttribute('aria-label', '刮卡桌面');
  canvas.replaceWith(fresh);
  canvas = fresh;
  bindPointer(canvas);
}
// WebGPU 中途出错：换一块画布，用 Canvas 2D 接着画，桌上的卡照原样摆回去。
function useFallback(why) {
  if (!renderer || renderer.kind !== 'webgpu') return;
  console.warn('[刮出火花] ' + why + '，改用 Canvas 2D');
  try { renderer.destroy(); } catch { /* 已经坏了 */ }
  swapCanvas();
  setRenderer(createCanvasRenderer(canvas), why);
  const c = game.state.card;
  if (!c || !faceCanvas) return;
  renderer.setCard({ face: faceCanvas, card: c.data, tier: c.tier });
  const { gridW, gridH, cardW, cardH } = config, sx = cardW / gridW, sy = cardH / gridH, list = [];
  for (let j = 0; j < gridH; j++) for (let i = 0; i < gridW; i++) {
    if (c.board.grid[j * gridW + i] >= 128) list.push({ x: (i + 0.5) * sx, y: (j + 0.5) * sy, rx: sx * 1.2, ry: sy * 1.2, s: 1, shape: 0 });
  }
  renderer.stamp(list);
}
async function initRenderer() {
  let r = null, why = '';
  try {
    r = await createGpuRenderer(canvas, { onLost: useFallback });
    if (!r) why = '这个浏览器没有可用的 WebGPU';
  } catch (err) {
    why = String(err?.message || err);
    console.warn('[刮出火花] ' + why + '，改用 Canvas 2D');
    swapCanvas();
  }
  setRenderer(r || createCanvasRenderer(canvas), why);
}

// ---------- 排版：卡片摆在中间那块空地的正中，四周留一点地方给霓虹圈 ----------
function layout() {
  if (appEl._tf) { appEl._tf = ''; appEl.style.transform = ''; }
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  view = { w: window.innerWidth, h: window.innerHeight, dpr };
  renderer?.resize(view.w * dpr, view.h * dpr);
  const short = view.h < 520;            // 横着拿的手机：上下很挤，留白收到最小
  const s = $('stage').getBoundingClientRect(), pad = short ? 6 : 14, room = view.w < 700 ? 0.97 : 0.88;
  const boxW = Math.max(120, s.width - pad * 2);
  let boxH = Math.max(75, s.height - pad * 2 - DOCK_SPACE), boxTop = s.top + pad;
  const fit = () => {
    let k = Math.min(boxW * room / config.cardW, boxH * (short ? 1 : 0.92) / config.cardH, 1.6);
    // 开局两边的栏还没出来，桌面是整块的：卡片可以大一些，但不超过栏出来以后的 1.45 倍，免得到时候缩得太猛
    if (appEl.classList.contains('no-rack') && !NARROW.matches) k = Math.min(k, Math.max(120, boxW - RAILS_W) * room / config.cardW * 1.45);
    rest = { cx: s.left + s.width / 2, cy: boxTop + boxH / 2, hw: config.cardW * k / 2, hh: config.cardH * k / 2 };
  };
  fit();
  placeDesk(s, short, room => { boxTop += room; boxH = Math.max(75, boxH - room); fit(); });
  const center = el => { const r = el.getBoundingClientRect(); return [(r.left + r.width / 2) * dpr, (r.top + r.height / 2) * dpr]; };
  dest.power = center($('res-power').querySelector('.ico'));
  dest.spark = center($('res-spark').querySelector('.ico'));
  const pop = $('pop'), dock = $('dock'), primary = $('primary'), combo = $('combo');
  primary.style.left = rest.cx + 'px';                   // 桌上没卡时，买卡按钮就在卡的位置
  primary.style.top = rest.cy + 'px';
  pop.style.left = rest.cx + 'px';
  pop.style.top = (rest.cy - rest.hh) + 'px';            // 结算数字压在卡的上沿
  combo.style.left = Math.round(rest.cx + rest.hw + 10) + 'px';   // 连击牌贴在卡的右上角
  combo.style.top = Math.round(rest.cy - rest.hh + 14) + 'px';
  dock.style.top = Math.round(rest.cy + rest.hh + 16 - s.top) + 'px';   // 提示紧跟在卡下面
  appEl.classList.toggle('tight', s.bottom - (rest.cy + rest.hh + 16 + 30) < 96);      // 卡片下面地方小：提示卡收紧一点
  pg.key = ''; tk.until = 0;      // 宽度变了：寻呼机和走字屏重新量一下要不要滚
}

// 桌上的东西按放出来的先后从左往右排：发卡机、回炉口、放电线圈、电鳗缸。
// 平时排在卡片上方靠左；上面没地方（横着拿的手机，卡片是按高度定的）就竖着排到卡片右边；两边都没地方，卡片往下让出一行。
function placeDesk(s, short, makeRoom) {
  if (!(has('auto') || has('bin') || has('coil') || has('eel'))) return;
  const ds = short ? 46 : view.w < 700 ? 50 : 60, dw = Math.round(ds * 1.3), gap = 8;
  const top = () => rest.cy - rest.hh - s.top, side = s.right - (rest.cx + rest.hw);
  let mode = top() >= ds + 14 ? 'row' : side >= dw + 40 ? 'col' : '';
  if (!mode) { makeRoom(ds + 14 - Math.max(0, top())); mode = 'row'; }
  // 排在上面时，再往上还得留一行给顶上那句一闪而过的提示：差一点就让卡片往下挪一点
  if (mode === 'row' && top() < ds + 52) makeRoom(Math.min(36, (ds + 52 - top()) * 2));
  const put = (el, x, y) => { const l = Math.round(x) + 'px', t = Math.round(y) + 'px'; if (el._l !== l) { el._l = l; el.style.left = l; } if (el._tp !== t) { el._tp = t; el.style.top = t; } };
  let dx, dy, bx, by, cx, cy, ex, ey;      // 四样东西各自的左上角
  if (mode === 'row') {
    dx = rest.cx - rest.hw; dy = by = cy = ey = rest.cy - rest.hh - 10 - ds;
    bx = dx + dw + gap; cx = bx + ds + gap; ex = cx + ds + gap;
  } else {
    dx = ex = rest.cx + rest.hw + 34; dy = rest.cy - rest.hh + 2;
    bx = cx = dx + (dw - ds) / 2; by = dy + ds + gap; cy = by + ds + gap; ey = cy + ds + gap;
    if (ey + ds > s.bottom - 4 && side >= 2 * dw + gap + 40) { cx = dx + dw + gap + (dw - ds) / 2; cy = dy; ex = dx + dw + gap; ey = by; }      // 还是 'col'：提示卡写「→ 卡片右边」
  }
  put(dealerEl, dx, dy); put(binEl, bx, by); put(coilEl, cx, cy); put(eelEl, ex, ey);
  if (desk.ds !== ds) $('stage').style.setProperty('--ds', ds + 'px');
  desk.mode = mode; desk.ds = ds;
  desk.dealer = { x: dx + dw / 2, y: dy + ds - 6 };      // 出卡口
  desk.bin = { x: bx + ds / 2, y: by + ds / 2, r: ds / 2 };
  desk.coil = { x: cx + ds / 2, y: cy + ds / 2 };
  desk.eel = { x: ex + dw / 2, y: ey + ds / 2 };
  const fl = $('fling'), fy = rest.cy + rest.hh * 0.1, tf = `translate(${rest.cx.toFixed(1)}px,${fy.toFixed(1)}px)`;
  if (fl._tf !== tf) { fl._tf = tf; fl.style.transform = tf; fl.style.setProperty('--fx', (desk.bin.x - rest.cx).toFixed(1) + 'px'); fl.style.setProperty('--fy', (desk.bin.y - fy).toFixed(1) + 'px'); }
}

// ---------- 粒子 ----------
// 每刮一下：甩出涂层屑，再朝反方向溅一串火花。手越快、涂层越硬，火花越多。
function spawnScratch(e) {
  const c = game.state.card;
  if (!c) return;
  const dots = e.list.filter(s => s.shape === 0);
  if (!dots.length) return;
  const f = foils[c.tier.foil] || foils[0], d = view.dpr, gr = grain(), k = cardK(), motor = e.src === 'motor';
  const len = Math.hypot(e.dx, e.dy), ux = len > 0.01 ? e.dx / len : 0, uy = len > 0.01 ? e.dy / len : -1;
  if (e.removed > 0) {
    for (let i = 0, n = amount(Math.min(8, 1 + e.removed / 8)); i < n; i++) {
      const s = pick(dots), [x, y] = toPx(s.x + rand(-0.6, 0.6) * s.rx, s.y + rand(-0.6, 0.6) * s.ry), t = Math.random();
      const col = Math.random() < f.irid * 0.5 ? [...pick(RAINBOW), 1] : [f.a[0] + (f.b[0] - f.a[0]) * t, f.a[1] + (f.b[1] - f.a[1]) * t, f.a[2] + (f.b[2] - f.a[2]) * t, 1];
      renderer.spawn(0, x, y, (ux * rand(60, 260) + rand(-130, 130)) * d * k, (uy * rand(60, 200) - rand(80, 300)) * d * k, rand(0.5, 1.0), rand(1.8, 4.4) * gr, col, 0, 0, rand(0, 6.28), rand(-12, 12));
    }
  }
  const speed = Math.min(1, len / 36), hard = 1 - dots[0].s;
  const want = ((e.removed > 0 ? 0.8 : 0) + speed * 2.2 + hard * speed * 3.5 + (c.data.charged ? 1.2 : 0)) * (motor ? 0.5 : 1) * (isCalm() ? 0.4 : 1);
  const n = Math.min(7, Math.floor(want + Math.random()));
  const inkA = hexRgb(c.tier.inkA), inkB = hexRgb(c.tier.inkB), back = Math.atan2(-uy, -ux);
  for (let i = 0; i < n; i++) {
    const [x, y] = toPx(e.x + rand(-5, 5), e.y + rand(-5, 5)), a = back + rand(-0.75, 0.75), sp = rand(260, 950) * d * k;
    const col = [...pick([inkA, inkB, WHITE, c.data.charged ? pick(RAINBOW) : inkB]), 1];
    renderer.spawn(3, x, y, Math.cos(a) * sp, Math.sin(a) * sp - rand(0, 220) * d * k, rand(0.18, 0.42), rand(1.2, 2.3) * gr, col);
  }
}
const BURST = { good: 16, boost: 14, key: 14, node: 8, pair: 7, plain: 5, bad: 3 };
// 揭开一格时从这一格炸开的火星
function burstCell(rect, kind, tier) {
  const d = view.dpr, k = cardK(), gr = grain(), [x, y] = toPx(rect.x + rect.w / 2, rect.y + rect.h / 2);
  const bad = kind === 'bad', cols = bad ? [[0.5, 0.48, 0.62]] : kind === 'boost' ? [PINK, WHITE] : [hexRgb(tier.inkB), hexRgb(tier.inkA), WHITE];
  for (let i = 0, n = amount(BURST[kind] ?? 5); i < n; i++) {
    const a = rand(0, 6.28), sp = rand(bad ? 60 : 180, bad ? 200 : 620) * d * k;
    renderer.spawn(3, x + Math.cos(a) * rect.w * 0.2 * k * d, y + Math.sin(a) * rect.h * 0.2 * k * d, Math.cos(a) * sp, Math.sin(a) * sp, rand(0.25, 0.5), rand(1.4, 2.6) * gr, [...pick(cols), bad ? 0.6 : 1]);
  }
  if (kind === 'good' || kind === 'boost' || kind === 'key') renderer.spawn(5, x, y, 0, 0, 0.42, Math.max(rect.w, rect.h) * 0.75 * k * d, [...cols[0], 0.9]);
}
// 中奖时整张卡往外炸的火星、闪片和光环。size 1–3
function winBurst(tier, size) {
  const d = view.dpr, k = cardK(), gr = grain(), inkA = hexRgb(tier.inkA), inkB = hexRgb(tier.inkB), cx = pose.cx * d, cy = pose.cy * d;
  for (let i = 0, n = amount([14, 46, 120][size - 1]); i < n; i++) {
    const a = rand(0, 6.28), sp = rand(300, [700, 1100, 1700][size - 1]) * d * k, r = rand(0.2, 0.9);
    const col = [...(size === 3 ? pick(RAINBOW) : pick([inkA, inkB, WHITE])), 1];
    renderer.spawn(3, cx + Math.cos(a) * rest.hw * r * d, cy + Math.sin(a) * rest.hh * r * d, Math.cos(a) * sp, Math.sin(a) * sp - rand(0, 300) * d * k, rand(0.4, 0.9), rand(1.6, 3.2) * gr, col);
  }
  if (size < 2) return;
  for (let i = 0, n = amount(size === 3 ? 60 : 24); i < n; i++) {
    const a = rand(-Math.PI, 0), sp = rand(200, 900) * d * k;
    renderer.spawn(4, cx + rand(-0.8, 0.8) * rest.hw * d, cy + rand(-0.6, 0.6) * rest.hh * d, Math.cos(a) * sp, Math.sin(a) * sp, rand(1.0, 1.9), rand(3, 6) * gr, [...pick(RAINBOW), 1], 0, 0, rand(0, 6.28), rand(-10, 10));
  }
  const ringA = isCalm() ? 0.35 : 0.9;
  renderer.spawn(5, cx, cy, 0, 0, 0.55, rest.hw * 1.6 * d, [...inkB, ringA]);
  if (size === 3) renderer.spawn(5, cx, cy, 0, 0, 0.8, rest.hw * 2.6 * d, [1, 1, 1, ringA * 0.8]);
}
// 从屏幕上方落下来的彩色闪片
function confetti(count) {
  const d = view.dpr;
  for (let i = 0, n = amount(count); i < n; i++) {
    renderer.spawn(4, rand(0, view.w) * d, rand(-40, -5) * d, rand(-90, 90) * d, rand(60, 320) * d, rand(1.7, 2.7), rand(3, 6.5) * grain(), [...pick(RAINBOW), 1], 0, 0, rand(0, 6.28), rand(-8, 8));
  }
}
// 爆表的卡不滑走，原地碎成一片
function explodeCard(c) {
  const d = view.dpr, k = cardK(), gr = grain(), f = foils[c.tier.foil] || foils[0];
  const cols = [hexRgb(c.tier.inkA), hexRgb(c.tier.inkB), f.b, [0.09, 0.08, 0.16]];
  for (let i = 0, n = amount(90); i < n; i++) {
    const lx = rand(0, config.cardW), ly = rand(0, config.cardH), [x, y] = toPx(lx, ly);
    const a = Math.atan2(ly - config.cardH / 2, lx - config.cardW / 2) + rand(-0.5, 0.5), sp = rand(200, 1100) * d * k;
    renderer.spawn(0, x, y, Math.cos(a) * sp, Math.sin(a) * sp - rand(100, 500) * d * k, rand(0.6, 1.2), rand(3, 7.5) * gr, [...pick(cols), 1], 0, 0, rand(0, 6.28), rand(-14, 14));
  }
  renderer.spawn(5, pose.cx * d, pose.cy * d, 0, 0, 0.5, rest.hw * 2.2 * d, [1, 1, 1, 0.7]);
  addTrauma(0.3);
  audio.zap(0.5);
}
// 电从中奖的格子飞进左上角的计数器，一颗颗到账
function powerOrbs(c, payout, size) {
  const cells = c.data.winCells.map(i => c.data.cells[i]);
  if (!cells.length) return;
  const d = view.dpr, n = amount([8, 16, 30][size - 1]);
  for (let i = 0; i < n; i++) {
    const cell = cells[i % cells.length];
    const [x, y] = toPx(cell.x + cell.w * rand(0.25, 0.75), cell.y + cell.h * rand(0.25, 0.75));
    const a = rand(0, 6.28), sp = rand(60, 190) * d, life = rand(0.65, 1.1);
    renderer.spawn(1, x, y, Math.cos(a) * sp, Math.sin(a) * sp, life, rand(8, 13) * grain(), [...ACID, 1], dest.power[0], dest.power[1]);
    if (i < 12) after(life * 0.96, () => { replay($('res-power'), 'pulse'); audio.tick(i); });
  }
  inFlight.power += payout;
  after(0.72, () => { inFlight.power = Math.max(0, inFlight.power - payout); });
}
function onSpark(n) {
  inFlight.spark += n;
  after(0.55, () => {
    inFlight.spark = Math.max(0, inFlight.spark - n);
    if (clock - lastSparkPulse > 0.2) { lastSparkPulse = clock; replay($('res-spark'), 'pulse'); }
  });
  if (sparkBudget < 1 || !has('shop')) return;      // 火花的读数还没放出来：照样攒着，只是光点不往那儿飞
  sparkBudget -= 1;
  const d = view.dpr, [x, y] = toPx(lastScratch.x, lastScratch.y), a = rand(0, 6.28), sp = rand(20, 70) * d;
  renderer.spawn(2, x, y, Math.cos(a) * sp, Math.sin(a) * sp, rand(0.5, 0.7), rand(5, 8) * grain(), [...CYAN, 0.95], dest.spark[0], dest.spark[1]);
}

// ---------- 揭开一格：按玩法判断这一格是好是坏，决定声音、火星和飘字 ----------
const newCardFx = () => ({ trios: new Set(), lines: new Set(), tensed: false });
function linkCells(list, tier) {
  const col = hexRgb(tier.inkB);
  for (let i = 0; i + 1 < list.length; i++) {
    const a = toCss(list[i].x + list[i].w / 2, list[i].y + list[i].h / 2), b = toCss(list[i + 1].x + list[i + 1].w / 2, list[i + 1].y + list[i + 1].h / 2);
    addArc(a[0], a[1], b[0], b[1], col, { w: 2.4, life: 0.55, jag: 0.16 });
  }
}
function judgeCell(c, k) {
  const d = c.data, cells = d.cells, cell = cells[k], open = c.board.open, out = { kind: 'plain', text: '', cls: '', then: null };
  switch (d.rule) {
    case 'find':
      if (cell.amount > 0) { out.kind = 'good'; out.text = '+' + fmt(cell.amount); out.cls = 'good'; } else { out.kind = 'bad'; out.text = '没电'; out.cls = 'bad'; }
      break;
    case 'match3': {
      const same = cells.map((x, i) => i).filter(i => open[i] && cells[i].amount === cell.amount);
      if (same.length >= 3 && !cardFx.trios.has(cell.amount)) {
        cardFx.trios.add(cell.amount);
        out.kind = 'good'; out.text = '三连 +' + fmt(cell.amount); out.cls = 'good';
        out.then = () => { for (const i of same) if (i !== k) burstCell(cells[i], 'good', c.tier); linkCells(same.map(i => cells[i]), c.tier); audio.zap(0.5); };
      } else if (same.length === 2) { out.kind = 'pair'; out.text = '成对'; out.cls = 'hint'; }
      break;
    }
    case 'key': {
      const ki = cells.findIndex(x => x.key);
      if (cell.key) {
        out.kind = 'key'; out.text = '幸运数字 ' + cell.num; out.cls = 'hint';
        const hits = cells.map((x, i) => i).filter(i => i !== ki && open[i] && cells[i].num === cell.num);
        out.then = () => { hits.forEach((i, n) => { burstCell(cells[i], 'good', c.tier); floatAt(cells[i], '+' + fmt(cells[i].amount), 'good'); if (n === 0) audio.cell('good', 2); }); };
      } else if (open[ki]) {
        if (cell.num === cells[ki].num) { out.kind = 'good'; out.text = '+' + fmt(cell.amount); out.cls = 'good'; } else out.kind = 'bad';
      }
      break;
    }
    case 'duel': {
      const mate = cells.findIndex((x, i) => i !== k && x.row === cell.row);
      if (open[mate]) {
        const you = cell.side === 'u' ? cell : cells[mate], rival = cell.side === 'u' ? cells[mate] : cell;
        if (you.val > rival.val) { out.kind = 'good'; out.text = '赢 +' + fmt(d.rows[cell.row].amount); out.cls = 'good'; out.then = () => burstCell(cells[mate], 'good', c.tier); }
        else { out.kind = 'bad'; out.text = you.val === rival.val ? '平' : '输'; out.cls = 'bad'; }
      }
      break;
    }
    case 'lines':
      if (cell.on) {
        out.kind = 'node';
        const done = [];
        LINES.forEach((l, li) => { if (l.includes(k) && !cardFx.lines.has(li) && l.every(i => open[i] && cells[i].on)) { cardFx.lines.add(li); done.push(l); } });
        if (done.length) {
          out.kind = 'good'; out.text = `第 ${cardFx.lines.size} 线`; out.cls = 'good';
          out.then = () => { for (const l of done) linkCells(l.map(i => cells[i]), c.tier); audio.zap(0.6); };
        }
      }
      break;
    case 'multi':
      if (cell.mult > 1) { out.kind = 'boost'; out.text = '×' + cell.mult; out.cls = 'mult'; }
      else if (cell.amount > 0) { out.kind = 'good'; out.text = '+' + fmt(cell.amount); out.cls = 'good'; }
      break;
    default:
      break;
  }
  return out;
}
// 听牌：看得见的格子里已经差一点就中了，返回 0–1
function tensionOf(c) {
  const d = c.data, cells = d.cells, open = c.board.open, left = cells.length - c.board.openCount;
  if (left <= 0) return 0;
  let t = 0;
  switch (d.rule) {
    case 'match3': {
      const n = new Map();
      cells.forEach((x, i) => { if (open[i]) n.set(x.amount, (n.get(x.amount) || 0) + 1); });
      for (const v of n.values()) if (v === 2) t = 0.7;
      break;
    }
    case 'key': if (open[cells.findIndex(x => x.key)]) t = 0.4; break;
    case 'duel':
      for (let r = 0; r < 3; r++) {
        const a = cells.findIndex(x => x.row === r && x.side === 'r'), b = cells.findIndex(x => x.row === r && x.side === 'u');
        if (open[a] !== open[b]) t = 0.5;
      }
      break;
    case 'lines':
      for (const l of LINES) if (l.filter(i => open[i] && cells[i].on).length === 2 && l.filter(i => !open[i]).length === 1) t = 0.8;
      break;
    case 'multi': {
      const mult = cells.some((x, i) => open[i] && x.mult > 1), amt = cells.some((x, i) => open[i] && x.amount > 0);
      t = mult && amt ? 0.6 : mult || amt ? 0.35 : 0;
      break;
    }
    default: break;
  }
  return t > 0 && left === 1 ? Math.min(1, t + 0.25) : t;
}
function onOpen(e) {
  const s = game.state, c = s.card;
  if (!c) return;
  cardFx ??= newCardFx();
  const v = judgeCell(c, e.cell);
  audio.cell(v.kind, e.order - 1);
  burstCell(e.rect, v.kind, c.tier);
  if (v.text) floatAt(e.rect, v.text, v.cls);
  v.then?.();
  if (v.kind === 'good') { addTrauma(0.07); fx.flash = Math.max(fx.flash, 0.18); }
  fx.tensionTo = tensionOf(c);
  if (fx.tensionTo >= 0.7 && !cardFx.tensed) { cardFx.tensed = true; audio.tension(); }
  if (e.order < e.of) setStatus(`${c.data.charged ? '高压卡 · ' : ''}${c.tier.hint}（${e.order}/${e.of}）`);
}

// ---------- 逐步解锁：哪些东西现在看得见，新放出来的东西怎么提示 ----------
const has = id => game.has(id);
function showIf(el, on, pop) {
  if (!el || el.hidden === !on) return;
  el.hidden = !on;
  if (on && pop) replay(el, 'reveal');
}
function gate(name, on, el, pop) {
  const k = 'no-' + name;
  if (appEl.classList.contains(k) === !on) return;
  appEl.classList.toggle(k, !on);
  if (on && pop && el) replay(el, 'reveal');
}
// instant：读档、重开时直接摆好；否则新出现的东西带一个进场动画
function applyUnlocks(instant) {
  const sv = game.state.save, pop = !instant;
  gate('rack', has('rack'), NARROW.matches ? tabBtn.rack : $('rack'), pop);
  gate('shop', has('shop'), NARROW.matches ? tabBtn.shop : $('shop'), pop);
  gate('spark', has('shop'), $('res-spark'), pop);
  gate('goal', has('goal'), $('goal'), pop);
  tierEls.forEach((el, i) => { showIf(el, i <= sv.reach + 1, pop); setClass(el, 'tease', i === sv.reach + 1); });      // 买得起过的都摆出来，后面再露一张当目标
  for (const kind of Object.keys(upgrades)) showIf(upEls[kind].el, game.upOpen(kind), pop);
  showIf(hoverToggle, has('hover'), pop);
  showIf(dealerEl, has('auto'), pop); showIf(binEl, has('bin'), pop); showIf(coilEl, has('coil'), pop); showIf(eelEl, has('eel'), pop);
  showIf(pagerEl, has('pager'), pop); showIf(streetEl, has('street'), pop);
  setClass(appEl, 'has-pager', has('pager')); setClass(appEl, 'has-street', has('street'));
  stAt = -1;
  const keys = [has('coil') ? 'Z：线圈放电' : '', has('bin') ? 'B：甩进回炉口' : '', has('auto') ? 'A：发卡机开关' : '', has('eel') ? 'E：敲鱼缸' : ''].filter(Boolean).join('　');
  const more = $('keys-more');
  if (more._t !== keys) { more._t = keys; more.replaceChildren(...(keys ? [document.createElement('br'), keys] : [])); }
}
const DESK_AT = ['dealer', 'bin', 'coil', 'eel'];
const DESK_EL = { auto: dealerEl, dealer: dealerEl, bin: binEl, coil: coilEl, eel: eelEl, pager: pagerEl, street: streetEl };
const sideText = at => {
  if (at === 'goal') return '↑ 上面';
  if (at === 'pager') return '↑ 顶上';
  if (at === 'street') return !NARROW.matches ? '← 卡架下面' : view.h <= 520 ? '↙ 左下角' : '↑ 上面';
  if (at === 'combo') return '↗ 卡片右上角';
  if (at === 'card') return '桌上这张';
  if (DESK_AT.includes(at)) return desk.mode === 'col' ? '→ 卡片右边' : '↖ 卡片左上方';
  const rack = at === 'rack' || at === 'tier';
  return NARROW.matches ? `↓ 点下面的「${rack ? '卡架' : '升级'}」` : rack ? '← 左边的卡架' : '→ 右边';
};
function tipTargets(t) {
  if (t.at === 'goal') return [$('goal')];
  if (t.at === 'combo' || t.at === 'card') return [];
  if (DESK_AT.includes(t.at) || t.at === 'pager' || t.at === 'street') return [DESK_EL[t.at]];      // 桌上的东西、寻呼机、霓虹街一直看得见，不用先点开抽屉
  const rack = t.at === 'rack' || t.at === 'tier';
  const inner = t.at === 'rack' ? [tierEls[1]] : t.at === 'tier' ? [tierEls[t.index]] : t.at === 'hover' ? [hoverToggle] : (t.ups || []).map(k => upEls[k].el);
  return NARROW.matches ? [tabBtn[rack ? 'rack' : 'shop'], ...inner] : inner;      // 手机上先得点开下面的按钮
}
function setNew(el, on) {
  if (!el || !!el._nw === on) return;
  el._nw = on;
  if (on) { const b = document.createElement('i'); b.className = 'nw'; b.textContent = '新'; el.append(b); } else el.querySelector(':scope > .nw')?.remove();
}
const freshEl = key => { const [k, v] = key.split(':'); return k === 'tier' ? tierEls[+v] : k === 'up' ? upEls[v]?.el : k === 'dk' ? DESK_EL[v] : hoverToggle; };
function markFresh(key, sec = 45) { fresh.set(key, sec); }
function unFresh(key) { if (fresh.delete(key)) setNew(freshEl(key), false); }
// 小建议（带 ok 的）排在最后：新东西的提示先说，它一摆出来就该有话
function pushTip(t) { const i = t.ok ? -1 : tipQ.findIndex(x => x.ok); if (i < 0) tipQ.push(t); else tipQ.splice(i, 0, t); }
function openTip(t) {
  const el = document.createElement('div');
  el.className = 'tip';
  el.style.setProperty('--c', t.col || TIP_COL[t.kind] || '#e9ff3a');
  const add = (tag, text) => { const n = document.createElement(tag); n.textContent = text; el.appendChild(n); return n; };
  add('em', t.kind); add('b', t.name); add('span', sideText(t.at)); add('p', t.text);
  t.bar = add('i', '');
  $('tips').appendChild(el);
  t.el = el; t.life = t.time = t.secs || (t.kind === '新升级' || t.kind === '新卡' ? 6.5 : 8.5);
  t.spots = tipTargets(t).filter(Boolean);
  for (const x of t.spots) x.classList.add('spot');
  tip = t;
  appEl.classList.add('tipping');
  if (t.ok) { audio.tick(0); after(0.09, () => audio.tick(5)); return; }      // 小建议不是新东西：轻轻响两下，不闪
  audio.feature();
  flashScreen(0.1, hexRgb(t.col || TIP_COL[t.kind] || '#e9ff3a'));
}
function closeTip() {
  if (!tip) return;
  const t = tip;
  tip = null;
  appEl.classList.remove('tipping'); setClass(appEl, 'tip-over', false);
  for (const x of t.spots) x.classList.remove('spot');
  t.el.classList.add('out');
  setTimeout(() => t.el.remove(), 300);
}
function clearTips() {
  tipQ.length = 0; pending = [];
  for (const key of [...fresh.keys()]) unFresh(key);
  if (tip) { for (const x of tip.spots) x.classList.remove('spot'); tip = null; }
  appEl.classList.remove('tipping'); setClass(appEl, 'tip-over', false);
  $('tips').replaceChildren();
}
// 一次一张；后面还有排队的，这一张就走快一点。停在设置里、通关画面或者被宿主暂停时不走。
function updateTips(dt) {
  const s = game.state, frozen = hostPaused || s.phase !== 'playing' || !$('settings').hidden;
  if (tip) {
    // 提示卡要是压到卡片下面那行状态字（矮窗口、提示卡有三行），状态字先让位
    tip.look = (tip.look || 0) - dt;
    if (tip.look <= 0) {
      tip.look = 0.3;
      const a = $('tips').getBoundingClientRect(), b = $('status').getBoundingClientRect();
      setClass(appEl, 'tip-over', b.width > 0 && a.top < b.bottom + 3 && a.bottom > b.top && a.left < b.right && a.right > b.left);
      if (tip.ok && !tip.ok()) tip.life = Math.min(tip.life, 0);      // 小建议说的事玩家已经做了：收起来
    }
    if (!frozen) tip.life -= dt * (tipQ.length ? 2 : 1);
    const k = Math.max(0, tip.life / tip.time).toFixed(3);
    if (tip.bar._k !== k) { tip.bar._k = k; tip.bar.style.transform = `scaleX(${k})`; }
    if (tip.life <= 0) closeTip();
  } else if (tipQ.length && !frozen) {
    while (tipQ.length && tipQ[0].ok && !tipQ[0].ok()) tipQ.shift();      // 排队的时候玩家已经自己做了：不说了
    if (tipQ.length) openTip(tipQ.shift());
  }
  if (frozen) return;
  const open = { rack: !NARROW.matches || $('rack').classList.contains('open'), shop: !NARROW.matches || $('shop').classList.contains('open'), desk: true };
  // 手机上：抽屉拉开看过、又合上了，里面的「新」字就摘掉
  const seen = { rack: NARROW.matches && wasOpen.rack && !open.rack, shop: NARROW.matches && wasOpen.shop && !open.shop, desk: false };
  wasOpen = open;
  let rackNew = false, shopNew = false;
  for (const [key, t] of fresh) {
    const side = key.startsWith('tier') ? 'rack' : key.startsWith('dk') ? 'desk' : 'shop';      // dk：桌上的东西，一直看得见
    if (seen[side] || (open[side] && t <= dt)) { unFresh(key); continue; }
    if (open[side]) fresh.set(key, t - dt);      // 看得见的时候才倒数
    setNew(freshEl(key), true);
    if (side === 'rack') rackNew = true; else if (side === 'shop') shopNew = true;
  }
  setNew(tabBtn.rack, rackNew && !open.rack); setNew(tabBtn.shop, shopNew && !open.shop);
}
// 新东西等桌上这张卡走了再摆出来（高压卡例外：它就是下一张卡）。摆出来的同时排一张提示卡。
function flushUnlocks() {
  if (!pending.length) return;
  const list = pending;
  pending = [];
  applyUnlocks(false);
  for (const e of list) {
    if (e.type === 'tier') {
      const t = tiers[e.index];
      if (e.index === 1 && tipQ.concat(tip || []).some(x => x.at === 'rack')) continue;      // 「三连」在卡架那张提示卡里已经说了
      markFresh('tier:' + e.index);
      replay(tierEls[e.index], 'fresh');
      pushTip({ kind: '新卡', name: t.name, text: `${fmt(t.cost)} 电一张，第一张必中、至少翻倍。${t.hint}。`, at: 'tier', index: e.index, col: t.inkA });
      continue;
    }
    const u = UN[e.id];
    for (const k of u.ups || []) markFresh('up:' + k);
    if (e.id === 'rack' && game.state.save.reach >= 1) markFresh('tier:1');
    if (e.id === 'hover') markFresh('tg:hover', 30);
    if (DESK_EL[e.id]) markFresh('dk:' + e.id, 30);
    if (e.id === 'auto') game.noteHint('dealer');
    if (e.id === 'hover' && (!CAN_HOVER || NARROW.matches)) continue;      // 没有鼠标的设备用不上，不弹提示
    // 老存档：寻呼机放出来的时候里面已经存着几条（之前的剧情补进了记录），提示卡换一句
    const text = e.id === 'pager' && game.state.save.msgs.length > 1 ? '老板阿蔓留下的寻呼机。你不在的时候来过几条消息，都存着：灯一闪就是有新消息，点它看；没有新消息时点它，往前翻。' : u.text || upgrades[u.ups[0]].desc + '。';
    pushTip({ id: u.id, kind: u.kind, name: u.name, text, at: u.at, ups: u.ups });
  }
  layout();
  saveSoon();
}
// 第一张卡上的手势：一个圈在卡面上来回刮，刮过一下就收起来
function updateMark() {
  const s = game.state, c = s.card, el = $('mark');
  const on = s.phase === 'playing' && !s.save.hints.scratch && !!c && c.index === 0 && c.state === 'active' && $('settings').hidden;
  if (el.hidden === on) el.hidden = !on;
  if (!on) return;
  const tf = `translate(${rest.cx.toFixed(1)}px,${rest.cy.toFixed(1)}px)`, sw = Math.round(rest.hw * 0.42) + 'px';
  if (el._tf !== tf) { el._tf = tf; el.style.transform = tf; }
  if (el._sw !== sw) { el._sw = sw; el.style.setProperty('--sw', sw); }
}
// 回炉口刚放出来、还一次没甩进去过：刮完的卡上有一个圈甩向回炉口
function updateFling() {
  const s = game.state, c = s.card;
  const on = !s.save.hints.bin && s.phase === 'playing' && !!c && c.state === 'resolved' && !!c.canToss && !!c.byHand && !grab && !binEl.hidden && $('settings').hidden;
  setHidden($('fling'), !on);
}

// ---------- 游戏事件 → 画面和声音 ----------
function onLand(c) {
  landAt = clock;
  audio.land();
  addTrauma(0.1);
  if (!c.data.charged) return;
  // 高压卡落桌：四角打电弧，闪一下，报出倍数
  flashScreen(0.3, ACID);
  addTrauma(0.32);
  punch(0.7, 0.015);
  shockwave(pose.cx, pose.cy, 0.5);
  cornerArcs(ACID);
  edgeArcs(4, ACID);
  audio.zap(1);
  banner(`高压卡 ×${config.chargedMult}`, 'bc', rest.cy - rest.hh - 6);
  sdkCall(sdk => sdk?.device?.vibrate?.('light'));
}
function onResolve(e) {
  const c = e.card, s = game.state;
  drawFace(c.data, c.tier, e, faceCanvas);
  renderer.updateFace(faceCanvas);
  fx.tensionTo = 0;
  if (e.goal) return;                    // 通关另有一套
  if (e.win) {
    const size = e.size, i = size - 1, payout = e.payout;
    fx.flash = [0.35, 0.6, 0.85][i];
    flashScreen(juice.winFlash[i], size === 3 ? WHITE : hexRgb(c.tier.inkB));
    addTrauma(juice.winShake[i]);
    punch(juice.aberration[i], [0, 0.02, 0.045][i]);
    hitStop(juice.hitStop[i]);           // 先顿一下，下面这些等顿完再一起放出来
    audio.impact(size);
    if (!isCalm()) { tilt.vx += rand(-1, 1) * 0.42 * size / rest.hw; tilt.vy += rand(-1, 1) * 0.36 * size / rest.hh; }
    after(0.001, () => {
      audio.win(size);
      showPop(payout, size);
      winBurst(c.tier, size);
      powerOrbs(c, payout, size);
      if (size >= 2) { banner(size === 3 ? '爆表！' : '带劲！', 'b' + size); shockwave(pose.cx, pose.cy, size === 3 ? 1 : 0.6); }
      if (size === 3) {
        after(0.16, () => shockwave(pose.cx, pose.cy, 0.7));
        for (let n = 0; n < 3; n++) addArc(pose.cx + rand(-0.5, 0.5) * pose.hw, pose.cy - pose.hh, dest.power[0] / view.dpr, dest.power[1] / view.dpr, ACID, { w: 2.6, life: 0.5, jag: 0.2 });
        confetti(80);
        edgeArcs(5, pick(RAINBOW));
      }
      if (c.data.charged) { const p = toCss(config.cardW - 100, 36); floatText(`高压 ×${c.data.boost}`, p[0], p[1], 'mult'); edgeArcs(3, ACID); audio.zap(0.7); }
      eelCheers(size);
      sdkCall(sdk => sdk?.device?.vibrate?.(size === 3 ? 'medium' : 'light'));
    });
    setStatus(e.over ? `过载 ×${config.overloadMult}：中了 ${fmt(payout)} 电` : e.combo > 0 ? `中了 ${fmt(payout)} 电（连击 +${Math.round((e.mult - 1) * 100)}%）` : `中了 ${fmt(payout)} 电`);
  } else {
    fx.dimTo = 1;
    audio.lose();
    addTrauma(0.05);
    eel.sad = 1.2;
    const left = config.pityAfter - s.save.streak[c.index];
    setStatus(left <= 0 ? `没中。下一张「${c.tier.name}」必中` : `没中。再有 ${left} 张不中，下一张必中`);
  }
  if (e.comboUp) {
    replay($('combo'), 'bump');
    audio.combo(e.combo);
  }
  // 只说一次的两条小建议：卡架出来好几张了还在刮免费的；涂层一遍刮不干净，火花又够升级。
  // 它们和解锁提示排同一个队（一次只出一张），轮到的时候玩家已经自己做了就不说。
  const sv = s.save;
  if (has('rack') && !sv.hints.rack) {
    if (sv.top > 0) game.noteHint('rack');
    else if (sv.cards >= 6 && sv.cards > sv.unAt && sv.power >= tiers[1].cost) {      // 这张卡刚放出新东西：先让给它，下一张再说
      game.noteHint('rack');
      pushTip({ kind: '小建议', name: `换「${tiers[1].name}」`, at: 'tier', index: 1, secs: 7.5, ok: () => game.state.save.top === 0 && game.state.save.sel === 0,
        text: `一直刮「${tiers[0].name}」攒得慢。「${tiers[1].name}」${fmt(tiers[1].cost)} 电一张，奖更大；第一张必中，至少翻倍。` });
    }
  }
  const shopTipUp = tip?.id === 'shop' || tipQ.some(t => t.id === 'shop') || pending.some(p => p.id === 'shop');
  if (has('shop') && !sv.hints.edge && sv.cards > sv.unAt && !shopTipUp && scratchStrength(sv.lv.edge, c.tier.hardness) < 0.999 && sv.spark >= upgradeCost('edge', sv.lv.edge)) {
    const lv = sv.lv.edge, clean = scratchStrength(lv + 1, c.tier.hardness) >= 0.999;
    game.noteHint('edge');
    pushTip({ kind: '小建议', name: `升级「${upgrades.edge.name}」`, at: 'shop', ups: ['edge'], secs: 7.5, ok: () => game.state.save.lv.edge === lv,
      text: `「${c.tier.name}」涂层硬，一遍只刮掉一部分。花 ${fmt(upgradeCost('edge', lv))} 火花升一级，${clean ? '一遍就能刮开' : '一遍刮掉得更多'}。` });
  }
  saveSoon();
}
function onOverload() {
  banner(`过载 ×${config.overloadMult}`, 'bo');
  audio.overload();
  flashScreen(0.4, PINK);
  addTrauma(0.6);
  punch(1.2, 0.03);
  shockwave(pose.cx, pose.cy, 0.9);
  edgeArcs(6, pick(RAINBOW));
  cornerArcs(PINK);
  confetti(50);
  toast(`过载 ${config.overloadTime} 秒：每张卡的奖金 ×${config.overloadMult}`);
  sdkCall(sdk => sdk?.device?.vibrate?.('medium'));
}
function showWin() {
  const s = game.state;
  if (s.phase !== 'win') return;
  const sec = Math.round(s.save.time), mm = Math.floor(sec / 60), ss = String(sec % 60).padStart(2, '0');
  setText($('win-stats'), `用时 ${mm}:${ss} · 刮了 ${s.save.cards} 张 · 最大一笔 ${fmt(s.save.best)} 电`);
  $('win').hidden = false;
}
function onWin() {
  audio.fanfare();
  setStatus('全场通电');
  fx.flash = 1;
  flashScreen(0.7, WHITE);
  addTrauma(1);
  punch(1.8, 0.05);
  hitStop(0.14);
  flick[6] = 1.2;
  after(0.001, () => {
    banner('全场通电', 'b3');
    shockwave(pose.cx, pose.cy, 1.2);
    winBurst(goal, 3);
    for (let w = 0; w < 9; w++) after(w * 0.26, () => { confetti(36); edgeArcs(3, pick(RAINBOW)); if (w % 3 === 1) shockwave(pose.cx, pose.cy, 0.6); });
  });
  after(2.6, showWin);
  sdkCall(sdk => sdk?.lifecycle?.gameplayStop?.());
  sdkCall(sdk => sdk?.device?.vibrate?.('heavy'));
  saveNow();
}
// 卡飞进回炉口的那一下：回炉口一缩一亮，溅一圈火星，回收的火花飞去计数器
function binGulp(f) {
  const b = desk.bin, d = view.dpr, gr = grain(), x = b.x * d, y = b.y * d;
  replay(binEl, 'gulp');
  if (f.streak >= 2) { setText($('bin-n'), '×' + f.streak); replay($('bin-n'), 'bump'); }
  audio.bin(f.streak, f.clean);
  addTrauma(f.clean ? 0.16 : 0.07);
  renderer.spawn(5, x, y, 0, 0, 0.4, b.r * (f.clean ? 3.4 : 2.3) * d, [...CYAN, 0.9]);
  for (let i = 0, n = amount(f.clean ? 18 : 9); i < n; i++) {
    const a = rand(0, 6.28), sp = rand(120, 480) * d;
    renderer.spawn(3, x, y, Math.cos(a) * sp, Math.sin(a) * sp, rand(0.2, 0.45), rand(1.3, 2.4) * gr, [...pick([CYAN, WHITE, PINK]), 1]);
  }
  if (has('shop')) for (let i = 0, n = Math.min(6, f.spark); i < n; i++) {
    const a = rand(0, 6.28), sp = rand(40, 130) * d;
    renderer.spawn(2, x, y, Math.cos(a) * sp, Math.sin(a) * sp, rand(0.45, 0.65), rand(5, 8) * gr, [...CYAN, 0.95], dest.spark[0], dest.spark[1]);
  }
  floatText(`${f.clean ? '正中！' : ''}+${fmt(f.spark)} 火花`, b.x, b.y - b.r - 2, f.clean ? 'good' : 'hint');
  if (f.clean) { shockwave(b.x, b.y, 0.3); flashScreen(0.12, CYAN); }
  after(0.5, () => { inFlight.spark = Math.max(0, inFlight.spark - f.spark); replay($('res-spark'), 'pulse'); });
  sdkCall(sdk => sdk?.device?.vibrate?.('light'));
}
// 线圈放电：从线圈到要劈开的每一格各打一道电弧
function onZap(e) {
  const from = desk.coil;
  for (const rect of e.cells) { const q = toCss(rect.x + rect.w / 2, rect.y + rect.h / 2); addArc(from.x, from.y, q[0], q[1], ACID, { w: 3, life: 0.45, jag: 0.2 }); }
  replay(coilEl, 'fire');
  flashScreen(0.32, ACID);
  addTrauma(0.4);
  punch(0.9, 0.02);
  shockwave(from.x, from.y, 0.45);
  audio.zap(1); audio.coilFire();
  unFresh('dk:coil');
  if (tip?.at === 'coil') closeTip();
  sdkCall(sdk => sdk?.device?.vibrate?.('medium'));
  saveSoon();
}
function handle(e) {
  const s = game.state;
  switch (e.type) {
    case 'card': {
      const c = e.card;
      toss = null; drag.x = drag.y = drag.rot = drag.lift = 0;
      if (has('auto')) replay(dealerEl, 'deal');
      faceCanvas = drawFace(c.data, c.tier, null, faceCanvas);
      renderer.setCard({ face: faceCanvas, card: c.data, tier: c.tier });
      fx.flash = 0; fx.dim = 0; fx.dimTo = 0; fx.tension = 0; fx.tensionTo = 0;
      fx.charge = c.data.charged ? 1 : 0;
      cardFx = newCardFx();
      audio.deal();
      setStatus(c.data.charged ? `高压卡：这张必中，奖金 ×${config.chargedMult}` : !s.save.hints.scratch ? '按住卡片来回刮，把涂层刮掉' : c.tier.hint);
      if (c.index > 0) { unFresh('tier:' + c.index); game.noteHint('rack'); }
      flushUnlocks();                    // 高压卡是发牌时放出来的，跟着这张卡一起提示
      break;
    }
    case 'feature': case 'tier': pending.push(e); break;      // 等这张卡走了再摆出来
    case 'land': onLand(e.card); break;
    case 'unlock':                       // 第一次买到更贵的卡：背景多亮一圈霓虹
      flick[e.index] = 0.8;
      audio.unlockTier();
      toast(`「${tiers[e.index].name}」的霓虹亮了`);
      break;
    case 'stamps':
      if (!s.save.hints.scratch && e.src !== 'motor') { game.noteHint('scratch'); if (s.card) setStatus(s.card.tier.hint); }
      if (e.src !== 'motor') eelSees();
      if (e.src === 'key' || e.src === 'zap') for (const st of e.list) st.heat = e.src === 'zap' ? 0.55 : 0.3;   // 按键、放电整格刮开：余热调暗，免得一整格发白
      renderer.stamp(e.list);
      lastScratch = { x: e.x, y: e.y };
      fx.scratch = Math.min(1, fx.scratch + 0.22 + e.list.length * 0.05);
      fx.energy = Math.min(1, fx.energy + 0.1 + e.removed * 0.004);
      spawnScratch(e);
      break;
    case 'open': onOpen(e); break;
    case 'resolve': onResolve(e); break;
    case 'spark': onSpark(e.n); break;
    case 'overload': onOverload(); break;
    case 'overloadEnd':
      audio.overloadEnd();
      toast('过载结束，连击重新攒');
      break;
    case 'comboEnd': if (e.was >= 2) audio.comboBreak(); break;
    case 'exit':
      audio.slide(!!e.card.result?.win);
      if (e.card.result?.win && e.card.result.size >= 3 && !e.card.result.goal && !isCalm()) explodeCard(e.card);
      break;
    case 'toss':                         // 甩出去了。进没进的效果等卡飞到了再放（见 gone）
      audio.toss();
      tossFx = e;
      if (e.hit) { inFlight.spark += e.spark; unFresh('dk:bin'); if (tip?.at === 'bin') closeTip(); }
      else after(0.22, () => { replay(binEl, 'shake'); audio.binMiss(); floatText(pick(['偏了', '差一点', '没进']), desk.bin.x, desk.bin.y - desk.bin.r - 2, 'bad'); });
      saveSoon();
      break;
    case 'zap': onZap(e); break;
    case 'msg': onMsg(e); break;
    case 'reply': onReply(e); break;
    case 'eelZap': onEelZap(e); break;
    case 'eelNo':
      replay(eelEl, 'flinch'); audio.eelBonk();
      floatText(e.why === 'mad' ? '哼' : '还在充电', desk.eel.x, desk.eel.y - desk.ds / 2 - 2, 'bad');
      break;
    case 'eelMad':
      replay(eelEl, 'flinch'); audio.eelMad();
      floatText('小电生气了', desk.eel.x, desk.eel.y - desk.ds / 2 - 2, 'bad');
      saveSoon();
      break;
    case 'coilReady':
      if (s.card && s.card.index < 0) break;      // 总闸在桌上：用不上，不吆喝
      audio.coilReady();
      replay(coilEl, 'reveal');
      // 第一次充满：说一句怎么放。已经放过电的不说
      if (!s.save.hints.coil && !coilNudged && tip?.at !== 'coil' && !tipQ.some(t => t.at === 'coil')) {
        coilNudged = true;
        pushTip({ kind: '小建议', name: '线圈充满了', at: 'coil', secs: 7, ok: () => game.state.save.coil >= 1 && !game.state.save.hints.coil && !(game.state.card && game.state.card.index < 0), text: CAN_HOVER && !NARROW.matches ? '点一下线圈，或者按 Z：一道闪电替你劈开几格。' : '点一下线圈：一道闪电替你劈开几格。' });
      }
      break;
    case 'gone':
      renderer.clearCard();
      fx.charge = 0; fx.tensionTo = 0;
      cardFx = null;
      if (tossFx) { const f = tossFx; tossFx = null; if (f.hit) binGulp(f); }
      toss = null;
      flushUnlocks();
      break;
    case 'upgrade': {
      audio.upgrade();
      const u = upgrades[e.kind];
      toast(e.kind === 'edge' ? `刮片换成${edgeNames[e.level]}的` : e.kind === 'motor' && e.level === 1 ? '小马达装上了，它会自己刮' : `${u.name}升到 ${e.level} 级`);
      replay(upEls[e.kind].el, 'pulse');
      unFresh('up:' + e.kind);
      if (tip?.ups?.includes(e.kind)) closeTip();      // 已经买了，提示卡收起来
      saveSoon();
      break;
    }
    case 'deny': audio.deny(); break;
    case 'fallback':
      if (!fallbackNoted) { fallbackNoted = true; toast(`电不够买「${tiers[s.save.sel].name}」，先刮免费的「${tiers[0].name}」`); }
      break;
    case 'toggle':
      if (e.key === 'muted') audio.setMuted(e.value);
      if (e.key === 'calm') applyCalm();
      if (e.key === 'auto') {            // 发卡机的开关
        audio.flip(e.value);
        replay(dealerEl, 'deal');
        toast(e.value ? '发卡机开了：刮完一张，自己发下一张' : '发卡机关了：点按钮才发下一张');
        unFresh('dk:auto');
        if (tip?.at === 'dealer') closeTip();
      }
      unFresh('tg:' + e.key);
      saveSoon();
      break;
    case 'select':
      unFresh('tier:' + e.index);
      if (tip && ((tip.at === 'tier' && tip.index === e.index) || (tip.at === 'rack' && e.index === 1))) closeTip();      // 已经换上了，提示卡收起来
      saveSoon();
      break;
    case 'queued': toast(`这张刮完就上「${goal.name}」`); break;
    case 'win': onWin(); break;
    case 'resume':
      $('win').hidden = true;
      sdkCall(sdk => sdk?.lifecycle?.gameplayStart?.());
      break;
    case 'reset':
      renderer.clearCard();
      timers = [];
      jz.waves = []; jz.arcs = []; jz.stop = 0;
      cardFx = null; popRoll = null;
      grab = null; toss = null; tossFx = null; coilNudged = false; drag.x = drag.y = drag.rot = drag.lift = 0;
      resetWidgets();
      setClass(binEl, 'armed', false); setText($('bin-n'), '');
      inFlight = { power: 0, spark: 0 };
      shown.power = s.save.power; shown.spark = 0;
      markSeen(); fallbackNoted = false;
      $('win').hidden = true; $('settings').hidden = true;
      $('floats').replaceChildren();
      toast('从头开始');
      sdkCall(sdk => sdk?.lifecycle?.gameplayStart?.());
      saveNow();
      break;
    default: break;
  }
}

// ---------- 操作 ----------
function begin() {
  if (!booted || game.state.phase !== 'ready') return false;
  audio.unlock();
  $('title').hidden = true;
  game.start();
  // 上一版的「自动续卡」开关搬到了桌面上：已经有它的存档，说一声它现在在哪儿
  if (has('auto') && !game.state.save.hints.dealer) {
    game.noteHint('dealer');
    markFresh('dk:auto', 30);
    pushTip({ kind: '新功能', name: '发卡机', at: 'dealer', text: '「自动续卡」搬到桌面上了：刮完一张，它自己发下一张。点它一下可以关掉。' });
  }
  sdkCall(sdk => sdk?.lifecycle?.gameplayStart?.());
  return true;
}
function pickTier(i) {
  const s = game.state;
  if (!tiers[i] || s.phase !== 'playing' || (i > 0 && !has('rack')) || i > s.save.reach + 1) return false;
  if (!game.canAfford(i) || !game.tierOpen(i)) {
    audio.deny();
    replay(tierEls[i], 'shake');
    toast(`还差 ${fmt(tiers[i].cost - s.save.power)} 电才能买「${tiers[i].name}」`);
    return false;
  }
  const changed = s.save.sel !== i;
  fallbackNoted = false;
  if (s.card) {
    game.select(i);
    if (changed) { audio.click(); toast(`下一张换成「${tiers[i].name}」`); }
  } else {
    game.buy(i);
  }
  closeSheets();
  return true;
}
function buyGoalNow() {
  const s = game.state;
  if (s.phase !== 'playing' || (!has('goal') && s.save.power < goal.cost)) return false;
  const r = game.buyGoal();
  if (!r.ok && r.why === 'power') { replay($('goal'), 'shake'); toast(`还差 ${fmt(goal.cost - s.save.power)} 电`); }
  return r.ok;
}
function buyUpgrade(kind) {
  const s = game.state, u = upgrades[kind];
  if (!u || !game.upOpen(kind)) return false;
  const cost = upgradeCost(kind, s.save.lv[kind]);
  const r = game.upgrade(kind);
  if (!r.ok && cost != null) { replay(upEls[kind].el, 'shake'); toast(`还差 ${fmt(cost - s.save[u.cur])} ${CUR[u.cur]}`); }
  return r.ok;
}
function primaryAction() {
  const s = game.state;
  if (s.phase !== 'playing') return;
  if (s.card) { if (s.card.state === 'resolved') game.skip(); return; }
  game.buy(game.canAfford(s.save.sel) ? s.save.sel : 0);
}
function scratchNextCell() {
  const c = game.state.card;
  if (!c || c.state !== 'active') return false;
  const k = c.board.open.indexOf(false);
  if (k < 0) return false;
  const rect = c.data.cells[k];
  ptr.x = rect.x + rect.w / 2; ptr.y = rect.y + rect.h / 2;
  return game.scratchCell(k);
}
function toggleMute() { game.toggle('muted'); }
// 线圈放电。没充满、桌上没有能劈的卡：晃一下，说一句为什么
function fireCoil() {
  const s = game.state;
  if (!has('coil') || s.phase !== 'playing') return false;
  const r = game.zap();
  if (r.ok) return true;
  audio.deny();
  replay(coilEl, 'shake');
  toast(r.why === 'charge' ? `线圈充了 ${Math.round(s.save.coil * 100)}%，亲手刮卡给它充电` : r.why === 'goal' ? '总闸太硬，闪电劈不动：得亲手刮开' : '线圈满了，等下一张卡上桌再放');
  return false;
}
// 把桌上这张刮完的卡甩出去。vx、vy：松手时的速度（CSS 像素/秒）；hit：进没进回炉口；clean：是不是正对着
function tossCard(vx, vy, hit, clean = false) {
  const c = game.state.card;
  if (!c || c.state !== 'resolved' || !c.canToss) return false;
  const b = desk.bin, speed = Math.hypot(vx, vy) || 1, cap = Math.min(1, 2600 / speed);
  const from = { x: pose.cx, y: pose.cy, rot: pose.rot, k: pose.hw / rest.hw };
  if (!game.toss(hit, clean).ok) return false;
  toss = { ...from, vx: vx * cap, vy: vy * cap, spin: (vx >= 0 ? 1 : -1) * rand(5, 9), hit, bx: b.x, by: b.y };
  drag.x = drag.y = drag.rot = drag.lift = 0;
  return true;
}
// 不用甩的办法（键盘 B、验收脚本）：直接送进回炉口，算普通的一进
function tossToBin(hit = true, clean = false) {
  const b = desk.bin, dx = b.x - pose.cx, dy = b.y - pose.cy, d = Math.hypot(dx, dy) || 1;
  return tossCard((hit ? dx : -dx) / d * 1500, dy / d * 1500, hit, clean);
}
function closeSheets() {
  for (const id of ['rack', 'shop']) $(id).classList.remove('open');
  for (const b of $('tabs').children) b.classList.remove('on');
}
function canScratch() {
  const s = game.state;
  return booted && !hostPaused && s.phase === 'playing' && s.card?.state === 'active';
}

// ---------- 指针：按住拖动就是刮；刮完的卡按住能抓起来，往回炉口甩 ----------
const onCard = (p, m = 0) => p.x >= -m && p.x <= config.cardW + m && p.y >= -m && p.y <= config.cardH + m;
// 抓着卡的时候记指针的速度（最近几十毫秒的平均），松手时用它判断甩没甩、往哪儿甩
function trackGrab(ev) {
  const g = grab, dtm = (ev.timeStamp - g.lt) / 1000;
  if (dtm > 0.0005) {
    const a = 1 - Math.exp(-dtm / 0.04);
    g.vx += ((ev.clientX - g.px) / dtm - g.vx) * a;
    g.vy += ((ev.clientY - g.py) / dtm - g.vy) * a;
    g.px = ev.clientX; g.py = ev.clientY; g.lt = ev.timeStamp;
  }
  g.x = ev.clientX; g.y = ev.clientY; g.lm = performance.now();
  g.far = Math.max(g.far, Math.hypot(g.x - g.x0, g.y - g.y0));
}
// 松手。没怎么动：算点了一下，卡直接走。拖到回炉口上松手，或者甩得够快：甩出去，方向对着回炉口就进。否则放回桌上。
function endGrab(cancel) {
  const g = grab;
  grab = null;
  setClass(binEl, 'armed', false);
  const c = game.state.card;
  if (!c || c.state !== 'resolved' || !c.held) return;
  if (cancel) { game.hold(false); return; }
  const now = performance.now();
  if (g.far < 7 && now - g.t0 < 450) { game.hold(false); game.skip(); return; }
  const stopped = now - g.lm > 90, vx = stopped ? 0 : g.vx, vy = stopped ? 0 : g.vy, speed = Math.hypot(vx, vy);
  const b = desk.bin, dx = b.x - g.x, dy = b.y - g.y, dist = Math.hypot(dx, dy) || 1;
  const over = dist <= b.r + 16;
  if (!over && speed < Math.max(300, Math.min(view.w, view.h) * 0.6)) { game.hold(false); return; }
  if (over) { tossCard(dx * 5, dy * 5, true, false); return; }
  // 方向和「指针 → 回炉口」的夹角：回炉口本身的张角再加 17° 以内算进，差不多正对着算「正中」
  const ang = Math.acos(Math.max(-1, Math.min(1, (vx * dx + vy * dy) / (speed * dist)))), open = Math.atan2(b.r, dist);
  tossCard(vx, vy, ang <= open + 0.3, ang <= open * 0.8 + 0.06);
}
function bindPointer(cv) {
  cv.addEventListener('pointerdown', e => {
    audio.unlock();
    closeSheets();
    if (e.button > 0) return;
    if (grab && e.pointerId !== grab.id) return;      // 手里抓着卡：别的手指不管，这次抓取还是原来那根手指的
    e.preventDefault();
    const p = toLogical(e.clientX, e.clientY);
    ptr.down = true; ptr.id = e.pointerId; ptr.type = e.pointerType || 'mouse';
    ptr.x = p.x; ptr.y = p.y; ptr.sx = e.clientX; ptr.sy = e.clientY; ptr.inside = onCard(p);
    try { cv.setPointerCapture(e.pointerId); } catch { /* 有的环境不支持 */ }
    const c = game.state.card;
    if (c?.state === 'resolved') {
      // 回炉口放出来以后：按住刮完的卡能把它抓起来。只是点一下的话，和以前一样直接走（见 endGrab）
      if (!grab && onCard(p, 8) && game.hold(true)) {
        const now = performance.now();
        grab = { id: e.pointerId, ox: e.clientX - pose.cx, oy: e.clientY - pose.cy, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, px: e.clientX, py: e.clientY, vx: 0, vy: 0, far: 0, t0: now, lm: now, lt: e.timeStamp };
        setClass(binEl, 'armed', true);
        audio.grab();
        return;
      }
      game.skip();
      return;
    }
    if (canScratch() && onCard(p, 40)) game.scratch(p.x, p.y, p.x, p.y, 'hand');
  });
  cv.addEventListener('pointermove', e => {
    const list = e.getCoalescedEvents?.() ?? [];
    if (grab && e.pointerId === grab.id) {      // 手里抓着卡：只记它往哪儿、多快
      for (const ev of list.length ? list : [e]) trackGrab(ev);
      ptr.sx = e.clientX; ptr.sy = e.clientY;
      return;
    }
    for (const ev of list.length ? list : [e]) {
      const p = toLogical(ev.clientX, ev.clientY);
      const pressing = ptr.down || (game.state.save.hover && (ev.pointerType || 'mouse') === 'mouse');
      if (pressing && canScratch() && (onCard(p, 40) || onCard(ptr, 40))) game.scratch(ptr.x, ptr.y, p.x, p.y, 'hand');
      ptr.x = p.x; ptr.y = p.y;
    }
    ptr.sx = e.clientX; ptr.sy = e.clientY;
    ptr.type = e.pointerType || 'mouse';
    ptr.inside = onCard(ptr);
  });
  const up = e => {
    if (ptr.id >= 0 && e.pointerId !== ptr.id) return;
    ptr.down = false; ptr.id = -1;
    if ((e.pointerType || 'mouse') !== 'mouse') ptr.inside = false;
    if (grab) endGrab(e.type === 'pointercancel');
  };
  cv.addEventListener('pointerup', up);
  cv.addEventListener('pointercancel', up);
  // 松手的消息没收到（切走了窗口、捕获丢了）：把卡放回桌上，不让它一直「抓在手里」
  const drop = () => { if (!grab) return; ptr.down = false; ptr.id = -1; endGrab(true); };
  cv.addEventListener('lostpointercapture', e => { if (grab && e.pointerId === grab.id) drop(); });
  window.addEventListener('blur', drop);
  cv.addEventListener('pointerleave', () => { if (!ptr.down) ptr.inside = false; });
  cv.addEventListener('contextmenu', e => e.preventDefault());
}

// ---------- 界面 ----------
const tierEls = tiers.map((t, i) => {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'tier';
  b.style.setProperty('--ink', t.inkA);
  const img = document.createElement('img');
  img.alt = ''; img.src = iconDataUrl(BADGE[t.rule], 42, t.inkA, t.inkB);
  const odds = span('t-odds', '');
  b.append(img, span('t-name', t.name), odds, span('t-cost', t.cost ? fmt(t.cost) : '免费'));
  b._odds = odds;
  b.title = t.hint;
  b.addEventListener('click', () => { audio.unlock(); pickTier(i); b.blur(); });
  $('tiers').append(b);
  return b;
});
const upEls = {};
for (const [kind, u] of Object.entries(upgrades)) {
  const el = document.createElement('button');
  el.type = 'button'; el.className = 'up ' + u.cur;
  const level = span('u-level', ''), desc = span('u-desc', u.desc), cost = span('u-cost', '');
  el.append(span('u-name', u.name), level, desc, cost);
  el.addEventListener('click', () => { audio.unlock(); buyUpgrade(kind); el.blur(); });
  $('upgrades').append(el);
  upEls[kind] = { el, level, desc, cost };
}
const toggleEls = [];
function makeToggle(parent, key, label, hint, invert = false) {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'toggle';
  const text = document.createElement('span'), small = document.createElement('small');
  text.textContent = label; small.textContent = hint; text.append(small);
  b.append(text);
  b.addEventListener('click', () => { audio.unlock(); game.toggle(key); audio.click(); b.blur(); });
  parent.append(b);
  toggleEls.push({ el: b, key, invert });
  return b;
}
const hoverToggle = makeToggle($('toggles'), 'hover', '免按住', '鼠标移到卡上就刮');
const motorToggle = makeToggle($('toggles'), 'motorOn', '小马达', '替你自动刮');
const tabBtn = { rack: $('tabs').querySelector('[data-sheet="rack"]'), shop: $('tabs').querySelector('[data-sheet="shop"]') };
makeToggle($('setting-list'), 'muted', '声音', '音效和背景音乐', true);
makeToggle($('setting-list'), 'hover', '免按住', '鼠标移到卡上就刮，不用按着');
makeToggle($('setting-list'), 'calm', '减弱闪光和震动', '闪光、震屏和顿帧都调轻，粒子也少一些');

function confirmTwice(btn, action) {
  const label = btn.textContent;
  let armed = 0, timer = 0;
  const disarm = () => { armed = 0; btn.classList.remove('sure'); btn.textContent = label; };
  btn.addEventListener('click', () => {
    audio.unlock();
    clearTimeout(timer);
    if (armed) { disarm(); action(); return; }
    armed = 1; btn.classList.add('sure'); btn.textContent = '再点一次，进度清空';
    timer = setTimeout(disarm, 3000);
  });
}

function bindUi() {
  $('start').addEventListener('click', begin);
  $('goal').addEventListener('click', () => { audio.unlock(); buyGoalNow(); $('goal').blur(); });
  $('mute').addEventListener('click', () => { audio.unlock(); toggleMute(); $('mute').blur(); });
  $('menu').addEventListener('click', () => { audio.unlock(); audio.click(); $('settings').hidden = false; });
  $('close-settings').addEventListener('click', () => { $('settings').hidden = true; });
  $('settings').addEventListener('click', e => { if (e.target === $('settings')) $('settings').hidden = true; });
  $('primary').addEventListener('click', () => { audio.unlock(); primaryAction(); $('primary').blur(); });
  dealerEl.addEventListener('click', () => { audio.unlock(); if (game.state.phase === 'playing') game.toggle('auto'); dealerEl.blur(); });
  coilEl.addEventListener('click', () => { audio.unlock(); fireCoil(); coilEl.blur(); });
  eelEl.addEventListener('click', () => { tapEel(); eelEl.blur(); });
  $('pg-btn').addEventListener('click', () => { pagerTap(); $('pg-btn').blur(); });
  pgLcd.addEventListener('click', () => pagerTap());
  [...pgRe.children].forEach((b, k) => b.addEventListener('click', ev => { ev.stopPropagation(); pagerReply(k); b.blur(); }));
  $('ticker').addEventListener('click', () => { audio.unlock(); audio.tick(2); nextNews(); $('ticker').blur(); });
  $('resume').addEventListener('click', () => { audio.unlock(); game.resume(); });
  confirmTwice($('restart'), () => game.reset());
  confirmTwice($('reset'), () => game.reset());
  for (const b of $('tabs').children) {
    b.addEventListener('click', () => {
      audio.unlock();
      const id = b.dataset.sheet, open = !$(id).classList.contains('open');
      closeSheets();
      if (open) { $(id).classList.add('open'); b.classList.add('on'); }
    });
  }
  window.addEventListener('keydown', e => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const s = game.state;
    if (e.code === 'Space') {
      e.preventDefault();
      audio.unlock();
      if (s.phase === 'ready') { begin(); return; }
      if (s.phase !== 'playing') return;
      if (!s.card) primaryAction();
      else if (s.card.state === 'resolved') { if (!e.repeat) game.skip(); }
      else scratchNextCell();
      return;
    }
    if (e.repeat) return;
    if (/^Digit[1-6]$/.test(e.code)) { audio.unlock(); pickTier(Number(e.code.slice(5)) - 1); }
    else if (e.code === 'KeyM') toggleMute();
    else if (e.code === 'KeyG') { audio.unlock(); buyGoalNow(); }
    else if (e.code === 'KeyZ') { audio.unlock(); fireCoil(); }
    else if (e.code === 'KeyB') { audio.unlock(); if (!grab) tossToBin(); }
    else if (e.code === 'KeyA') { audio.unlock(); if (has('auto') && s.phase === 'playing') game.toggle('auto'); }
    else if (e.code === 'KeyE') tapEel();
    else if (e.code === 'Escape') { $('settings').hidden = true; closeSheets(); }
  });
  window.addEventListener('resize', layout);
  window.addEventListener('orientationchange', layout);
  document.addEventListener('visibilitychange', () => {
    audio.setPaused(document.hidden || hostPaused);
    if (document.hidden) saveNow();
  });
  window.addEventListener('pagehide', saveNow);
}

function updateHud(dt) {
  const s = game.state, sv = s.save, ease = 1 - Math.exp(-dt * 9);
  const toPower = Math.max(0, sv.power - inFlight.power), toSpark = Math.max(0, sv.spark - inFlight.spark);
  shown.power = Math.abs(toPower - shown.power) < 0.6 ? toPower : shown.power + (toPower - shown.power) * ease;
  shown.spark = Math.abs(toSpark - shown.spark) < 0.6 ? toSpark : shown.spark + (toSpark - shown.spark) * ease;
  setText($('power'), fmt(Math.round(shown.power)));
  setText($('spark'), fmt(Math.round(shown.spark)));

  const canGoal = sv.power >= goal.cost && s.phase === 'playing';
  const frac = Math.min(1, Math.max(0, (Math.log10(1 + sv.power) - 1) / (Math.log10(goal.cost) - 1)));   // 进度条按数量级走
  const width = (frac * 100).toFixed(1) + '%';
  const fill = $('goal-fill');
  if (fill._w !== width) { fill._w = width; fill.style.width = width; }
  setText($('goal-text'), canGoal ? (s.goalQueued ? '已排上' : '买下') : fmt(goal.cost));
  setClass($('goal'), 'can', canGoal);
  if (canGoal && !goalSeen) { goalSeen = true; audio.unlockTier(); toast(`电够了，点上面的「${goal.name}」买下最后一张`); }

  tierEls.forEach((el, i) => {
    const can = sv.power >= tiers[i].cost;
    setClass(el, 'sel', i === sv.sel);
    setClass(el, 'poor', !can);
    setText(el._odds, i > sv.reach ? `还差 ${fmt(Math.max(1, tiers[i].cost - sv.power))} 电` : `中奖率 ${Math.round(winChance(tiers[i], sv.lv.luck) * 100)}%`);      // 还没买得起过的那张：写上还差多少
  });

  let anyUp = false;
  const tier = s.card?.index >= 0 ? s.card.tier : tiers[sv.sel];
  for (const [kind, u] of Object.entries(upgrades)) {
    const { el, level, desc, cost } = upEls[kind], lv = sv.lv[kind], price = upgradeCost(kind, lv);
    const can = price != null && sv[u.cur] >= price;
    if (can) anyUp = true;
    setClass(el, 'can', can);
    setClass(el, 'max', price == null);
    setText(cost, price == null ? '已满级' : `${CUR[u.cur]} ${fmt(price)}`);
    if (kind === 'edge') {
      setText(level, `${lv + 1} 级 · ${edgeNames[lv]}`);
      setText(desc, `刮一遍，「${tier.name}」的涂层掉 ${Math.round(scratchStrength(lv, tier.hardness) * 100)}%`);
    } else if (kind === 'size') {
      setText(level, `${lv} 级`);
      setText(desc, `一次刮开的范围更大（现在半径 ${scratchRadius(lv)}）`);
    } else if (kind === 'luck') {
      setText(level, `${lv} 级`);
    } else {
      setText(level, lv ? `${lv} 级` : '还没有');
    }
  }
  setHidden($('shop-dot'), !anyUp);

  for (const t of toggleEls) {
    const on = String(t.invert ? !sv[t.key] : !!sv[t.key]);
    if (t.el._p !== on) { t.el._p = on; t.el.setAttribute('aria-pressed', on); }
  }
  setHidden(motorToggle, sv.lv.motor === 0);
  setHidden($('toggles'), !(has('hover') || sv.lv.motor > 0));

  // 桌上的三样东西：发卡机上是下一张卡和手里的电还够发几张；回炉口上是连进了几张；线圈外圈是充了多少
  const c = s.card;
  if (has('auto')) {
    const i = game.tierOpen(sv.sel) && game.canAfford(sv.sel) ? sv.sel : 0, t = tiers[i], left = t.cost ? Math.floor(sv.power / t.cost) : -1;
    setClass(dealerEl, 'on', !!sv.auto);
    if (dealerEl._i !== i) { dealerEl._i = i; $('dealer-ico').src = tierEls[i].querySelector('img').src; dealerEl.style.setProperty('--ink', t.inkA); }
    setText($('dealer-n'), left < 0 ? '' : left > 99 ? '余99+' : '余' + left);
  }
  if (has('bin')) {
    setClass(binEl, 'ready', !!c && c.state === 'resolved' && !!c.canToss && !grab && s.phase === 'playing');
    if (s.bin.streak < 2) setText($('bin-n'), '');      // 连进数涨上去的那一下等卡飞到了再写（见 binGulp）
  }
  if (has('coil')) {
    const kq = (Math.round(sv.coil * 40) / 40).toFixed(3);
    if (coilEl._k !== kq) { coilEl._k = kq; coilEl.style.setProperty('--k', kq); }
    const off = !!c && c.index < 0;      // 总闸在桌上：线圈用不上，暗着
    setClass(coilEl, 'full', sv.coil >= 1 && !off); setClass(coilEl, 'off', off);
  }
  if (c && c.held && !grab) game.hold(false);      // 没人抓着却还「抓在手里」：放下（不该发生，发生了也不卡住）
  const grabby = !!c && c.state === 'resolved' && !!c.canToss && s.phase === 'playing';
  setClass(canvas, 'grabby', grabby && !grab); setClass(canvas, 'grabbing', !!grab);
  setClass($('mute'), 'off', sv.muted);

  // 连击牌：平时显示连了几张和加成，过载时显示倍数和剩余时间
  const over = s.over.t > 0, comboOn = (over || s.combo.n > 0) && s.phase === 'playing', comboEl = $('combo');
  setHidden(comboEl, !comboOn);
  if (comboOn) {
    setClass(comboEl, 'over', over);
    setText($('combo-n'), over ? '过载' : String(s.combo.n + 1));
    setText($('combo-x'), over ? `奖金 ×${config.overloadMult}` : `+${Math.round((comboMult(s.combo.n) - 1) * 100)}%`);
    const left = Math.max(0, Math.min(1, over ? s.over.t / config.overloadTime : s.combo.t / config.comboWindow)).toFixed(3);
    const bar = $('combo-time');
    if (bar._s !== left) { bar._s = left; bar.style.transform = `scaleX(${left})`; }
  }

  const idle = s.phase === 'playing' && !s.card;
  setHidden($('primary'), !idle);
  if (idle) {
    const i = game.canAfford(sv.sel) ? sv.sel : 0;
    setText($('primary'), `${has('auto') ? '买' : '再来'}一张「${tiers[i].name}」 · ${tiers[i].cost ? fmt(tiers[i].cost) + ' 电' : '免费'}`);
    setStatus(!has('auto') ? (NARROW.matches ? '点按钮，再来一张' : '点按钮或按空格，再来一张') : sv.auto ? '' : '发卡机关着，点按钮买下一张');
  }
}

// ---------- 每一帧 ----------
function cardPose() {
  const c = game.state.card, p = { cx: rest.cx, cy: rest.cy, hw: rest.hw, hh: rest.hh, rot: 0, alpha: 1 };
  if (!c) { p.alpha = 0; return p; }
  const move = isCalm() ? 0 : 1;
  let scale = 1;
  if (c.state === 'enter') {            // 从上面拍下来；发卡机装上以后，从它的出卡口滑出来
    const t = Math.min(1, c.t / config.enterTime), e = 1 - Math.pow(1 - t, 3);
    if (has('auto') && move) {
      const o = desk.dealer;
      p.cx = o.x + (rest.cx - o.x) * e; p.cy = o.y + (rest.cy - o.y) * e;
      scale = 0.14 + 0.86 * e + 0.12 * Math.sin(e * Math.PI);
      p.rot = (1 - e) * (desk.mode === 'col' ? 0.45 : -0.45);
      p.alpha = Math.min(1, t * 4);
    } else {
      scale = 1 + (1 - e) * 0.32 * move;
      p.cy -= (1 - e) * rest.hh * 0.5 * move;
      p.rot = (1 - e) * -0.1 * move;
      p.alpha = Math.min(1, t * 3);
    }
  } else if (c.state === 'exit' && c.tossed && toss) {      // 甩出去的：进了的拐进回炉口、越飞越小；没进的顺着甩的方向飞出去
    const t = Math.min(1, c.t / config.tossTime);
    if (toss.hit) {
      const u = t * t * (3 - 2 * t), v = 1 - u, mx = toss.x + toss.vx * 0.1, my = toss.y + toss.vy * 0.1;
      p.cx = v * v * toss.x + 2 * v * u * mx + u * u * toss.bx;
      p.cy = v * v * toss.y + 2 * v * u * my + u * u * toss.by;
      scale = toss.k * (1 - 0.9 * Math.pow(u, 0.7));
      p.alpha = t < 0.82 ? 1 : Math.max(0, 1 - (t - 0.82) / 0.18);
    } else {
      p.cx = toss.x + toss.vx * c.t; p.cy = toss.y + toss.vy * c.t + 900 * c.t * c.t;
      scale = toss.k * (1 - 0.35 * t);
      p.alpha = Math.max(0, 1 - t * t);
    }
    p.rot = toss.rot + toss.spin * c.t;
  } else if (c.state === 'exit') {      // 中了往计数器那边飞走，没中掉下去，爆表的原地炸开
    const t = Math.min(1, c.t / config.exitTime), e = t * t, r = c.result;
    if (r?.win && r.size >= 3 && move) { scale = 1 + e * 0.25; p.alpha = Math.max(0, 1 - t * 2.4); }
    else if (r?.win) { p.cx -= e * view.w * 0.28 * move; p.cy -= e * view.h * 0.5 * move; p.rot = -e * 0.4 * move; scale = 1 - e * 0.45 * move; p.alpha = 1 - e; }
    else { p.cy += e * view.h * 0.5 * move; p.rot = e * 0.3 * move * (c.data.serial % 2 ? 1 : -1); p.alpha = 1 - e; }
  } else {
    if (move) {
      const since = clock - landAt;     // 落桌时弹一下
      if (since >= 0 && since < 0.6) scale *= 1 - 0.04 * Math.exp(-since * 9) * Math.cos(since * 34);
      if (c.state === 'resolved' && c.result?.win) scale *= 1 + 0.03 * (c.result.size || 1) * Math.exp(-c.t * 5) * Math.sin(c.t * 22);
    }
    if (c.state === 'resolved' && drag.lift > 0.001) {      // 抓在手里：跟着指针走，稍微缩一点像是拎起来了
      p.cx += drag.x; p.cy += drag.y; p.rot = drag.rot;
      scale *= 1 - 0.06 * drag.lift;
    }
  }
  p.hw *= scale; p.hh *= scale;
  return p;
}
function updateTilt(dt, active) {
  if (isCalm() || !game.state.card) { tilt.x = tilt.y = tilt.vx = tilt.vy = 0; return; }
  let tx = Math.sin(visTime * 0.7) * 0.012 / rest.hw, ty = Math.cos(visTime * 0.9) * 0.01 / rest.hh;   // 没人碰的时候轻轻晃
  if (active && ptr.inside && (ptr.type === 'mouse' || ptr.down)) {   // 刮到哪边，哪边往下压
    const gain = ptr.down ? 1 : 0.55;
    tx = (ptr.x / config.cardW * 2 - 1) * 0.05 / rest.hw * gain;
    ty = (ptr.y / config.cardH * 2 - 1) * 0.04 / rest.hh * gain;
  }
  tilt.vx += ((tx - tilt.x) * 170 - tilt.vx * 20) * dt;
  tilt.vy += ((ty - tilt.y) * 170 - tilt.vy * 20) * dt;
  const mx = 0.14 / rest.hw, my = 0.12 / rest.hh;
  tilt.x = Math.max(-mx, Math.min(mx, tilt.x + tilt.vx * dt));
  tilt.y = Math.max(-my, Math.min(my, tilt.y + tilt.vy * dt));
}
function loop(now) {
  requestAnimationFrame(loop);
  const raw = (now - lastNow) / 1000;
  lastNow = now;
  const rdt = Math.min(0.05, Math.max(0, raw));
  if (raw > 0.001 && raw < 1) fps += (1 / raw - fps) * 0.05;
  if (!renderer) return;
  realTime += rdt;
  let dt = rdt;
  if (jz.stop > 0) { jz.stop -= rdt; dt = 0; }      // 顿帧：游戏和粒子都停住，只有震屏和闪光还在走
  visTime += dt;
  if (!hostPaused) {
    if (dt > 0) {
      clock += dt;
      sparkBudget = Math.min(4, sparkBudget + dt * 16);
      game.tick(dt);
      runTimers();
    }
    for (const e of game.drain()) handle(e);
  }
  const s = game.state, c = s.card, d = view.dpr, lv = s.save.lv, calm = isCalm();
  const ease = rate => 1 - Math.exp(-dt * rate);
  const active = c?.state === 'active' && s.phase === 'playing';

  // 画面状态
  fx.flash *= Math.exp(-dt * 3.2);
  fx.dim += (fx.dimTo - fx.dim) * ease(9);
  fx.glow += (glowTarget() - fx.glow) * ease(0.9);
  fx.won += ((s.phase === 'win' ? 1 : 0) - fx.won) * ease(1.4);
  fx.combo += (Math.min(1, s.combo.n / (config.comboMax - 1)) - fx.combo) * ease(3);
  fx.over += ((s.over.t > 0 ? 1 : 0) - fx.over) * ease(4);
  fx.tension += (fx.tensionTo - fx.tension) * ease(6);
  fx.energy *= Math.exp(-dt * 5);
  audio.scratch(fx.scratch, c ? c.tier.hardness : 1);
  audio.setBright(fx.glow);
  audio.setIntensity(s.phase !== 'playing' ? 0.15 : s.over.t > 0 ? 1 : 0.25 + 0.5 * Math.min(1, s.combo.n / (config.comboMax - 1)), s.over.t > 0);
  fx.scratch *= Math.exp(-dt * 14);

  // 打击感：震动、闪光、色差、镜头按真实时间衰减，顿帧时也不停
  jz.trauma = Math.max(0, jz.trauma - juice.shakeDecay * rdt);
  jz.flash *= Math.exp(-rdt * 7);
  jz.aberr *= Math.exp(-rdt * 5);
  jz.zoom *= Math.exp(-rdt * 8);
  for (const w of jz.waves) w.r += (1300 + w.r * 1.6) * dt;
  jz.waves = jz.waves.filter(w => w.r < w.max);
  for (const a of jz.arcs) { a.life -= rdt; if (a.life > 0 && realTime >= a.next) { buildArc(a); a.next = realTime + 0.045; } }
  jz.arcs = jz.arcs.filter(a => a.life > 0);
  if (!calm && c && dt > 0) {
    if (s.over.t > 0 && Math.random() < dt * 5) edgeArcs(1, pick(RAINBOW));           // 过载时卡边不停地跳电弧
    else if (fx.charge > 0 && c.state === 'active' && Math.random() < dt * 2.2) edgeArcs(1, ACID);   // 高压卡偶尔跳一下
  }
  if (popRoll) {
    popRoll.t += rdt;
    const u = Math.min(1, popRoll.t / popRoll.dur);
    setText($('pop'), '+' + fmt(Math.round(popRoll.to * (1 - Math.pow(1 - u, 3)))));
    if (u >= 1) popRoll = null;
  }

  // 背景的霓虹圈：买过第几档卡就亮到第几圈，刚点亮时像灯管一样闪几下
  for (let k = 0; k < 7; k++) {
    const target = k < 6 ? (k <= s.save.top ? 1 : 0) : (s.save.won ? 1 : 0);
    if (flick[k] > 0 && !calm) {
      flick[k] -= rdt;
      lit[k] = Math.sin(realTime * 61 + k * 7) + Math.sin(realTime * 127 + k) > 0.2 ? 1 : 0.1;
    } else {
      flick[k] = 0;
      lit[k] += (target - lit[k]) * (1 - Math.exp(-rdt * 6));
    }
  }

  // 手里抓着卡：卡跟着指针走，横着甩得快就歪一点；松手没甩出去，弹回原位
  if (grab) {
    if (performance.now() - grab.lm > 60) { const k = Math.exp(-rdt * 20); grab.vx *= k; grab.vy *= k; }      // 指针停住了：速度很快归零
    const k = 1 - Math.exp(-rdt * 38);
    drag.x += (grab.x - grab.ox - rest.cx - drag.x) * k;
    drag.y += (grab.y - grab.oy - rest.cy - drag.y) * k;
    drag.rot += (Math.max(-0.3, Math.min(0.3, grab.vx * 0.00022)) - drag.rot) * (1 - Math.exp(-rdt * 12));
    drag.lift += (1 - drag.lift) * (1 - Math.exp(-rdt * 16));
  } else if (drag.lift > 0.001) {
    const k = Math.exp(-rdt * 15);
    drag.x *= k; drag.y *= k; drag.rot *= k; drag.lift *= k;
  }
  // 卡片的位置和倾斜；鼠标在卡上时，按这一帧的倾斜重新算它指着卡面的哪一点
  pose = cardPose();
  updateTilt(dt, active);
  if (ptr.inside && (ptr.type === 'mouse' || ptr.down)) { const p = toLogical(ptr.sx, ptr.sy); ptr.x = p.x; ptr.y = p.y; }
  const px = calm || ptr.type !== 'mouse' ? 0 : (ptr.sx / Math.max(1, view.w) - 0.5) * 2, py = calm || ptr.type !== 'mouse' ? 0 : (ptr.sy / Math.max(1, view.h) - 0.5) * 2;
  par.x += (px - par.x) * (1 - Math.exp(-rdt * 4));
  par.y += (py - par.y) * (1 - Math.exp(-rdt * 4));
  updateHud(dt);
  updateStreet(); updatePager(rdt); updateEel(rdt);
  if (!s.card) flushUnlocks();      // 桌上没卡：新东西不用再等
  updateTips(rdt); updateMark(); updateFling();

  // 震屏：画布里整幅画面挪动，界面也跟着轻轻晃
  const shake = jz.trauma * jz.trauma, amp = juice.shakePx * shake + fx.energy * 1.1 * (calm ? 0.3 : 1), t = realTime;
  const sx = (Math.sin(t * 53.7 + 1.3) * 0.6 + Math.sin(t * 91.3 + 4.1) * 0.4) * amp, sy = (Math.sin(t * 47.1 + 2.9) * 0.6 + Math.sin(t * 83.9 + 0.7) * 0.4) * amp;
  const tf = Math.abs(sx) + Math.abs(sy) > 0.08 ? `translate(${(-sx * 0.6).toFixed(2)}px,${(-sy * 0.6).toFixed(2)}px)` : '';
  if (appEl._tf !== tf) { appEl._tf = tf; appEl.style.transform = tf; }

  const radius = scratchRadius(lv.size), showPick = active && ptr.inside && (ptr.type === 'mouse' || ptr.down);
  setClass(canvas, 'pick', showPick);
  const lostFlicker = c?.state === 'resolved' && c.result && !c.result.win && c.t < 0.28 && !calm && Math.sin(c.t * 95) < 0 ? 0.5 : 1;   // 没中：像断电一样闪两下再暗
  renderer.frame({
    time: visTime, dt, calm, gravity: 1700 * d,
    card: {
      cx: pose.cx * d, cy: pose.cy * d, hw: pose.hw * d, hh: pose.hh * d, rot: pose.rot, alpha: pose.alpha,
      flash: fx.flash * (calm ? 0.4 : 1), dim: fx.dim * lostFlicker, tiltX: tilt.x / d, tiltY: tilt.y / d, charge: fx.charge, tension: fx.tension,
    },
    rest: { cx: rest.cx * d, cy: rest.cy * d, hw: rest.hw * d, hh: rest.hh * d },
    ptr: { x: ptr.x, y: ptr.y, r: radius, show: showPick, down: ptr.down },
    motor: { x: s.motor.x, y: s.motor.y, r: radius * 1.5, show: active && lv.motor > 0 && s.save.motorOn },
    stage: { lit, glow: fx.glow, combo: fx.combo, overload: fx.over, won: fx.won, energy: fx.energy, parX: par.x, parY: par.y },
    post: {
      shakeX: sx * d, shakeY: sy * d, rot: Math.sin(t * 39.7 + 5.1) * 0.014 * shake, zoom: 1 + jz.zoom,
      aberr: 0.12 + jz.aberr + fx.over * 0.3 * (calm ? 0.3 : 1), bloom: juice.bloom * (1 + 0.25 * fx.over), saturation: 1.06, vignette: 0.55,
      flash: [jz.flashCol[0], jz.flashCol[1], jz.flashCol[2], jz.flash], scanline: 0.05, grain: 0.035,
      waves: jz.waves.map(w => ({ x: w.x * d, y: w.y * d, r: w.r * d, push: w.push * d * (1 - w.r / w.max) })),
    },
    arcs: jz.arcs.map(a => ({ pts: a.pts, col: a.col, a: Math.min(1, a.life / a.span * 1.6), w: a.w * d })),
  });
  if (!firstFrameSent) {
    firstFrameSent = true;
    sdkCall(sdk => { sdk?.lifecycle?.firstFrameReady?.(); sdk?.lifecycle?.ready?.(); });
  }
}

// ---------- 剧情和小组件：寻呼机、霓虹街、电鳗缸（文字在 story.js） ----------
// 一行放不下的字（寻呼机的屏、走字屏）：先停一下让人看开头，再滚到结尾。返回滚一遍要几秒（放得下返回 0）
function runMarquee(el, box, speed = 42) {
  el.classList.remove('run');
  if (BUBBLE.matches && el === pgText) return 0;      // 竖着拿的手机：消息在气泡里折行，不用滚
  const over = el.scrollWidth - box.clientWidth;
  if (over <= 2) return 0;
  const dur = over / (reduced ? speed * 0.6 : speed) / 0.72;      // 滚的那段占一遍的 72%，前后各停 14%
  el.style.setProperty('--to', -(over + 4) + 'px');
  el.style.setProperty('--dur', dur.toFixed(2) + 's');
  void el.offsetWidth;
  el.classList.add('run');
  return dur;
}

// 寻呼机：屏上是最早那条没看的消息；回了话，先显示一来一回；没有新消息时点它往前翻；都没有时显示霓虹街亮了几盏灯
const pgLcd = $('pg-lcd'), pgFrom = $('pg-from'), pgText = $('pg-text'), pgN = $('pg-n'), pgRe = $('pg-re'), pgScroll = pgLcd.querySelector('.scroll');
const pg = { key: '', view: null, shownAt: 0, live: 0, arrived: -99, wake: -99, hist: -1, histAt: 0, say: [], sayUntil: 0 };
const who = by => people[by] || people.aman;
function msgText(id) {      // 往前翻的时候，回过的消息后面带上那一来一回
  const b = BEAT[id], k = game.state.save.re[id];
  return k == null ? b.text : `${b.text}（你：${b.re[k][0]}　${who(b.by).name}：${b.re[k][1]}）`;
}
function pagerView() {
  const sv = game.state.save;
  if (pg.say.length) return { mode: 'say', by: pg.say[0].by, text: pg.say[0].text };
  if (sv.read < sv.msgs.length) { const id = sv.msgs[sv.read], b = BEAT[id]; return { mode: 'new', id, by: b.by, text: b.text, re: b.re && sv.re[id] == null ? b.re : null }; }
  if (pg.hist >= 0 && pg.hist < sv.msgs.length) { const id = sv.msgs[pg.hist], b = BEAT[id]; return { mode: 'hist', id, by: b.by, text: msgText(id), idx: pg.hist, re: b.re && sv.re[id] == null ? b.re : null }; }      // 往前翻到没回过的：回复按钮还在
  return { mode: 'idle', by: null, text: sv.won ? '全线通电' : `已亮 ${stLit.lit}/${stLit.all} 盏灯` };
}
function updatePager(dt) {
  if (!has('pager') || pagerEl.hidden) return;
  const sv = game.state.save;
  if (game.state.phase === 'playing' && !hostPaused && $('settings').hidden) pg.live += dt;
  if (pg.say.length && clock >= pg.sayUntil) { pg.say.shift(); if (pg.say.length) pg.sayUntil = clock + pg.say[0].secs; }
  if (pg.hist >= 0 && clock - pg.histAt > 10) pg.hist = -1;
  let v = pagerView();
  // 后面还有没看的：这一条在屏上待够了就自己翻过去（最新那条留着，等人来点）
  if (v.mode === 'new' && sv.msgs.length - sv.read >= 2 && pg.view?.id === v.id && pg.live - pg.shownAt > 16) { game.readMsg(); v = pagerView(); }
  const key = v.mode + '|' + (v.id || '') + '|' + v.text + '|' + (v.re ? 1 : 0);
  if (key !== pg.key) {
    if (v.id !== pg.view?.id || v.mode !== pg.view?.mode) pg.shownAt = pg.live;
    pg.key = key; pg.view = v;
    const p = v.by ? who(v.by) : null;
    pgFrom.textContent = p ? p.name : '霓虹街';
    pgLcd.style.setProperty('--c', p ? p.col : '#b8ff3c');
    pgText.textContent = v.text;
    setHidden(pgRe, !v.re);
    if (v.re) v.re.forEach((r, i) => { pgRe.children[i].textContent = r[0]; });
    runMarquee(pgText, pgScroll);
  }
  const unread = sv.msgs.length - sv.read;
  setText(pgN, v.mode === 'hist' ? `${v.idx + 1}/${sv.msgs.length}` : unread > 0 ? String(unread) : '');
  setClass(pagerEl, 'unread', unread > 0);
  setClass(pagerEl, 'idle', v.mode === 'idle');
  setClass(pagerEl, 'hist', v.mode === 'hist');
  // 竖着拿的手机：消息刚到、刚点过、正在一来一回的时候，顶栏下面弹出气泡
  setClass(pagerEl, 'awake', v.mode !== 'idle' && (v.mode === 'say' || clock - pg.arrived < 6 || clock - pg.wake < 9));
}
// 点寻呼机：有没看的，这条算看过了（手机上气泡收着的话先打开）；没有的话往前翻一条，翻到头回到平时
function pagerTap() {
  const sv = game.state.save;
  if (!has('pager') || game.state.phase === 'ready') return false;
  audio.unlock();
  unFresh('dk:pager');
  if (tip?.at === 'pager') closeTip();
  if (BUBBLE.matches && !pagerEl._c_awake && pg.view?.mode !== 'idle') { pg.wake = clock; audio.click(); return true; }
  pg.wake = clock;
  if (pg.say.length) { pg.say.length = 0; return true; }
  if (sv.read < sv.msgs.length) { game.readMsg(); audio.click(); saveSoon(); return true; }
  if (!sv.msgs.length) { toast('还没有消息'); return false; }
  pg.hist = pg.hist < 0 ? sv.msgs.length - 1 : pg.hist - 1;
  pg.histAt = clock;
  audio.click();
  return true;
}
function pagerReply(k) {
  const v = pg.view;
  if (!v?.re || !v.id) return false;
  audio.unlock();
  unFresh('dk:pager');
  if (tip?.at === 'pager') closeTip();
  return game.reply(v.id, k);
}
function onMsg() {
  pg.arrived = clock; pg.hist = -1;
  audio.pager();
  if (!isCalm()) replay(pagerEl, 'buzz');
  sdkCall(sdk => sdk?.device?.vibrate?.('light'));
  saveSoon();
}
function onReply(e) {
  const b = BEAT[e.id], [mine, theirs] = b.re[e.k];
  pg.say = [{ by: 'me', text: mine, secs: 1.5 }, { by: b.by, text: theirs, secs: Math.max(4, theirs.length * 0.25) }];
  pg.sayUntil = clock + 1.5;
  pg.wake = clock;
  audio.click();
  saveSoon();
}

// 霓虹街：每栋楼一个按钮，招牌是那种卡的图标，窗户按一共赢过的电（数量级）一扇扇亮
const blocksEl = $('blocks'), tkText = $('tk-text'), tkBox = $('ticker').querySelector('.tk'), sayEl = $('street-say');
const hash2 = (a, b) => { const x = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return x - Math.floor(x); };
const blds = STREET.map((b, i) => {
  const el = document.createElement('button');
  el.type = 'button'; el.className = 'bld'; el.title = b.name;
  el.setAttribute('aria-label', b.name);
  el.style.setProperty('--h', b.h); el.style.setProperty('--cols', b.cols);
  if (b.sign >= 0) {
    const t = b.sign < tiers.length ? tiers[b.sign] : goal, img = document.createElement('img');
    img.className = 'sign'; img.alt = ''; img.src = iconDataUrl(BADGE[t.rule], 20, t.inkA, t.inkB);
    el.style.setProperty('--ink', t.inkA);
    el.append(img);
  }
  const wins = span('wins', '');
  const ws = Array.from({ length: b.win }, () => wins.appendChild(document.createElement('i')));
  el.append(wins);
  el.addEventListener('click', () => { streetTap(i); el.blur(); });
  blocksEl.append(el);
  return { el, ws, th: ws.map((_, j) => (b.always ? -1 : 0.04 + 0.9 * hash2(i + 1, j + 1))), line: 0, lit: -1, sign: false, ink: b.sign >= 0 ? (b.sign < tiers.length ? tiers[b.sign] : goal).inkA : '#2ee6ff' };
});
let stLit = { lit: 0, all: 0 }, stAt = -1, sayUntil = 0;
const tk = { i: -1, until: 0 };
// 灰盒电力的车：通关以前，霓虹街出来以后时不时开过去一趟
const van = document.createElement('button');
van.type = 'button'; van.className = 'van'; van.title = '灰盒电力的车'; van.setAttribute('aria-label', '灰盒电力的车');
van.innerHTML = '<svg viewBox="0 0 32 15" aria-hidden="true"><defs><linearGradient id="van-beam" x1="0" x2="1"><stop offset="0" stop-color="#fff3b0" stop-opacity="0.75"/><stop offset="1" stop-color="#fff3b0" stop-opacity="0"/></linearGradient></defs><path d="M27 6.5 L42 3 L42 13 L27 10.5Z" fill="url(#van-beam)"/><path d="M2 3.5Q2 2 3.5 2H18L24 6.5H26.5Q28 6.5 28 8V11.5H2Z" fill="#5d5873" stroke="#8f8ab0" stroke-width="0.8"/><path d="M18.6 3.3L22.6 6.5H17.6V3.3Z" fill="#1b1830"/><rect x="5" y="4" width="9" height="2.6" rx="0.6" fill="#1b1830"/><rect x="26.4" y="7.6" width="1.6" height="1.6" fill="#fff3b0"/><rect x="2" y="7" width="12" height="1.4" fill="#8f8ab0"/><circle cx="8" cy="12" r="2.4" fill="#0c0a1a" stroke="#8f8ab0" stroke-width="0.8"/><circle cx="22" cy="12" r="2.4" fill="#0c0a1a" stroke="#8f8ab0" stroke-width="0.8"/></svg>';
blocksEl.append(van);
const vanSt = { next: 18, line: 0 };
van.addEventListener('animationend', () => van.classList.remove('drive'));
van.addEventListener('click', ev => { ev.stopPropagation(); vanTap(); van.blur(); });
function vanTap() {
  if (!van.classList.contains('drive')) return '';
  audio.unlock(); audio.tick(-6);
  return streetSay(vanLines[vanSt.line++ % vanLines.length], '#8f8ab0', van);
}
function updateStreet() {
  const sv = game.state.save, vis = has('street') && !streetEl.hidden;
  if (vis && !sayEl.hidden && clock > sayUntil) sayEl.hidden = true;
  if (vis && clock >= tk.until) nextNews();
  if (vis && !sv.won && !reduced && game.state.phase === 'playing' && !hostPaused) {
    vanSt.next -= clock - (vanSt.at ?? clock); vanSt.at = clock;
    if (vanSt.next <= 0 && !van.classList.contains('drive')) {
      vanSt.next = rand(40, 75);
      van.style.setProperty('--to', blocksEl.clientWidth + 8 + 'px');
      van.style.setProperty('--dur', (blocksEl.clientWidth / 26).toFixed(1) + 's');
      replay(van, 'drive');
    }
  } else { vanSt.at = clock; if (sv.won && van.classList.contains('drive')) van.classList.remove('drive'); }      // 通关了：灰盒的车开走，不再来
  if (stAt >= 0 && clock - stAt < 0.3) return;
  stAt = clock;
  const f = sv.won ? 1 : Math.min(0.97, Math.log10(1 + sv.totalPower) / Math.log10(goal.cost));
  let lit = 0, all = 0;
  blds.forEach((d, i) => {
    const b = STREET[i], signOn = b.sign >= 0 && (sv.won || (b.sign < tiers.length && sv.top >= b.sign));      // 通关以后整条街的招牌都亮
    if (b.sign >= 0) { all++; if (signOn) lit++; }
    let n = 0;
    d.ws.forEach((w, j) => { const on = b.onlyWon ? sv.won : d.th[j] <= f; all++; if (on) { lit++; n++; } if (vis) setClass(w, 'on', on); });
    if (vis) {
      if (signOn && !d.sign && d.lit >= 0) replay(d.el, 'flick');      // 招牌刚亮：像灯管一样闪几下
      setClass(d.el, 'lit', signOn || (b.sign < 0 && n > 0));
    }
    d.sign = signOn; d.lit = n;
  });
  stLit = { lit, all };
}
// 点一栋楼：亮着的话冒一句它在干嘛（轮着说），黑着的说一句还黑着
function streetTap(i) {
  const d = blds[i], b = STREET[i];
  if (!has('street') || streetEl.hidden) return '';
  audio.unlock();
  const on = d.sign || d.lit > 0;
  audio.tick(on ? 4 : -4);
  unFresh('dk:street');
  if (tip?.at === 'street') closeTip();
  return streetSay(on ? b.lines[d.line++ % b.lines.length] : b.dark || streetDark, d.ink, d.el);
}
// 街上冒一句话：气泡摆在那栋楼（那辆车）的正上方，不出霓虹街的框
function streetSay(text, ink, el) {
  sayEl.textContent = text;
  sayEl.style.setProperty('--ink', ink);
  sayEl.hidden = false;
  const sr = streetEl.getBoundingClientRect(), r = el.getBoundingClientRect(), w = sayEl.offsetWidth;
  sayEl.style.left = Math.max(w / 2 + 6, Math.min(sr.width - w / 2 - 6, r.left + r.width / 2 - sr.left)).toFixed(1) + 'px';
  replay(sayEl, 'pop');
  sayUntil = clock + Math.max(3.8, text.length * 0.2);
  return text;
}
// 走字屏换下一条：条件满足的那几条轮着放
function nextNews() {
  const sv = game.state.save, list = NEWS.filter(n => n.when(sv));
  if (!list.length) return;
  tk.i = (tk.i + 1) % list.length;
  tkText.textContent = list[tk.i].text.replace('{cards}', fmt(sv.cards)).replace('{best}', fmt(sv.best)).replace('{lit}', stLit.lit).replace('{all}', stLit.all).replace('{binned}', fmt(sv.binned)).replace('{zaps}', fmt(sv.zaps));
  const dur = runMarquee(tkText, tkBox, 48);
  tk.until = clock + (dur > 0 ? dur : 5.5);
}

// 电鳗缸：小电一直往前游，方向按两道正弦叠出来的转速慢慢变，快到缸壁就提前往中间拐；转速有上限，转弯半径不小于约 13（身子不会卷成一团）。
// 身子是一串点，后面的一节一节跟着头走，画的时候加一道从头传到尾的波
const eelBody = $('eel-body'), eelFin = $('eel-fin'), eelEye = $('eel-eye'), eelSay = $('eel-say'), eelCd = $('eel-cd');
const EEL_N = 13, EEL_SEG = 3.7;
const eel = { pts: Array.from({ length: EEL_N }, (_, i) => [56 - i * EEL_SEG, 33]), dir: Math.PI, ph1: rand(0, 6.28), ph2: rand(0, 6.28), side: 1, t: 0, excite: 0, happy: 0, sad: 0, idle: 0, asleep: false };
const wrapAng = a => Math.atan2(Math.sin(a), Math.cos(a));
function eelSees() { eel.idle = 0; eel.asleep = false; eel.excite = Math.min(1, eel.excite + 0.06); }      // 有人亲手刮：醒着，游得欢一点
function eelCheers(size) {      // 中奖往上一蹿；爆表的话隔着玻璃放一道电
  if (!has('eel') || eelEl.hidden) return;
  eel.happy = [0.6, 0.8, 1.1][size - 1] || 0.6; eel.idle = 0; eel.asleep = false;
  if (size >= 3) { replay(eelEl, 'zap'); addArc(desk.eel.x, desk.eel.y, pose.cx + rand(-0.3, 0.3) * pose.hw, pose.cy - pose.hh * 0.6, CYAN, { w: 2.2, life: 0.4, jag: 0.3 }); }
}
// 一串点 → 平滑的线（每两个点的中点之间用二次曲线连）
const smoothPath = pts => {
  let d = `M${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  for (let i = 1; i < pts.length - 1; i++) d += `Q${pts[i][0].toFixed(1)} ${pts[i][1].toFixed(1)} ${((pts[i][0] + pts[i + 1][0]) / 2).toFixed(1)} ${((pts[i][1] + pts[i + 1][1]) / 2).toFixed(1)}`;
  const l = pts[pts.length - 1];
  return d + `L${l[0].toFixed(1)} ${l[1].toFixed(1)}`;
};
function updateEel(dt) {
  if (!has('eel') || eelEl.hidden) return;
  const s = game.state, e = s.eel, calm = isCalm(), over = s.over.t > 0;
  dt = Math.min(dt, 0.05);
  if (s.phase === 'playing' && !hostPaused) { eel.t += dt; eel.idle += dt; }
  if (eel.idle > config.eelSleep) eel.asleep = true;
  eel.excite = Math.max(0, eel.excite - dt * 0.7);
  eel.happy = Math.max(0, eel.happy - dt); eel.sad = Math.max(0, eel.sad - dt);
  const h = eel.pts[0], ex = eel.excite;
  const sp = (eel.asleep ? 4 : 11 + 20 * ex + (over ? 20 : 0) + (eel.happy > 0 ? 30 : 0)) * (calm ? 0.6 : 1);
  const maxW = eel.asleep ? 0.5 : 1.0 + 0.8 * ex + (over ? 0.6 : 0) + (eel.happy > 0 ? 1.2 : 0);
  let w = (eel.asleep ? 0.25 : 0.55 + 0.3 * ex) * Math.sin(eel.t * 0.9 + eel.ph1) + 0.35 * Math.sin(eel.t * 2.3 + eel.ph2);
  // 睡着了贴着缸底慢慢来回；中奖往水面蹿；没中往下沉
  let pull = null;
  if (eel.asleep) { if ((eel.side > 0 && h[0] > 60) || (eel.side < 0 && h[0] < 18)) eel.side *= -1; pull = [eel.side > 0 ? 66 : 12, 49]; }
  else if (eel.happy > 0) pull = [h[0] + Math.cos(eel.dir) * 10, 19];
  else if (eel.sad > 0) pull = [h[0] + Math.cos(eel.dir) * 10, 48];
  if (pull) w += 2.2 * wrapAng(Math.atan2(pull[1] - h[1], pull[0] - h[0]) - eel.dir);
  const ax = h[0] + Math.cos(eel.dir) * 9, ay = h[1] + Math.sin(eel.dir) * 9;
  if (ax < 11 || ax > 67 || ay < 15 || ay > 51) w += 3 * (Math.sign(wrapAng(Math.atan2(33 - h[1], 39 - h[0]) - eel.dir)) || 1);
  eel.dir = wrapAng(eel.dir + Math.max(-maxW, Math.min(maxW, w)) * dt);
  h[0] = Math.max(6, Math.min(72, h[0] + Math.cos(eel.dir) * sp * dt)); h[1] = Math.max(11, Math.min(54, h[1] + Math.sin(eel.dir) * sp * dt));
  for (let i = 1; i < EEL_N; i++) { const a = eel.pts[i - 1], b = eel.pts[i], ex = b[0] - a[0], ey = b[1] - a[1], l = Math.hypot(ex, ey) || 1; b[0] = a[0] + ex / l * EEL_SEG; b[1] = a[1] + ey / l * EEL_SEG; }
  // 画：每一节往身子的侧面偏一点，偏多少是一道从头传到尾的正弦波，越往尾巴越大
  const amp = (eel.asleep ? 0.5 : 1.3 + 1.2 * eel.excite) * (calm ? 0.6 : 1), ph = eel.t * (eel.asleep ? 2.5 : 7 + 6 * eel.excite);
  const wavy = eel.pts.map((p, i) => {
    const a = eel.pts[Math.max(0, i - 1)], b = eel.pts[Math.min(EEL_N - 1, i + 1)], tx = a[0] - b[0], ty = a[1] - b[1], tl = Math.hypot(tx, ty) || 1;
    const off = amp * (i / (EEL_N - 1)) * Math.sin(ph - i * 0.75);
    return [p[0] - ty / tl * off, p[1] + tx / tl * off];
  });
  eelBody.setAttribute('d', smoothPath(wavy));
  // 背鳍：沿着身子中段，往背那一侧偏 2.6
  const fin = wavy.slice(2, EEL_N - 2).map((p, k) => { const i = k + 2, a = wavy[i - 1], b = wavy[i + 1], tx = a[0] - b[0], ty = a[1] - b[1], tl = Math.hypot(tx, ty) || 1, up = tx >= 0 ? 1 : -1; return [p[0] + ty / tl * 2.6 * up, p[1] - tx / tl * 2.6 * up]; });
  eelFin.setAttribute('d', smoothPath(fin));
  const n = wavy[1], fx = wavy[0][0] - n[0], fy = wavy[0][1] - n[1], fl = Math.hypot(fx, fy) || 1, up = fx >= 0 ? 1 : -1;
  eelEye.setAttribute('cx', (wavy[0][0] - fx / fl * 0.3 + fy / fl * 1.2 * up).toFixed(1));
  eelEye.setAttribute('cy', (wavy[0][1] - fy / fl * 0.3 - fx / fl * 1.2 * up).toFixed(1));
  eelEye.setAttribute('ry', eel.asleep ? '0.35' : e.mad > 0 ? '0.8' : '1.3');
  setClass(eelEl, 'ready', e.cd <= 0 && e.mad <= 0 && !eel.asleep); setClass(eelEl, 'asleep', eel.asleep); setClass(eelEl, 'mad', e.mad > 0); setClass(eelEl, 'joy', over && !calm && e.mad <= 0);      // 生气的时候不变彩虹，红着
  const kq = (e.cd > 0 ? 1 - e.cd / config.eelRest : 1).toFixed(2);
  if (eelCd._k !== kq) { eelCd._k = kq; eelCd.style.setProperty('--k', kq); }
  setText(eelSay, e.mad > 0 ? '哼' : eel.asleep ? 'Zz' : '');
}
function tapEel() {
  if (!has('eel') || game.state.phase !== 'playing' || hostPaused || !$('settings').hidden) return false;
  audio.unlock();
  if (eel.asleep) eel.happy = 0.3;
  eel.idle = 0; eel.asleep = false;
  unFresh('dk:eel');
  if (tip?.at === 'eel') closeTip();
  return game.tapEel().ok;
}
// 小电放电：缸里一亮，火花从缸里飞去计数器
function onEelZap(e) {
  const b = desk.eel, d = view.dpr, gr = grain();
  replay(eelEl, 'zap');
  audio.eelZap();
  eel.happy = 0.5; eel.excite = 1;
  inFlight.spark += e.spark;
  after(0.55, () => { inFlight.spark = Math.max(0, inFlight.spark - e.spark); replay($('res-spark'), 'pulse'); });
  for (let i = 0, n = amount(Math.min(8, 3 + e.spark / 4)); i < n; i++) {
    const a = rand(0, 6.28), sp = rand(40, 140) * d;
    renderer.spawn(2, b.x * d, b.y * d, Math.cos(a) * sp, Math.sin(a) * sp, rand(0.45, 0.7), rand(5, 8) * gr, [...CYAN, 0.95], dest.spark[0], dest.spark[1]);
  }
  addArc(b.x, b.y - desk.ds * 0.3, dest.spark[0] / d, dest.spark[1] / d, CYAN, { w: 2, life: 0.35, jag: 0.25 });
  floatText(`+${fmt(e.spark)} 火花`, b.x, b.y - desk.ds / 2 - 2, 'hint');
  flashScreen(0.08, CYAN);
  saveSoon();
}
// 重新开始、读档以后：三样小组件回到平时
function resetWidgets() {
  pg.say.length = 0; pg.hist = -1; pg.key = ''; pg.view = null; pg.arrived = pg.wake = -99;
  sayEl.hidden = true; tk.i = -1; tk.until = 0; stAt = -1;
  van.classList.remove('drive'); vanSt.next = 18; vanSt.at = undefined;
  Object.assign(eel, { asleep: false, idle: 0, happy: 0, sad: 0, excite: 0 });
}

// ---------- 给验收工具用的接口 ----------
const phaseNow = () => (booted ? game.state.phase : 'loading');
function tierIndex(v) {
  if (typeof v === 'number') return v | 0;
  const i = tiers.findIndex(t => t.id === v);
  return i < 0 ? 0 : i;
}
window.__omGame = {
  getState() {
    const s = game.state, c = s.card;
    return {
      selfId: 'p1',
      players: { p1: { connected: true, x: Math.round(ptr.x), z: Math.round(ptr.y) } },   // 刮片在卡面上的位置
      phase: phaseNow(),
      result: s.phase === 'win' ? 'win' : null,
      summary: s.phase === 'win' ? { cards: s.save.cards, seconds: Math.round(s.save.time), best: s.save.best } : null,
      power: s.save.power, spark: s.save.spark, totalPower: s.save.totalPower, cards: s.save.cards, wins: s.save.wins,
      levels: { ...s.save.lv }, selected: tiers[s.save.sel].id, combo: s.combo.n, overload: s.over.t > 0, top: s.save.top, won: s.save.won,
      unlocked: unlocks.filter(u => has(u.id)).map(u => u.id), reach: s.save.reach, tip: tip ? tip.name : null, tipsWaiting: tipQ.length + pending.length,
      auto: !!s.save.auto, coil: Math.round(s.save.coil * 1000) / 1000, zaps: s.save.zaps, binned: s.save.binned, binStreak: s.bin.streak, held: !!grab,
      desk: { mode: desk.mode, dealer: has('auto') ? [Math.round(desk.dealer.x), Math.round(desk.dealer.y)] : null, bin: has('bin') ? [Math.round(desk.bin.x), Math.round(desk.bin.y), Math.round(desk.bin.r)] : null, coil: has('coil') ? [Math.round(desk.coil.x), Math.round(desk.coil.y)] : null, eel: has('eel') ? [Math.round(desk.eel.x), Math.round(desk.eel.y)] : null },
      pager: has('pager') ? { msgs: s.save.msgs.length, read: s.save.read, unread: s.save.msgs.length - s.save.read, beat: s.save.beat, last: s.save.msgs[s.save.msgs.length - 1] ?? null, mode: pg.view?.mode ?? null, id: pg.view?.id ?? null, from: pg.view?.by ?? null, text: pg.view?.text ?? '', re: !!pg.view?.re, replied: { ...s.save.re }, awake: !!pagerEl._c_awake } : null,
      street: has('street') ? { lit: stLit.lit, all: stLit.all, signs: blds.filter(d => d.sign).length, say: sayEl.hidden ? '' : sayEl.textContent, news: tkText.textContent, van: van.classList.contains('drive') } : null,
      eel: has('eel') ? { rest: Math.round(s.eel.cd * 10) / 10, mad: Math.round(s.eel.mad * 10) / 10, gifts: s.save.eelGifts, asleep: eel.asleep } : null,
      card: c ? { tier: c.tier.id, state: c.state, opened: c.board.openCount, cells: c.data.cells.length, serial: c.data.serial, charged: c.data.charged } : null,
      cardRect: { x: Math.round(rest.cx - rest.hw), y: Math.round(rest.cy - rest.hh), w: Math.round(rest.hw * 2), h: Math.round(rest.hh * 2) },
      renderer: renderer?.kind ?? 'none',
    };
  },
  getStats() {
    const st = renderer?.stats() ?? { drawCalls: 0, triangles: 0, particles: 0 };
    return { fps: Math.round(fps), drawCalls: st.drawCalls, triangles: st.triangles, entities: st.particles + (game.state.card ? game.state.card.data.cells.length : 0), tick: game.state.tick };
  },
  sendAction(a) {
    if (!a || typeof a !== 'object') return false;
    const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    switch (a.type) {
      case 'start': return begin();
      case 'select': case 'buy': return pickTier(tierIndex(a.tier));
      case 'scratch': {
        const x = num(a.x), y = num(a.y);
        if (x == null || y == null || !canScratch()) return false;
        return game.scratch(x, y, num(a.x2) ?? x, num(a.y2) ?? y, 'hand') > 0;
      }
      case 'scratchCell': return canScratch() && game.scratchCell(num(a.cell) ?? 0);
      case 'scratchNext': return canScratch() && scratchNextCell();
      case 'scratchAll': {
        if (!canScratch()) return false;
        const c = game.state.card;
        for (let k = 0; k < c.data.cells.length; k++) game.scratchCell(k);
        return true;
      }
      case 'skip': return game.skip();
      case 'closeTip': if (!tip) return false; closeTip(); return true;      // 试玩脚本用：关掉现在这张提示卡
      case 'zap': return fireCoil();
      case 'toss': return !grab && tossToBin(a.hit !== false, a.clean === true);      // 不经过手势，直接送进（或送偏）回炉口
      case 'pager': return pagerTap();
      case 'reply': return pagerReply(num(a.k) ?? 0);
      case 'eel': return tapEel();
      case 'street': return has('street') && !!streetTap(Math.max(0, Math.min(STREET.length - 1, num(a.i) ?? 0)));
      case 'news': if (!has('street')) return false; nextNews(); return true;
      case 'van': if (!has('street') || game.state.save.won) return false; vanSt.next = 0; return true;      // 叫车马上开过来一趟
      case 'upgrade': return buyUpgrade(String(a.kind));
      case 'toggle': return game.toggle(String(a.key));
      case 'buyGoal': return buyGoalNow();
      case 'resume': return game.resume();
      case 'restart': return game.reset();
      case 'unlockAll': { game.unlockAll(); const c = game.state.card; if (c) c.canToss = c.index >= 0; clearTips(); applyUnlocks(true); layout(); return true; }      // 试玩脚本用：跳过逐步解锁（桌上这张卡也算能甩）
      default: return false;
    }
  },
  runSelfTests() {
    const out = runLogicTests();
    const st = renderer?.stats();
    out.renderer_running = {
      pass: !!renderer && st.frames > 0 && st.errors === 0 && canvas.width > 0 && canvas.height > 0,
      detail: renderer ? `${renderer.kind}，已画 ${st.frames} 帧，画布 ${canvas.width}×${canvas.height}` : '没有渲染器',
    };
    const s = game.state;
    out.live_state_valid = {
      pass: saveIsFinite(s.save) && PHASES.includes(phaseNow()) && (!s.card || s.card.board.openCount <= s.card.data.cells.length),
      detail: `阶段 ${phaseNow()}，电 ${s.save.power}，火花 ${s.save.spark}`,
    };
    return out;
  },
};

// ---------- 启动 ----------
async function boot() {
  $('boot-hint')?.remove();      // 脚本已经跑起来了，不需要「打不开」的提示
  applyCalm();
  bindPointer(canvas);
  bindUi();
  initSdk();
  hydrate();
  await initRenderer();
  markSeen();
  booted = true;
  $('start').disabled = false;
  setText($('start'), '开始刮');
  refreshTitle();
  layout();
  requestAnimationFrame(t => { lastNow = t; layout(); requestAnimationFrame(loop); });
}
boot();
