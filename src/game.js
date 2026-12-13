// 刮出火花 · 游戏核心：资源、买卡、刮开、结算、连击和过载、高压卡、小马达、回炉口、放电线圈、电鳗缸、逐步解锁、剧情消息、通关。
// 不碰 DOM。画面和声音由 main.js 读取这里发出的事件来表现。
import { config, tiers, goal, upgrades, unlocks, upGate, unlockGap } from './config.js';
import { makeRng, generateCard, createBoard, stampBoard, upgradeCost, scratchStrength, scratchRadius, comboMult, winSize } from './rules.js';
import { beats, sides, storyGap } from './story.js';

export const SAVE_VERSION = 2;
const TOGGLES = ['motorOn', 'auto', 'hover', 'muted', 'calm'];
const UNLOCK = Object.fromEntries(unlocks.map(u => [u.id, u]));
const HINTS = ['scratch', 'rack', 'edge', 'bin', 'coil', 'dealer'];      // 界面上只说一次的那几句引导，说过了记在存档里
const OLD_HINTS = ['scratch', 'rack', 'edge'];      // 有解锁记录之前就有的那三句：老存档读进来算说过了
const BEAT = Object.assign(Object.create(null), Object.fromEntries([...beats, ...sides].map(b => [b.id, b])));      // 没有原型：坏存档里的 'constructor' 查不到东西
const MAIN_AT = Object.assign(Object.create(null), Object.fromEntries(beats.map((b, i) => [b.id, i])));      // 主线第几条
const FLAGS = ['over', 'big', 'pity', 'bin8', 'goal', 'mad'];      // 剧情用的一次性的事（见 story.js 开头）

export function defaultSave() {
  return {
    v: SAVE_VERSION,
    power: config.startPower, spark: 0, totalPower: 0, cards: 0, wins: 0, best: 0,
    charged: 0,                   // 见过多少张高压卡
    binned: 0, zaps: 0,           // 甩进回炉口多少张，线圈放过几次电
    binAt: -1,                    // 回炉口是刮完第几张卡的时候放出来的（-1：没记，按表上的张数算）
    coil: 0,                      // 放电线圈充了多少（0–1）
    top: 0,                       // 买过的最贵的卡（决定背景亮几圈霓虹）
    lv: { edge: 0, size: 0, luck: 0, motor: 0 },
    motorOn: true, auto: true, hover: false, muted: false, calm: false,
    sel: 0, streak: tiers.map(() => 0),
    won: false, time: 0, serial: 0,
    un: {},                       // 逐步解锁：哪些功能已经放出来了（只增不减），条件在 config.js 的 unlocks 里
    unAt: 0,                      // 上一样是刮完第几张卡时放出来的
    reach: 0,                     // 买得起过的最贵的卡：卡架上摆到它后面一张为止
    hints: {},
    msgs: [],                     // 寻呼机收到过的消息（story.js 里的 id，按收到的先后）
    read: 0,                      // 前几条看过了
    beat: 0,                      // 主线发到第几条
    msgT: 0,                      // 上一条是什么时候收到的（游戏时间，秒）
    re: {},                       // 回过的消息：id → 选了第几个回答
    flags: {},                    // 剧情用的一次性的事：第一次过载、第一次爆表……
    wonAt: -1,                    // 通关时刮了几张（-1：还没通关）
    eelGifts: 0,                  // 电鳗放过几次电
    eelCd: 0, eelMad: 0,          // 电鳗还要歇几秒、还要气几秒（记进存档：刷新页面不会白拿一次）
  };
}

// 读档时把每个字段都夹到合法范围，坏存档不会带出 NaN。
export function normalizeSave(raw) {
  const d = defaultSave();
  if (!raw || typeof raw !== 'object' || raw.v !== SAVE_VERSION) return d;
  const num = (v, fb, lo = 0, hi = 1e15) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fb);
  d.power = Math.floor(num(raw.power, 0));
  d.spark = Math.floor(num(raw.spark, 0));
  d.totalPower = Math.floor(num(raw.totalPower, 0));
  d.cards = Math.floor(num(raw.cards, 0));
  d.wins = Math.floor(num(raw.wins, 0));
  d.best = Math.floor(num(raw.best, 0));
  d.charged = Math.floor(num(raw.charged, 0));
  d.binned = Math.floor(num(raw.binned, 0));
  d.zaps = Math.floor(num(raw.zaps, 0));
  d.binAt = Math.floor(num(raw.binAt, -1, -1));
  d.coil = num(raw.coil, 0, 0, 1);
  d.top = Math.floor(num(raw.top, 0, 0, tiers.length - 1));
  for (const k in d.lv) d.lv[k] = Math.floor(num(raw.lv?.[k], 0, 0, upgrades[k].max));
  d.motorOn = raw.motorOn !== false;
  d.auto = raw.auto !== false;
  d.hover = raw.hover === true;
  d.muted = raw.muted === true;
  d.calm = raw.calm === true;
  d.sel = Math.floor(num(raw.sel, 0, 0, tiers.length - 1));
  d.streak = tiers.map((_, i) => Math.floor(num(raw.streak?.[i], 0, 0, 99)));
  d.won = raw.won === true;
  d.time = num(raw.time, 0);
  d.serial = Math.floor(num(raw.serial, 0));
  if (raw.un && typeof raw.un === 'object') {
    for (const u of unlocks) if (raw.un[u.id] === 1) d.un[u.id] = 1;
    d.unAt = Math.floor(num(raw.unAt, 0, 0, d.cards));
    d.reach = Math.floor(num(raw.reach, 0, 0, tiers.length - 1));
    for (const k of HINTS) if (raw.hints?.[k] === 1) d.hints[k] = 1;
  } else if (d.cards > 0 || d.totalPower > 0 || d.top > 0 || Object.values(d.lv).some(v => v > 0)) {
    d.un = null;                  // 有解锁记录之前的老存档：读进来时按进度补齐（见 createGame）
  }
  d.wonAt = Math.floor(num(raw.wonAt, -1, -1, d.cards));
  if (d.won && d.wonAt < 0) d.wonAt = d.cards;
  d.eelGifts = Math.floor(num(raw.eelGifts, 0));
  d.eelCd = num(raw.eelCd, 0, 0, config.eelRest);
  d.eelMad = num(raw.eelMad, 0, 0, config.eelMadTime);
  for (const k of FLAGS) if (raw.flags?.[k] === 1) d.flags[k] = 1;
  if (Array.isArray(raw.msgs)) {
    const seen = new Set();
    for (const id of raw.msgs) if (typeof id === 'string' && BEAT[id] && !seen.has(id)) { seen.add(id); d.msgs.push(id); }
    d.read = Math.floor(num(raw.read, 0, 0, d.msgs.length));
    d.beat = Math.max(Math.floor(num(raw.beat, 0, 0, beats.length)), ...d.msgs.map(id => (MAIN_AT[id] ?? -1) + 1));
    d.msgT = num(raw.msgT, 0, 0, d.time);
    for (const id of seen) if (BEAT[id].re && (raw.re?.[id] === 0 || raw.re?.[id] === 1)) d.re[id] = raw.re[id];
  } else if (d.cards > 0) {
    d.msgs = null;                // 有剧情之前的老存档：读进来时把已经过去的剧情补进记录（见 createGame）
  }
  return d;
}

export function createGame({ seed = 1, save = null } = {}) {
  const rng = makeRng(seed);
  const s = {
    phase: 'ready',               // ready → playing → win（继续后回到 playing）
    save: normalizeSave(save),
    card: null,                   // { data, tier, index, board, state: enter|active|resolved|exit, t, result, canToss, byHand, held, tossed }
    bin: { streak: 0 },           // 连着甩进回炉口多少张
    combo: { n: 0, t: 0 },        // n：已经连上的张数减一；t：还剩多少秒不刮完下一张就断
    over: { t: 0 },               // 过载还剩多少秒
    motor: { x: config.cardW / 2, y: config.cardH / 2, ang: 0, cell: -1 },
    sparkCarry: 0,
    goalQueued: false,
    eel: { cd: 0, mad: 0, taps: [] },      // 电鳗：还要歇几秒、还要气几秒、歇着的时候最近几下敲在什么时候（前两个同步在存档里）
    storyT: 0,
    events: [],
    tick: 0,
  };
  s.eel.cd = s.save.eelCd; s.eel.mad = s.save.eelMad;
  let rigged = null;              // 自测和演示用：指定下一张卡 { charged, win, mult }
  const emit = e => { s.events.push(e); };
  const canAfford = i => s.save.power >= tiers[i].cost;
  const has = id => s.save.un[id] === 1;
  // 卡架没放出来之前只有免费的试电；放出来以后，买得起过的卡都能买
  const tierOpen = i => i === 0 || (has('rack') && i <= s.save.reach);
  const upOpen = kind => has(upGate[kind]);
  const pickAffordable = i => (tierOpen(i) && canAfford(i) ? i : 0); // 买不起就退回免费的试电

  // ---------- 逐步解锁 ----------
  const met = w => (w.cards == null || s.save.cards >= w.cards) && (w.spark == null || s.save.spark >= w.spark) && (w.total == null || s.save.totalPower >= w.total) && (w.top == null || s.save.top >= w.top) && (!w.has || has(w.has));
  const flag = k => { s.save.flags[k] = 1; };
  function grant(id, quiet = false) {
    if (!UNLOCK[id] || has(id)) return false;
    s.save.un[id] = 1;
    if (!quiet) {
      if (!UNLOCK[id].free) s.save.unAt = s.save.cards;      // 不占间隔的（寻呼机）不算
      if (id === 'bin') s.save.binAt = s.save.cards;
      if (id === 'auto') s.save.hints.dealer = 1;      // 照常放出来的发卡机，不用再说「搬到桌面上了」（那句只说给上一版的存档听）
      emit({ type: 'feature', id });
    }
    return true;
  }
  const gapOk = () => s.save.cards - s.save.unAt >= unlockGap || !unlocks.some(u => !u.free && has(u.id));
  // 一次只放一样，按表的先后；离上一样不到 unlockGap 张卡就先等着。「高压卡」不在这里放，发牌时放（见 deal）。
  function checkUnlocks(quiet = false) {
    let any = false;
    for (const u of unlocks) {
      if (has(u.id) || !met(u.when)) continue;
      if (u.id === 'charged') { if (quiet) continue; break; }      // 高压卡在发牌时放（那一张就是高压卡）：条件到了先占住这个位置，表里排在后面的等它
      if (quiet) { if (!u.since) any = grant(u.id, true) || any; continue; }      // 带 since 的是后来才有的东西：不悄悄补，留着照常提示
      if (u.free) { grant(u.id); any = true; continue; }      // 不占间隔：放出来，接着看下一项
      if (gapOk()) { grant(u.id); any = true; }
      break;
    }
    return any;
  }
  // 第一次买得起更贵的卡：卡架上多一张
  function checkReach(quiet = false) {
    const sv = s.save;
    while (sv.reach < tiers.length - 1 && sv.power >= tiers[sv.reach + 1].cost) {
      sv.reach++;
      if (!quiet && has('rack')) emit({ type: 'tier', index: sv.reach });
    }
  }
  function unlockAll() {           // 自测和试玩脚本用，界面上没有入口
    for (const u of unlocks) s.save.un[u.id] = 1;
    s.save.reach = tiers.length - 1;
    for (const k of HINTS) s.save.hints[k] = 1;
  }
  if (!s.save.un) {                // 老存档：进度到了的、手里已经有的，一次补齐，不弹提示
    const sv = s.save;
    sv.un = {};
    sv.reach = Math.max(sv.top, sv.sel);
    checkReach(true);
    if (sv.top > 0 || sv.sel > 0) sv.un.rack = 1;
    for (const k in sv.lv) if (sv.lv[k] > 0) { sv.un[upGate[k]] = 1; sv.un.shop = 1; }
    if (sv.charged > 0) sv.un.charged = 1;
    if (sv.won || sv.power >= goal.cost) sv.un.goal = 1;
    for (let i = 0; i < 3; i++) checkUnlocks(true);
    if (met(UNLOCK.charged.when)) sv.un.charged = 1;
    sv.unAt = sv.cards;
    for (const k of OLD_HINTS) sv.hints[k] = 1;
  } else {
    s.save.reach = Math.max(s.save.reach, s.save.top);
    if (!tierOpen(s.save.sel)) s.save.sel = 0;
  }
  if (!s.save.msgs) catchUpStory();

  // ---------- 剧情：寻呼机上的消息（文字和条件在 story.js） ----------
  // 有剧情之前的老存档：已经走过的主线和支线悄悄记进记录、算看过了，只有最近一条主线算没看（寻呼机放出来时提示卡会说一声）
  function catchUpStory() {
    const sv = s.save, fake = { ...sv, un: { ...sv.un, pager: 1 } }, main = [];
    sv.msgs = [];
    while (sv.beat < beats.length && !beats[sv.beat].post && beats[sv.beat].when(fake)) main.push(beats[sv.beat++].id);
    const side = sides.filter(b => b.when(fake)).map(b => b.id);
    sv.msgs = main.length ? [...main.slice(0, -1), ...side, main[main.length - 1]] : side;
    sv.read = sv.won ? sv.msgs.length : Math.max(0, sv.msgs.length - 1);
  }
  function deliver(b) {
    s.save.msgs.push(b.id);
    s.save.msgT = s.save.time;
    emit({ type: 'msg', id: b.id });
  }
  // 一次最多发一条，两条之间至少隔 storyGap 秒。主线按顺序；主线没有要发的，再看支线。
  // 桌上的卡正在发牌、结算、离场的时候先等着：寻呼机刚放出来的那一刻它还没摆上桌，平时也不在结算的那一下抢戏
  function checkStory() {
    const sv = s.save, c = s.card;
    if (!has('pager') || s.phase !== 'playing' || (c && c.state !== 'active')) return;
    if (sv.msgs.length && sv.time - sv.msgT < storyGap) return;
    while (sv.beat < beats.length) {
      const b = beats[sv.beat];
      if (sv.won && !b.post) { sv.beat++; continue; }      // 通关前没来得及发的，通关以后就不发了
      if (!b.when(sv)) break;
      sv.beat++;
      deliver(b);
      return;
    }
    for (const b of sides) if (!sv.msgs.includes(b.id) && b.when(sv)) { deliver(b); return; }
  }
  // 看完一条（寻呼机上最早那条没看的）
  function readMsg() {
    if (s.save.read >= s.save.msgs.length) return false;
    s.save.read++;
    return true;
  }
  // 回一条消息：k 是第几个回答。回了就算看过了
  function reply(id, k) {
    const sv = s.save, b = BEAT[id], i = sv.msgs.indexOf(id);
    if (!b?.re?.[k] || i < 0 || sv.re[id] != null) return false;
    sv.re[id] = k;
    if (i >= sv.read) sv.read = i + 1;
    emit({ type: 'reply', id, k });
    return true;
  }

  function place(data, tier, index) {
    // canToss：这张卡刮完能不能往回炉口甩。发牌时定：回炉口是在某张卡刮完的那一刻放出来的，那张卡走了它才摆上桌，所以从下一张算起
    s.card = { data, tier, index, board: createBoard(data), state: 'enter', t: 0, result: null, canToss: index >= 0 && has('bin') };
    s.motor.cell = -1;
    emit({ type: 'card', card: s.card });
  }

  function deal(i) {
    const tier = tiers[i];
    s.save.power -= tier.cost;
    s.save.serial++;
    const newTier = i > s.save.top;      // 第一次买更贵的卡
    if (newTier) { s.save.top = i; emit({ type: 'unlock', index: i }); }
    const pity = s.save.streak[i] >= config.pityAfter;
    const roll = rng.next();
    // 高压卡没放出来之前不出；条件到了，这一张就是第一张高压卡
    const intro = !has('charged') && rigged?.charged == null && met(UNLOCK.charged.when) && gapOk() && grant('charged');
    const charged = rigged?.charged ?? (intro || (has('charged') && roll < config.chargedChance));
    if (charged) s.save.charged++;
    // 生平第一张卡、每种卡的第一张都一定中，而且至少翻倍：先让人知道中奖是什么样，照着提示去换新卡也不会一把输光
    const first = (s.save.cards === 0 || newTier) && rigged?.win == null;
    const opts = { luck: s.save.lv.luck, rng, forceWin: pity || first || rigged?.win === true, serial: s.save.serial, charged, mult: rigged?.mult ?? null, minMult: first ? config.firstMult : 0 };
    rigged = null;
    place(generateCard(tier, opts), tier, i);
  }

  function start() {
    if (s.phase !== 'ready') return false;
    s.phase = 'playing';
    emit({ type: 'start' });
    if (!s.card) deal(pickAffordable(s.save.sel));
    return true;
  }

  function select(i) {
    if (!tiers[i] || !tierOpen(i)) return false;
    s.save.sel = i;
    emit({ type: 'select', index: i });
    return true;
  }

  // 买一张卡。桌上还有卡时只换选中的种类，下一张生效。
  function buy(i = s.save.sel) {
    if (s.phase !== 'playing') return { ok: false, why: 'phase' };
    if (!tiers[i]) return { ok: false, why: 'tier' };
    if (!tierOpen(i)) return { ok: false, why: 'locked' };
    select(i);
    if (s.card) return { ok: false, why: 'busy' };
    if (!canAfford(i)) { emit({ type: 'deny', why: 'power' }); return { ok: false, why: 'power' }; }
    deal(i);
    return { ok: true };
  }

  function dealGoal() {
    s.goalQueued = false;
    s.save.power -= goal.cost;
    s.save.serial++;
    place(generateCard(goal, { rng, serial: s.save.serial }), goal, -1);
    flag('goal');
  }

  // 买终局卡。桌上还有卡时先排队，这张刮完就上。
  function buyGoal() {
    if (s.phase !== 'playing') return { ok: false, why: 'phase' };
    if (s.save.power < goal.cost) { emit({ type: 'deny', why: 'power' }); return { ok: false, why: 'power' }; }
    grant('goal');                  // 电都够了，不用等
    if (s.card) { s.goalQueued = true; emit({ type: 'queued' }); return { ok: true, queued: true }; }
    dealGoal();
    return { ok: true };
  }

  function gainSpark(x) {
    s.sparkCarry += x;
    const whole = Math.floor(s.sparkCarry);
    if (whole > 0) { s.sparkCarry -= whole; s.save.spark += whole; emit({ type: 'spark', n: whole }); }
  }
  // 放电线圈：刮掉涂层就充一点，满了响一声
  function chargeCoil(x) {
    const before = s.save.coil;
    if (before >= 1 || !(x > 0)) return;
    s.save.coil = Math.min(1, before + x);
    if (s.save.coil >= 1) emit({ type: 'coilReady' });
  }

  function resolve() {
    const c = s.card;
    if (!c || c.state !== 'active') return;
    c.state = 'resolved';
    c.t = 0;
    if (c.index < 0) { // 终局卡刮开：通关
      s.save.won = true;
      s.save.cards++;
      s.save.wonAt = s.save.cards;
      s.save.read = s.save.msgs.length;      // 通关前没看的消息（「够了，买下总闸」）都翻篇了：通关以后从后记看起
      s.phase = 'win';
      c.result = { win: true, payout: 0, base: 0, mult: 1, combo: s.combo.n, comboUp: false, over: false, size: 3, goal: true };
      emit({ type: 'resolve', card: c, ...c.result });
      emit({ type: 'win' });
      return;
    }
    const before = s.combo.n;
    const over = s.over.t > 0;    // 过载期间连击不再涨，也不会断
    if (!over && has('combo')) {  // 「连击」放出来之前不计连击
      s.combo.n = s.combo.t > 0 ? Math.min(config.comboMax - 1, s.combo.n + 1) : 0;
      s.combo.t = config.comboWindow;
    }
    const mult = over ? config.overloadMult : comboMult(s.combo.n);
    const payout = Math.round(c.data.payout * mult);
    s.save.power += payout;
    s.save.totalPower += payout;
    s.save.cards++;
    if (c.data.win) {
      s.save.wins++;
      s.save.streak[c.index] = 0;
      if (payout > s.save.best) s.save.best = payout;
    } else {
      s.save.streak[c.index]++;
    }
    c.result = { win: c.data.win, payout, base: c.data.payout, mult, combo: s.combo.n, comboUp: s.combo.n > before, over, size: winSize(payout, c.tier.cost), goal: false };
    if (c.data.win && c.result.size >= 3) flag('big');
    if (!c.data.win && s.save.streak[c.index] >= config.pityAfter) flag('pity');
    emit({ type: 'resolve', card: c, ...c.result });
    if (!over && s.combo.n >= config.comboMax - 1) { s.over.t = config.overloadTime; flag('over'); emit({ type: 'overload' }); }   // 连到第 comboMax 张：过载
    checkReach();
    checkUnlocks();
  }

  // 沿着卡面上的一段线刮过去（卡面逻辑坐标）。src 是 hand（手刮）、key（按键整格刮开）、motor（小马达）或 zap（线圈放电）。
  // force：不管涂层多硬，一遍刮透（放电用）。返回新刮开的点数。
  function scratch(ax, ay, bx, by, src = 'hand', force = false) {
    const c = s.card;
    if (!c || c.state !== 'active' || s.phase !== 'playing') return 0;
    const r = scratchRadius(s.save.lv.size) * (src === 'motor' ? 0.85 : 1);
    const st = force ? 1 : scratchStrength(s.save.lv.edge, c.tier.hardness);
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / Math.max(1.5, r * 0.3)));
    const stamps = [];
    let removed = 0;
    for (let k = 1; k <= n; k++) {
      const t = k / n, x = ax + (bx - ax) * t, y = ay + (by - ay) * t;
      const res = stampBoard(c.board, x, y, r, st);
      if (res.hit > 0) stamps.push({ x, y, rx: r, ry: r, s: st, shape: 0 });
      removed += res.removed;
      for (const k2 of res.opened) {
        const rect = c.data.cells[k2];
        stamps.push({ x: rect.x + rect.w / 2, y: rect.y + rect.h / 2, rx: rect.w / 2 + 2, ry: rect.h / 2 + 2, s: 1, shape: 1 });
        emit({ type: 'open', cell: k2, rect, order: c.board.openCount, of: c.data.cells.length, src });
      }
      if (c.board.openCount === c.data.cells.length) break;
    }
    if (stamps.length) emit({ type: 'stamps', list: stamps, src, removed, x: bx, y: by, dx: bx - ax, dy: by - ay });
    if (removed > 0) {
      gainSpark(c.tier.spark * removed / c.board.totalPts);
      if (src !== 'motor') c.byHand = true;      // 自己动手刮的（手刮、按键、放电都算），小马达刮的不算
      if (src !== 'zap' && has('coil')) chargeCoil(removed / c.board.totalPts / config.coilCards * (src === 'motor' ? config.coilMotor : 1));
    }
    if (c.board.openCount === c.data.cells.length) resolve();
    return removed;
  }

  // 把一格来回刮到揭开为止（键盘操作、自测和试玩脚本用；线圈放电也走这里，那时 force 为真，一遍刮透）。
  function scratchCell(k, src = 'key', force = false) {
    const c = s.card;
    if (!c || c.state !== 'active' || !c.data.cells[k] || c.board.open[k]) return false;
    const rect = c.data.cells[k];
    const r = scratchRadius(s.save.lv.size);
    for (let pass = 0; pass < 40 && s.card === c && c.state === 'active' && !c.board.open[k]; pass++) {
      for (let y = rect.y + r * 0.6; y < rect.y + rect.h && !c.board.open[k]; y += r * 1.2) scratch(rect.x, y, rect.x + rect.w, y, src, force);
    }
    return c.board.open[k];
  }

  // 线圈放电：充满了才能放。劈开桌上这张卡的几格，先劈涂层剩得最多的。
  function zap() {
    const c = s.card;
    if (!has('coil')) return { ok: false, why: 'locked' };
    if (s.save.coil < 1) return { ok: false, why: 'charge' };
    if (!c || c.state !== 'active' || s.phase !== 'playing') return { ok: false, why: 'card' };
    if (c.index < 0) return { ok: false, why: 'goal' };      // 总闸只有一整格：一道闪电就劈开等于白送，得亲手刮。电留着
    const b = c.board, left = k => 1 - b.revealed[k] / Math.max(1, b.total[k]);
    const closed = [];
    for (let k = 0; k < c.data.cells.length; k++) if (!b.open[k]) closed.push(k);
    closed.sort((x, y) => left(y) - left(x) || x - y);
    const cells = closed.slice(0, Math.max(config.coilMin, Math.ceil(c.data.cells.length * config.coilShare)));
    s.save.coil = 0;
    s.save.zaps++;
    s.save.hints.coil = 1;
    emit({ type: 'zap', cells: cells.map(k => c.data.cells[k]) });
    for (const k of cells) scratchCell(k, 'zap', true);
    return { ok: true, cells: cells.length };
  }

  // ---------- 回炉口 ----------
  // 抓住刮完的卡：抓着的时候它不走。松手没甩出去，至少再停半秒。
  function hold(on) {
    const c = s.card;
    if (!c || c.state !== 'resolved' || s.phase !== 'playing' || !c.canToss) return false;
    c.held = !!on;
    if (!on) c.t = Math.min(c.t, Math.max(0, holdFor(c) - 0.5));
    return true;
  }
  // 把刮完的卡甩出去。hit：甩进了回炉口，回收一点火花，连着进越来越多；clean：甩得正，这一张多回收一半。没进，连进数清零。
  function toss(hit, clean = false) {
    const c = s.card;
    if (!c || c.state !== 'resolved' || s.phase !== 'playing' || !c.canToss) return { ok: false };
    c.held = false; c.state = 'exit'; c.t = 0; c.tossed = true;
    let spark = 0;
    if (hit) {
      s.bin.streak++;
      s.save.binned++;
      s.save.hints.bin = 1;
      spark = Math.max(1, Math.round(c.tier.spark * config.binRate * (1 + config.binStep * Math.min(config.binMax, s.bin.streak - 1)) * (clean ? config.binClean : 1)));
      s.save.spark += spark;
      if (s.bin.streak >= config.binMax) flag('bin8');
    } else s.bin.streak = 0;
    emit({ type: 'toss', card: c, hit: !!hit, clean: !!(hit && clean), streak: s.bin.streak, spark });
    return { ok: true, hit: !!hit, spark };
  }

  // ---------- 电鳗缸 ----------
  // 敲一下玻璃：没在歇、没生气，小电就放一道电，给这张卡整张火花的一部分。歇着的时候连着敲，它会生气。
  function tapEel() {
    const sv = s.save, e = s.eel;
    if (!has('eel')) return { ok: false, why: 'locked' };
    if (s.phase !== 'playing') return { ok: false, why: 'phase' };
    if (e.mad > 0) { emit({ type: 'eelNo', why: 'mad' }); return { ok: false, why: 'mad' }; }
    if (e.cd > 0) {
      e.taps = e.taps.filter(t => sv.time - t < config.eelMadWin);
      e.taps.push(sv.time);
      if (e.taps.length >= config.eelMadTaps) { e.taps = []; e.mad = sv.eelMad = config.eelMadTime; flag('mad'); emit({ type: 'eelMad' }); return { ok: false, why: 'mad' }; }
      emit({ type: 'eelNo', why: 'rest' });
      return { ok: false, why: 'rest' };
    }
    const tier = s.card && s.card.index >= 0 ? s.card.tier : tiers[pickAffordable(sv.sel)];
    const spark = Math.max(config.eelMin, Math.round(tier.spark * config.eelShare));
    sv.spark += spark;
    sv.eelGifts++;
    e.cd = sv.eelCd = config.eelRest; e.taps = [];
    emit({ type: 'eelZap', spark });
    return { ok: true, spark };
  }

  function motorStep(dt) {
    const lvl = s.save.lv.motor, c = s.card;
    if (!lvl || !s.save.motorOn || !c || c.state !== 'active') return;
    const w = s.motor, b = c.board;
    if (w.cell < 0 || b.open[w.cell]) { w.cell = b.open.indexOf(false); if (w.cell < 0) return; }
    const cell = c.data.cells[w.cell];
    w.ang += dt * (2.2 + lvl * 0.9);
    const tx = cell.x + cell.w / 2 + Math.cos(w.ang) * cell.w * 0.36;
    const ty = cell.y + cell.h / 2 + Math.sin(w.ang * 1.37) * cell.h * 0.36;
    const dx = tx - w.x, dy = ty - w.y, d = Math.hypot(dx, dy);
    if (d < 1e-6) return;
    const stepLen = Math.min(d, config.motorSpeeds[lvl] * dt);
    const nx = w.x + dx / d * stepLen, ny = w.y + dy / d * stepLen;
    scratch(w.x, w.y, nx, ny, 'motor');
    w.x = nx;
    w.y = ny;
  }

  // 刮完的卡在桌上停多久。回炉口放出来以后，亲手刮完的卡多停一会儿，来得及抓起来甩。
  // 刚放出来的头几张、还一次没甩进去过：再多等一会儿（卡上有手势提示）。
  const holdFor = c => {
    const r = c.result, base = r.win ? (r.size >= 3 ? config.holdBig : config.holdWin) : config.holdLose;
    if (!c.byHand || !c.canToss) return base;
    const at = s.save.binAt >= 0 ? s.save.binAt : UNLOCK.bin.when.cards;      // 从回炉口放出来的那张卡算起（老存档放得晚）
    const learning = !s.save.hints.bin && s.save.cards <= at + config.binLearn;
    return Math.max(base, learning ? config.binLearnWait : config.binWait);
  };

  function tick(dt) {
    if (!(dt > 0)) return;
    s.tick++;
    if (s.phase === 'playing') {
      s.save.time += dt;
      if (s.over.t > 0) {
        s.over.t -= dt;
        if (s.over.t <= 0) { s.over.t = 0; s.combo.n = 0; s.combo.t = 0; emit({ type: 'overloadEnd' }); }
      } else if (s.combo.t > 0) {
        s.combo.t -= dt;
        if (s.combo.t <= 0) { s.combo.t = 0; if (s.combo.n > 0) { const was = s.combo.n; s.combo.n = 0; emit({ type: 'comboEnd', was }); } }
      }
      const e = s.eel;
      if (e.mad > 0) e.mad = Math.max(0, e.mad - dt);
      if (e.cd > 0) { e.cd = Math.max(0, e.cd - dt); if (e.cd === 0) emit({ type: 'eelReady' }); }
      s.save.eelCd = e.cd; s.save.eelMad = e.mad;
      s.storyT += dt;
      if (s.storyT >= 0.25) { s.storyT = 0; checkStory(); }
    }
    const c = s.card;
    if (!c) return;
    if (c.state === 'resolved' && c.held) return;      // 抓在手里：不走
    c.t += dt;
    if (c.state === 'enter') {
      if (c.t >= config.enterTime) { c.state = 'active'; c.t = 0; emit({ type: 'land', card: c }); }
    } else if (c.state === 'active') {
      motorStep(dt);
    } else if (c.state === 'resolved') {
      if (s.phase === 'win') return; // 通关画面停在这张卡上
      if (c.t >= holdFor(c)) { c.state = 'exit'; c.t = 0; s.bin.streak = 0; emit({ type: 'exit', card: c }); }      // 自己走掉的不算连进
    } else if (c.state === 'exit' && c.t >= (c.tossed ? config.tossTime : config.exitTime)) {
      s.card = null;
      emit({ type: 'gone' });
      if (s.phase === 'playing' && s.goalQueued && s.save.power >= goal.cost) {
        dealGoal();
      } else if (s.save.auto && has('auto') && s.phase === 'playing') {      // 「自动续卡」放出来之前，每张都要自己点
        s.goalQueued = false;
        const i = pickAffordable(s.save.sel);
        if (i !== s.save.sel) emit({ type: 'fallback', index: i });
        deal(i);
      }
    }
  }

  // 结算停留时点一下，直接换下一张。
  function skip() {
    const c = s.card;
    if (!c || c.state !== 'resolved' || s.phase !== 'playing') return false;
    c.t = Math.max(c.t, holdFor(c));      // 不管这张卡本来要停多久
    return true;
  }

  function upgrade(kind) {
    const u = upgrades[kind];
    if (!u) return { ok: false, why: 'kind' };
    if (!upOpen(kind)) return { ok: false, why: 'locked' };
    const level = s.save.lv[kind];
    const cost = upgradeCost(kind, level);
    if (cost == null) return { ok: false, why: 'max' };
    if (s.save[u.cur] < cost) { emit({ type: 'deny', why: u.cur }); return { ok: false, why: u.cur }; }
    s.save[u.cur] -= cost;
    s.save.lv[kind] = level + 1;
    emit({ type: 'upgrade', kind, level: level + 1 });
    if (s.save.hints.edge !== 1 && kind === 'edge') s.save.hints.edge = 1;
    return { ok: true };
  }
  // 界面上只说一次的引导：说过了就记下
  function noteHint(key) { if (HINTS.includes(key)) s.save.hints[key] = 1; }

  function toggle(key) {
    if (!TOGGLES.includes(key)) return false;
    s.save[key] = !s.save[key];
    emit({ type: 'toggle', key, value: s.save[key] });
    // 发卡机打开的时候桌上正好没卡：马上发一张
    if (key === 'auto' && s.save.auto && has('auto') && !s.card && s.phase === 'playing') deal(pickAffordable(s.save.sel));
    return true;
  }

  // 通关后继续刮（无尽）。
  function resume() {
    if (s.phase !== 'win') return false;
    s.phase = 'playing';
    if (s.card) { s.card.state = 'exit'; s.card.t = 0; emit({ type: 'exit', card: s.card }); }
    emit({ type: 'resume' });
    return true;
  }

  // 重新开始：清空进度，保留声音、操作方式和特效强度的设置。
  function reset() {
    const keep = { muted: s.save.muted, hover: s.save.hover, calm: s.save.calm };
    s.save = { ...defaultSave(), ...keep };
    s.card = null;
    s.combo = { n: 0, t: 0 };
    s.over = { t: 0 };
    s.bin = { streak: 0 };
    s.eel = { cd: 0, mad: 0, taps: [] };
    s.storyT = 0;
    s.sparkCarry = 0;
    s.goalQueued = false;
    s.phase = 'playing';
    rigged = null;
    emit({ type: 'reset' });
    deal(0);
    return true;
  }

  function drain() {
    const e = s.events;
    s.events = [];
    return e;
  }

  // 指定下一张卡的结果（只给自测和演示用，界面上没有入口）。
  function rig(next) { rigged = next && typeof next === 'object' ? next : null; }

  return { state: s, start, select, buy, buyGoal, scratch, scratchCell, zap, hold, toss, tapEel, readMsg, reply, tick, skip, upgrade, toggle, resume, reset, drain, canAfford, rig, has, tierOpen, upOpen, unlockAll, noteHint };
}
