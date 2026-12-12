// 刮出火花 · 游戏核心：资源、买卡、刮开、结算、连击和过载、高压卡、小马达、通关。
// 不碰 DOM。画面和声音由 main.js 读取这里发出的事件来表现。
import { config, tiers, goal, upgrades } from './config.js';
import { makeRng, generateCard, createBoard, stampBoard, upgradeCost, scratchStrength, scratchRadius, comboMult, winSize } from './rules.js';

export const SAVE_VERSION = 2;
const TOGGLES = ['motorOn', 'auto', 'hover', 'muted', 'calm'];

export function defaultSave() {
  return {
    v: SAVE_VERSION,
    power: config.startPower, spark: 0, totalPower: 0, cards: 0, wins: 0, best: 0,
    charged: 0,                   // 见过多少张高压卡
    top: 0,                       // 买过的最贵的卡（决定背景亮几圈霓虹）
    lv: { edge: 0, size: 0, luck: 0, motor: 0 },
    motorOn: true, auto: true, hover: false, muted: false, calm: false,
    sel: 0, streak: tiers.map(() => 0),
    won: false, time: 0, serial: 0,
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
  return d;
}

export function createGame({ seed = 1, save = null } = {}) {
  const rng = makeRng(seed);
  const s = {
    phase: 'ready',               // ready → playing → win（继续后回到 playing）
    save: normalizeSave(save),
    card: null,                   // { data, tier, index, board, state: enter|active|resolved|exit, t, result }
    combo: { n: 0, t: 0 },        // n：已经连上的张数减一；t：还剩多少秒不刮完下一张就断
    over: { t: 0 },               // 过载还剩多少秒
    motor: { x: config.cardW / 2, y: config.cardH / 2, ang: 0, cell: -1 },
    sparkCarry: 0,
    goalQueued: false,
    events: [],
    tick: 0,
  };
  let rigged = null;              // 自测和演示用：指定下一张卡 { charged, win, mult }
  const emit = e => { s.events.push(e); };
  const canAfford = i => s.save.power >= tiers[i].cost;
  const pickAffordable = i => (canAfford(i) ? i : 0); // 买不起就退回免费的试电

  function place(data, tier, index) {
    s.card = { data, tier, index, board: createBoard(data), state: 'enter', t: 0, result: null };
    s.motor.cell = -1;
    emit({ type: 'card', card: s.card });
  }

  function deal(i) {
    const tier = tiers[i];
    s.save.power -= tier.cost;
    s.save.serial++;
    if (i > s.save.top) { s.save.top = i; emit({ type: 'unlock', index: i }); }
    const pity = s.save.streak[i] >= config.pityAfter;
    const roll = rng.next();
    const charged = rigged?.charged ?? (roll < config.chargedChance);
    if (charged) s.save.charged++;
    const opts = { luck: s.save.lv.luck, rng, forceWin: pity || rigged?.win === true, serial: s.save.serial, charged, mult: rigged?.mult ?? null };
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
    if (!tiers[i]) return false;
    s.save.sel = i;
    emit({ type: 'select', index: i });
    return true;
  }

  // 买一张卡。桌上还有卡时只换选中的种类，下一张生效。
  function buy(i = s.save.sel) {
    if (s.phase !== 'playing') return { ok: false, why: 'phase' };
    if (!tiers[i]) return { ok: false, why: 'tier' };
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
  }

  // 买终局卡。桌上还有卡时先排队，这张刮完就上。
  function buyGoal() {
    if (s.phase !== 'playing') return { ok: false, why: 'phase' };
    if (s.save.power < goal.cost) { emit({ type: 'deny', why: 'power' }); return { ok: false, why: 'power' }; }
    if (s.card) { s.goalQueued = true; emit({ type: 'queued' }); return { ok: true, queued: true }; }
    dealGoal();
    return { ok: true };
  }

  function gainSpark(x) {
    s.sparkCarry += x;
    const whole = Math.floor(s.sparkCarry);
    if (whole > 0) { s.sparkCarry -= whole; s.save.spark += whole; emit({ type: 'spark', n: whole }); }
  }

  function resolve() {
    const c = s.card;
    if (!c || c.state !== 'active') return;
    c.state = 'resolved';
    c.t = 0;
    if (c.index < 0) { // 终局卡刮开：通关
      s.save.won = true;
      s.save.cards++;
      s.phase = 'win';
      c.result = { win: true, payout: 0, base: 0, mult: 1, combo: s.combo.n, comboUp: false, over: false, size: 3, goal: true };
      emit({ type: 'resolve', card: c, ...c.result });
      emit({ type: 'win' });
      return;
    }
    const before = s.combo.n;
    const over = s.over.t > 0;    // 过载期间连击不再涨，也不会断
    if (!over) {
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
    emit({ type: 'resolve', card: c, ...c.result });
    if (!over && s.combo.n >= config.comboMax - 1) { s.over.t = config.overloadTime; emit({ type: 'overload' }); }   // 连到第 comboMax 张：过载
  }

  // 沿着卡面上的一段线刮过去（卡面逻辑坐标）。src 是 hand（手刮）、key（按键整格刮开）或 motor（小马达）。返回新刮开的点数。
  function scratch(ax, ay, bx, by, src = 'hand') {
    const c = s.card;
    if (!c || c.state !== 'active' || s.phase !== 'playing') return 0;
    const r = scratchRadius(s.save.lv.size) * (src === 'motor' ? 0.85 : 1);
    const st = scratchStrength(s.save.lv.edge, c.tier.hardness);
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
    if (removed > 0) gainSpark(c.tier.spark * removed / c.board.totalPts);
    if (c.board.openCount === c.data.cells.length) resolve();
    return removed;
  }

  // 把一格来回刮到揭开为止（键盘操作、自测和试玩脚本用）。
  function scratchCell(k) {
    const c = s.card;
    if (!c || c.state !== 'active' || !c.data.cells[k] || c.board.open[k]) return false;
    const rect = c.data.cells[k];
    const r = scratchRadius(s.save.lv.size);
    for (let pass = 0; pass < 40 && s.card === c && c.state === 'active' && !c.board.open[k]; pass++) {
      for (let y = rect.y + r * 0.6; y < rect.y + rect.h && !c.board.open[k]; y += r * 1.2) scratch(rect.x, y, rect.x + rect.w, y, 'key');
    }
    return c.board.open[k];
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

  const holdFor = r => (r.win ? (r.size >= 3 ? config.holdBig : config.holdWin) : config.holdLose);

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
    }
    const c = s.card;
    if (!c) return;
    c.t += dt;
    if (c.state === 'enter') {
      if (c.t >= config.enterTime) { c.state = 'active'; c.t = 0; emit({ type: 'land', card: c }); }
    } else if (c.state === 'active') {
      motorStep(dt);
    } else if (c.state === 'resolved') {
      if (s.phase === 'win') return; // 通关画面停在这张卡上
      if (c.t >= holdFor(c.result)) { c.state = 'exit'; c.t = 0; emit({ type: 'exit', card: c }); }
    } else if (c.state === 'exit' && c.t >= config.exitTime) {
      s.card = null;
      emit({ type: 'gone' });
      if (s.phase === 'playing' && s.goalQueued && s.save.power >= goal.cost) {
        dealGoal();
      } else if (s.save.auto && s.phase === 'playing') {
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
    c.t = Math.max(c.t, config.holdBig);
    return true;
  }

  function upgrade(kind) {
    const u = upgrades[kind];
    if (!u) return { ok: false, why: 'kind' };
    const level = s.save.lv[kind];
    const cost = upgradeCost(kind, level);
    if (cost == null) return { ok: false, why: 'max' };
    if (s.save[u.cur] < cost) { emit({ type: 'deny', why: u.cur }); return { ok: false, why: u.cur }; }
    s.save[u.cur] -= cost;
    s.save.lv[kind] = level + 1;
    emit({ type: 'upgrade', kind, level: level + 1 });
    return { ok: true };
  }

  function toggle(key) {
    if (!TOGGLES.includes(key)) return false;
    s.save[key] = !s.save[key];
    emit({ type: 'toggle', key, value: s.save[key] });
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

  return { state: s, start, select, buy, buyGoal, scratch, scratchCell, tick, skip, upgrade, toggle, resume, reset, drain, canAfford, rig };
}
