// 刮出火花 · 纯规则：随机数、出卡、判奖、刮开判定、价格公式。
// 这个文件不碰 DOM，也不读时间，给同一个种子就出同样的卡，方便自测。
import { config, tiers, goal, upgrades } from './config.js';

// ---------- 随机数（mulberry32） ----------
export function makeRng(seed) {
  let a = (seed >>> 0) || 0x9e3779b9;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = n => Math.floor(next() * n);
  const pick = arr => arr[int(arr.length)];
  const shuffle = arr => {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = int(i + 1);
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  };
  return { next, int, pick, shuffle };
}

// ---------- 数字 ----------
// 取两位有效数字的整数，卡面上的金额都用它，避免出现零头。
export function nice(x) {
  if (!(x > 0)) return 0;
  if (x < 10) return Math.max(1, Math.round(x));
  const p = 10 ** (Math.floor(Math.log10(x)) - 1);
  return Math.round(x / p) * p;
}

const trimZeros = s => (s.includes('.') ? s.replace(/\.?0+$/, '') : s);
const cut = (x, d) => { const p = 10 ** d; return trimZeros((Math.floor(x * p + 1e-9) / p).toFixed(d)); };

// 1,234 / 1.2万 / 3.45亿。一律向下取，显示的数不会比实际多。
export function fmt(n) {
  if (!Number.isFinite(n)) return '0';
  const v = Math.floor(Math.abs(n) + 1e-9);
  const sign = n < 0 && v > 0 ? '-' : '';
  if (v < 10000) return sign + String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  if (v < 1e8) { const w = v / 1e4; return sign + cut(w, w >= 100 ? 0 : w >= 10 ? 1 : 2) + '万'; }
  const y = v / 1e8;
  return sign + cut(y, y >= 100 ? 0 : 2) + '亿';
}

export const allTiers = [...tiers, goal];

// ---------- 中奖表 ----------
export function weightsFor(tier, luck = 0) {
  const boost = 1 + config.luckStep * luck;
  return tier.table.map(([m, w]) => ({ m, w: m > 0 ? w * boost : w }));
}

export function winChance(tier, luck = 0) {
  let win = 0, all = 0;
  for (const e of weightsFor(tier, luck)) { all += e.w; if (e.m > 0) win += e.w; }
  return win / all;
}

// 平均每张卡拿回价格的多少倍（试电按 1 计）。不含高压卡和连击。
export function expectedReturn(tier, luck = 0) {
  let sum = 0, all = 0;
  for (const e of weightsFor(tier, luck)) { all += e.w; sum += e.w * e.m; }
  return sum / all;
}

// minMult：至少中这么多倍（每种卡的第一张用，见 game.js）。表里没有这么大的奖就退回「必中」。
function rollMult(tier, luck, rng, forceWin, minMult = 0) {
  const all0 = weightsFor(tier, luck), atLeast = minMult > 0 ? all0.filter(e => e.m >= minMult) : [];
  const list = atLeast.length ? atLeast : all0.filter(e => !forceWin || e.m > 0);
  let all = 0;
  for (const e of list) all += e.w;
  let r = rng.next() * all;
  for (const e of list) { r -= e.w; if (r < 0) return e.m; }
  return list[list.length - 1].m;
}

// 这笔奖算多大：1 来电，2 带劲，3 爆表。画面和停留时间都按它分档。
export function winSize(payout, cost) {
  if (!(payout > 0)) return 0;
  const ratio = payout / Math.max(4, cost);
  return ratio >= 20 ? 3 : ratio >= 4 ? 2 : 1;
}

// ---------- 版式 ----------
const AREA = { x: 24, y: 104, w: 592, h: 274 };

function gridRects(cols, rows, area = AREA, gap = 12) {
  const w = (area.w - gap * (cols - 1)) / cols;
  const h = (area.h - gap * (rows - 1)) / rows;
  const out = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) out.push({ x: area.x + c * (w + gap), y: area.y + r * (h + gap), w, h });
  return out;
}

// 一个总倍数怎么拆成几格奖金
const FIND_PARTS = { 1: [[1]], 2: [[2], [1, 1]], 3: [[3], [2, 1], [1, 1, 1]], 5: [[5], [3, 2], [2, 2, 1]], 8: [[8], [5, 3], [3, 3, 2]], 15: [[15], [10, 5], [5, 5, 5]] };
const KEY_PARTS = { 0.5: [[0.5]], 1: [[1], [0.5, 0.5]], 2: [[2], [1, 1], [1, 0.5, 0.5]], 4: [[4], [2, 2], [2, 1, 1]], 10: [[10], [5, 5], [4, 4, 2]], 30: [[30], [20, 10], [10, 10, 10]], 100: [[100], [50, 50]] };
const KEY_DECOY = [0.5, 0.5, 1, 1, 2, 2, 4, 5, 10, 20, 50, 100];
const DUEL_PARTS = { 0.5: [[0.5]], 1: [[1], [0.5, 0.5]], 2: [[2], [1, 1], [1, 0.5, 0.5]], 5: [[5], [4, 1], [2, 2, 1]], 15: [[15], [10, 5], [5, 5, 5]], 50: [[50], [40, 10], [20, 20, 10]], 200: [[200], [150, 50]] };
const DUEL_DECOY = [0.5, 1, 1, 2, 2, 5, 10, 20, 50];
const M3 = [[1, 'smile'], [2, 'heart'], [5, 'flame'], [12, 'star'], [40, 'gem'], [150, 'crown']];

export const LINES = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];
const lineCount = mask => { let n = 0; for (const l of LINES) if (l.every(i => (mask >> i) & 1)) n++; return n; };
const bitCount = mask => { let n = 0; for (let i = 0; i < 9; i++) n += (mask >> i) & 1; return n; };
// 九宫格的 512 种亮灯摆法，按连成的线数分组。没连线的只留 3–6 个亮点，看起来自然。
const LINE_BUCKETS = (() => {
  const b = { 0: [], 1: [], 2: [], 3: [], 4: [], 8: [] };
  for (let mask = 0; mask < 512; mask++) {
    const n = lineCount(mask), k = bitCount(mask);
    if (n === 0) { if (k >= 3 && k <= 6) b[0].push(mask); } else if (n >= 8) b[8].push(mask); else if (n >= 4) b[4].push(mask); else b[n].push(mask);
  }
  return b;
})();
const LINE_CLASS = { 0: 0, 1.5: 1, 4: 2, 12: 3, 40: 4, 300: 8 };
const LINE_PAY = { 1: 1.5, 2: 4, 3: 12, 4: 40, 8: 300 };
const MULT_SETS = [[1, []], [2, [2]], [3, [3]], [5, [5]], [6, [2, 3]], [10, [2, 5]], [15, [3, 5]]];

// ---------- 出卡：先定这张卡中多少，再把格子摆成正好中这么多 ----------
const GEN = {
  find(tier, m, rng, unit) {
    const parts = m > 0 ? rng.pick(FIND_PARTS[m]).slice() : [];
    const vals = rng.shuffle([...parts, 0, 0, 0].slice(0, 3));
    const cells = gridRects(3, 1).map((r, i) => (vals[i] > 0
      ? { ...r, icon: 'bolt', big: fmt(vals[i] * unit), small: '电', amount: vals[i] * unit, tone: 'gold' }
      : { ...r, icon: 'dead', big: '', small: '没电', amount: 0, tone: 'mute' }));
    return { cells };
  },

  match3(tier, m, rng, unit) {
    const count = new Array(M3.length).fill(0);
    const picks = [];
    const win = M3.findIndex(s => s[0] === m);
    if (win >= 0) { count[win] = 3; picks.push(win, win, win); }
    while (picks.length < 6) {
      const s = rng.int(M3.length);
      if (s === win || count[s] >= 2) continue;
      count[s]++;
      picks.push(s);
    }
    rng.shuffle(picks);
    const cells = gridRects(3, 2).map((r, i) => {
      const [k, icon] = M3[picks[i]];
      const amount = nice(k * unit);
      return { ...r, icon, big: fmt(amount), small: '', amount, tone: k >= 40 ? 'gold' : 'ink' };
    });
    return { cells };
  },

  key(tier, m, rng, unit) {
    const keyNum = 1 + rng.int(9);
    const parts = m > 0 ? rng.pick(KEY_PARTS[m]).slice() : [];
    const six = parts.map(p => ({ num: keyNum, amount: nice(p * unit) }));
    while (six.length < 6) {
      // 四成的陪衬格只差 1，制造“差一点”
      let n = rng.next() < 0.4 ? ((keyNum - 1 + (rng.next() < 0.5 ? 1 : 8)) % 9) + 1 : 1 + rng.int(9);
      if (n === keyNum) n = ((n + 3) % 9) + 1;
      six.push({ num: n, amount: nice(rng.pick(KEY_DECOY) * unit) });
    }
    rng.shuffle(six);
    const rects = gridRects(3, 2, { x: AREA.x + 182, y: AREA.y, w: AREA.w - 182, h: AREA.h });
    const cells = [
      { x: AREA.x, y: AREA.y, w: 170, h: AREA.h, key: true, num: keyNum, icon: 'digit', big: String(keyNum), small: '幸运数字', tone: 'key' },
      ...six.map((c, i) => ({ ...rects[i], num: c.num, amount: c.amount, icon: 'digit', big: String(c.num), small: fmt(c.amount), tone: 'ink' })),
    ];
    return { cells };
  },

  duel(tier, m, rng, unit) {
    const parts = m > 0 ? rng.pick(DUEL_PARTS[m]).slice() : [];
    const order = rng.shuffle([0, 1, 2]);
    const winAmt = [0, 0, 0];
    parts.forEach((p, i) => { winAmt[order[i]] = p; });
    const rowH = (AREA.h - 24) / 3;
    const cells = [], labels = [], rows = [];
    for (let r = 0; r < 3; r++) {
      const y = AREA.y + r * (rowH + 12);
      let rival, you, amount;
      if (winAmt[r] > 0) {
        amount = nice(winAmt[r] * unit);
        rival = 10 + rng.int(60);
        you = rival + 1 + rng.int(25);
      } else {
        amount = nice(rng.pick(DUEL_DECOY) * unit);
        rival = 20 + rng.int(70);
        you = rng.next() < 0.5 ? rival - rng.int(2) : rival - 2 - rng.int(15); // 一半的输局只差 0–1 点
      }
      rows.push({ amount });
      cells.push({ x: AREA.x, y, w: 200, h: rowH, row: r, side: 'r', val: rival, icon: 'digit', big: String(rival), small: '对手', tone: 'cool' });
      cells.push({ x: AREA.x + 212, y, w: 200, h: rowH, row: r, side: 'u', val: you, icon: 'digit', big: String(you), small: '你', tone: 'warm' });
      labels.push({ kind: 'prize', x: AREA.x + 424, y, w: AREA.w - 424, h: rowH, text: fmt(amount), sub: '本局奖金', row: r });
    }
    return { cells, labels, rows };
  },

  lines(tier, m, rng, unit) {
    const mask = rng.pick(LINE_BUCKETS[LINE_CLASS[m] ?? 0]);
    const rects = gridRects(3, 3, { x: AREA.x, y: AREA.y, w: 392, h: AREA.h });
    const cells = rects.map((r, i) => (((mask >> i) & 1)
      ? { ...r, on: true, icon: 'node', big: '', small: '', tone: 'gold' }
      : { ...r, on: false, icon: 'off', big: '', small: '', tone: 'mute' }));
    const linePay = {};
    for (const k in LINE_PAY) linePay[k] = nice(LINE_PAY[k] * unit);
    const labels = [{
      kind: 'legend', x: AREA.x + 404, y: AREA.y, w: AREA.w - 404, h: AREA.h,
      rows: [['1 线', fmt(linePay[1])], ['2 线', fmt(linePay[2])], ['3 线', fmt(linePay[3])], ['4 线以上', fmt(linePay[4])], ['九格全亮', fmt(linePay[8])]],
    }];
    return { cells, labels, linePay };
  },

  multi(tier, m, rng, unit) {
    const items = [];
    if (m > 0) {
      const [prod, mults] = rng.pick(MULT_SETS.filter(([p]) => m / p >= 0.2));
      const base = m / prod;
      const split = base >= 1 && rng.next() < 0.5 ? [0.6, 0.4] : [1];
      for (const f of split) items.push({ amount: nice(base * f * unit) });
      for (const k of mults) items.push({ mult: k });
    } else {
      const n = rng.int(3); // 没有电量，倍率再大也是空
      for (let i = 0; i < n; i++) items.push({ mult: rng.pick([2, 3, 5]) });
    }
    while (items.length < 8) items.push({});
    rng.shuffle(items);
    const cells = gridRects(4, 2).map((r, i) => {
      const it = items[i];
      if (it.amount) return { ...r, amount: it.amount, mult: 1, icon: 'bolt', big: fmt(it.amount), small: '电量', tone: 'gold' };
      if (it.mult) return { ...r, amount: 0, mult: it.mult, icon: 'boost', big: '×' + it.mult, small: '倍率', tone: 'key' };
      return { ...r, amount: 0, mult: 1, icon: 'dead', big: '', small: '空', tone: 'mute' };
    });
    return { cells };
  },

  final() {
    return { cells: [{ ...AREA, icon: 'switch', big: '', small: '', tone: 'final' }] };
  },
};

// ---------- 判奖：只看卡上印了什么，和出卡时的打算无关 ----------
export function evaluateCard(card) {
  const cells = card.cells;
  const winSet = new Set();
  let payout = 0;
  switch (card.rule) {
    case 'find':
      cells.forEach((c, i) => { if (c.amount > 0) { payout += c.amount; winSet.add(i); } });
      break;
    case 'match3': {
      const by = new Map();
      cells.forEach((c, i) => { if (!by.has(c.amount)) by.set(c.amount, []); by.get(c.amount).push(i); });
      for (const [amount, idx] of by) if (idx.length >= 3) { payout += amount; idx.forEach(i => winSet.add(i)); }
      break;
    }
    case 'key': {
      const k = cells.findIndex(c => c.key);
      cells.forEach((c, i) => { if (!c.key && c.num === cells[k].num) { payout += c.amount; winSet.add(i); } });
      if (winSet.size) winSet.add(k);
      break;
    }
    case 'duel':
      card.rows.forEach((row, r) => {
        const a = cells.findIndex(c => c.row === r && c.side === 'r');
        const b = cells.findIndex(c => c.row === r && c.side === 'u');
        if (cells[b].val > cells[a].val) { payout += row.amount; winSet.add(a); winSet.add(b); }
      });
      break;
    case 'lines': {
      let n = 0;
      for (const l of LINES) if (l.every(i => cells[i].on)) { n++; l.forEach(i => winSet.add(i)); }
      payout = n >= 8 ? card.linePay[8] : n >= 4 ? card.linePay[4] : n > 0 ? card.linePay[n] : 0;
      break;
    }
    case 'multi': {
      let sum = 0, prod = 1;
      cells.forEach(c => { if (c.amount > 0) sum += c.amount; if (c.mult > 1) prod *= c.mult; });
      payout = sum * prod;
      if (payout > 0) cells.forEach((c, i) => { if (c.amount > 0 || c.mult > 1) winSet.add(i); });
      break;
    }
    case 'final':
      return { payout: 0, win: true, winCells: [0] };
    default:
      break;
  }
  if (card.boost > 1) payout *= card.boost;      // 高压卡：卡头印着 ×3
  return { payout, win: payout > 0, winCells: [...winSet].sort((a, b) => a - b) };
}

// charged：高压卡，必中，奖金乘 config.chargedMult。mult：指定中奖表里的某个倍数（自测和演示用）。
export function generateCard(tier, { luck = 0, rng, forceWin = false, serial = 0, charged = false, mult = null, minMult = 0 } = {}) {
  const unit = tier.cost || 1;
  const fixed = mult != null && tier.table.some(e => e[0] === mult);
  const m = tier.rule === 'final' ? 1 : fixed ? mult : rollMult(tier, luck, rng, forceWin || charged, minMult);
  const built = GEN[tier.rule](tier, m, rng, unit);
  const boosted = charged && tier.rule !== 'final';
  const card = {
    tierId: tier.id, rule: tier.rule, cost: tier.cost, unit, serial, intended: m,
    charged: boosted, boost: boosted ? config.chargedMult : 1,
    cells: built.cells, labels: built.labels || [], rows: built.rows || null, linePay: built.linePay || null,
  };
  const res = evaluateCard(card);
  card.payout = res.payout;
  card.win = res.win;
  card.winCells = res.winCells;
  return card;
}

// ---------- 刮开判定 ----------
// 网格每个点记 0–255 的“刮掉程度”，过半算刮开；一格刮开的点够多就整格揭开。
export function createBoard(card) {
  const { gridW: GW, gridH: GH, cardW, cardH } = config;
  const sx = cardW / GW, sy = cardH / GH;
  const cellOf = new Int8Array(GW * GH).fill(-1);
  const total = new Array(card.cells.length).fill(0);
  card.cells.forEach((c, k) => {
    const i0 = Math.max(0, Math.ceil((c.x + 1) / sx - 0.5)), i1 = Math.min(GW - 1, Math.floor((c.x + c.w - 1) / sx - 0.5));
    const j0 = Math.max(0, Math.ceil((c.y + 1) / sy - 0.5)), j1 = Math.min(GH - 1, Math.floor((c.y + c.h - 1) / sy - 0.5));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { cellOf[j * GW + i] = k; total[k]++; }
  });
  let totalPts = 0;
  for (const t of total) totalPts += t;
  return {
    grid: new Uint8Array(GW * GH), cellOf, total, totalPts,
    revealed: new Array(card.cells.length).fill(0),
    open: new Array(card.cells.length).fill(false),
    openCount: 0,
  };
}

// 整格揭开，返回这一下新刮开的点数。
export function openCell(board, k) {
  if (board.open[k]) return 0;
  let removed = 0;
  const { grid, cellOf } = board;
  for (let idx = 0; idx < grid.length; idx++) {
    if (cellOf[idx] !== k) continue;
    if (grid[idx] < 128) removed++;
    grid[idx] = 255;
  }
  board.revealed[k] = board.total[k];
  board.open[k] = true;
  board.openCount++;
  return removed;
}

// 在卡面 (cx, cy) 处刮一下：半径 r，力度 s（0–1）。
// 返回 hit（碰到多少个还盖着涂层的点）、removed（新刮开多少点）、opened（这一下揭开了哪些格）。
export function stampBoard(board, cx, cy, r, s) {
  const { gridW: GW, gridH: GH, cardW, cardH } = config;
  const sx = cardW / GW, sy = cardH / GH;
  const { grid, cellOf, open, revealed, total } = board;
  const i0 = Math.max(0, Math.floor((cx - r) / sx)), i1 = Math.min(GW - 1, Math.ceil((cx + r) / sx));
  const j0 = Math.max(0, Math.floor((cy - r) / sy)), j1 = Math.min(GH - 1, Math.ceil((cy + r) / sy));
  let hit = 0, removed = 0;
  const touched = [];
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const idx = j * GW + i, k = cellOf[idx];
      if (k < 0 || open[k]) continue;
      const before = grid[idx];
      if (before >= 255) continue;
      const d = Math.hypot((i + 0.5) * sx - cx, (j + 0.5) * sy - cy) / r;
      if (d >= 1) continue;
      let f = 1;
      if (d > 0.55) { const t = (d - 0.55) / 0.45; f = 1 - t * t * (3 - 2 * t); }
      const after = Math.min(255, before + 255 * s * f);
      if (after <= before) continue;
      grid[idx] = after;
      hit++;
      if (before < 128 && after >= 128) { revealed[k]++; removed++; if (!touched.includes(k)) touched.push(k); }
    }
  }
  const opened = [];
  for (const k of touched) {
    if (revealed[k] / total[k] >= config.cellRevealAt) { removed += openCell(board, k); opened.push(k); }
  }
  return { hit, removed, opened };
}

// ---------- 价格和手感公式 ----------
export function upgradeCost(kind, level) {
  const u = upgrades[kind];
  if (!u || level >= u.max) return null;
  return nice(u.base * Math.pow(u.growth, level));
}

export function scratchStrength(edgeLevel, hardness) {
  return Math.max(config.minStrength, Math.min(1, Math.pow((edgeLevel + 1) / hardness, 1.4)));
}

export const scratchRadius = sizeLevel => config.baseRadius + config.radiusStep * sizeLevel;
// n 是已经连上的张数减一：第一张 0，第二张 1……最多算到第 comboMax 张
export const comboMult = n => 1 + config.comboStep * Math.min(Math.max(n, 0), config.comboMax - 1);
