// 刮出火花 · 卡面绘制。所有图案都用 Canvas 2D 现画，不用图片素材，也不用系统表情符号。
// drawFace 画印在卡上的内容（黑底霓虹），drawCoat 画涂层的形状和花纹（给着色器用），drawFoil2D 给兼容渲染用。
import { config, foils } from './config.js';
import { fmt, LINES } from './rules.js';

const TAU = Math.PI * 2;
const FACE_SCALE = 2;
const COAT_SCALE = 1.6;
export const FACE_W = config.cardW * FACE_SCALE, FACE_H = config.cardH * FACE_SCALE;
export const COAT_W = Math.round(config.cardW * COAT_SCALE), COAT_H = Math.round(config.cardH * COAT_SCALE);
const FONT = '"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans CJK SC",system-ui,sans-serif';
const NUM = '"Avenir Next Condensed","DIN Condensed","Bahnschrift","Roboto Condensed","Arial Narrow",Impact,' + FONT;   // 数字用窄体
const CELL = '#15122a';      // 格子的底色
const TEXT = '#f3f1ff';
const SOFT = '#c4c0e2';
const DIM = '#8f8ab0';
const MUTE = '#5d5978';
const HOT = '#e9ff3a';       // 高压卡和大奖用的警示黄
const COOL = '#7fd8ff';      // 对手的点数
// 三连卡六种图案各自的颜色（图案和颜色都对上才算同一种）
const M3_HUE = { smile: '#ffe14a', heart: '#ff3fa4', flame: '#ff8a3d', star: '#2ee6ff', gem: '#b8ff3c', crown: '#c59bff' };
// 每种玩法在卡头和卡架上用的小图标
export const BADGE = { find: 'bolt', match3: 'star', key: 'seven', duel: 'versus', lines: 'grid', multi: 'boost', final: 'power' };
const STAMP = ['没电', '来电', '带劲', '爆表'];

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function mixHex(a, b, t) {
  const x = hexToRgb(a), y = hexToRgb(b);
  return '#' + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('');
}
function withAlpha(hex, a) {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r},${g},${b},${a})`;
}

function rr(g, x, y, w, h, r) {
  g.beginPath();
  g.roundRect(x, y, w, h, r);
}
const scaleOf = g => { const m = g.getTransform(); return Math.hypot(m.a, m.b); };   // 光晕的模糊半径不跟着缩放走，要自己乘

// 霓虹灯管：一道带光晕的粗线，上面再压一道偏白的细线
function neon(g, path, color, width, glow = 2.4) {
  g.save();
  g.lineCap = 'round'; g.lineJoin = 'round';
  g.shadowColor = color; g.shadowBlur = width * glow * scaleOf(g);
  g.strokeStyle = color; g.lineWidth = width;
  path(); g.stroke();
  g.shadowBlur = 0; g.shadowColor = 'transparent';
  g.strokeStyle = mixHex(color, '#ffffff', 0.6); g.lineWidth = Math.max(0.8, width * 0.36);
  path(); g.stroke();
  g.restore();
}
// 没通电的线：不发光
function dull(g, path, color, width) {
  g.save();
  g.lineCap = 'round'; g.lineJoin = 'round';
  g.strokeStyle = color; g.lineWidth = width;
  path(); g.stroke();
  g.restore();
}
function poly(g, pts, s, close = true) {
  g.beginPath();
  pts.forEach(([x, y], i) => (i ? g.lineTo(x * s, y * s) : g.moveTo(x * s, y * s)));
  if (close) g.closePath();
}

// y 是文字的竖直中心。num：用窄体；italic：斜体；glow：发光半径；back：错位套印的底色。
function text(g, str, x, y, size, color, { weight = 800, align = 'center', maxW = 0, num = false, italic = false, glow = 0, back = null, spacing = 0 } = {}) {
  const fam = num ? NUM : FONT, style = italic ? 'italic ' : '';
  let px = size;
  g.font = `${style}${weight} ${px}px ${fam}`;
  if (spacing && 'letterSpacing' in g) g.letterSpacing = spacing + 'px';
  if (maxW > 0) {
    const w = g.measureText(str).width;
    if (w > maxW) { px = Math.max(8, Math.floor(size * maxW / w)); g.font = `${style}${weight} ${px}px ${fam}`; }
  }
  g.textAlign = align;
  g.textBaseline = 'alphabetic';
  const by = y + px * 0.36;
  if (back) { g.fillStyle = back; g.fillText(str, x + px * 0.07, by + px * 0.07); }
  if (glow > 0) { g.shadowColor = color; g.shadowBlur = glow * scaleOf(g); }
  g.fillStyle = color;
  g.fillText(str, x, by);
  g.shadowBlur = 0; g.shadowColor = 'transparent';
  if (glow > 0) { g.fillStyle = mixHex(color, '#ffffff', 0.45); g.fillText(str, x, by); }   // 发光的字再压一层偏白的字芯，保证看得清
  if (spacing && 'letterSpacing' in g) g.letterSpacing = '0px';
  return px;
}

// ---------- 图标：都画在以 (0,0) 为中心、边长 s 的方框里。c1 主色，c2 辅色 ----------
const BOLT = [[0.14, -0.46], [-0.24, 0.06], [-0.02, 0.06], [-0.14, 0.46], [0.26, -0.1], [0.03, -0.1]];
const ICON = {
  bolt(g, s, c1) {
    poly(g, BOLT, s); g.fillStyle = withAlpha(c1, 0.24); g.fill();
    neon(g, () => poly(g, BOLT, s), c1, s * 0.055);
  },
  dead(g, s, c1) {   // 空电池
    dull(g, () => rr(g, -0.32 * s, -0.17 * s, 0.56 * s, 0.34 * s, 0.06 * s), c1, s * 0.05);
    g.fillStyle = c1; rr(g, 0.27 * s, -0.07 * s, 0.07 * s, 0.14 * s, 0.02 * s); g.fill();
    dull(g, () => { g.beginPath(); g.moveTo(-0.18 * s, 0.3 * s); g.lineTo(0.1 * s, -0.3 * s); }, c1, s * 0.05);
  },
  smile(g, s, c1) {
    const w = s * 0.055;
    neon(g, () => { g.beginPath(); g.arc(0, 0, s * 0.36, 0, TAU); }, c1, w);
    neon(g, () => { g.beginPath(); g.moveTo(-s * 0.13, -s * 0.13); g.lineTo(-s * 0.13, -s * 0.04); g.moveTo(s * 0.13, -s * 0.13); g.lineTo(s * 0.13, -s * 0.04); }, c1, w);
    neon(g, () => { g.beginPath(); g.arc(0, s * 0.02, s * 0.2, Math.PI * 0.15, Math.PI * 0.85); }, c1, w);
  },
  heart(g, s, c1) {
    const p = () => {
      g.beginPath(); g.moveTo(0, s * 0.34);
      g.bezierCurveTo(-s * 0.52, s * 0.02, -s * 0.34, -s * 0.42, 0, -s * 0.14);
      g.bezierCurveTo(s * 0.34, -s * 0.42, s * 0.52, s * 0.02, 0, s * 0.34);
      g.closePath();
    };
    p(); g.fillStyle = withAlpha(c1, 0.22); g.fill();
    neon(g, p, c1, s * 0.055);
  },
  flame(g, s, c1) {
    const p = () => {
      g.beginPath(); g.moveTo(0, -s * 0.42);
      g.bezierCurveTo(s * 0.06, -s * 0.2, s * 0.32, -s * 0.08, s * 0.27, s * 0.16);
      g.bezierCurveTo(s * 0.23, s * 0.34, s * 0.1, s * 0.42, 0, s * 0.42);
      g.bezierCurveTo(-s * 0.14, s * 0.42, -s * 0.28, s * 0.32, -s * 0.28, s * 0.14);
      g.bezierCurveTo(-s * 0.28, -s * 0.02, -s * 0.16, -s * 0.1, -s * 0.12, -s * 0.2);
      g.bezierCurveTo(-s * 0.08, -s * 0.1, -s * 0.04, -s * 0.06, 0, -s * 0.08);
      g.bezierCurveTo(-s * 0.06, -s * 0.2, -s * 0.04, -s * 0.32, 0, -s * 0.42);
      g.closePath();
    };
    p(); g.fillStyle = withAlpha(c1, 0.22); g.fill();
    neon(g, p, c1, s * 0.055);
    neon(g, () => {
      g.beginPath(); g.moveTo(0, s * 0.3);
      g.bezierCurveTo(-s * 0.14, s * 0.26, -s * 0.08, s * 0.12, 0, s * 0.06);
      g.bezierCurveTo(s * 0.08, s * 0.12, s * 0.14, s * 0.26, 0, s * 0.3);
    }, c1, s * 0.032);
  },
  star(g, s, c1) {
    const p = () => {
      g.beginPath();
      for (let i = 0; i < 10; i++) { const a = i * TAU / 10 - Math.PI / 2, r = (i % 2 ? 0.17 : 0.41) * s; g.lineTo(Math.cos(a) * r, Math.sin(a) * r + s * 0.02); }
      g.closePath();
    };
    p(); g.fillStyle = withAlpha(c1, 0.22); g.fill();
    neon(g, p, c1, s * 0.055);
  },
  gem(g, s, c1) {
    const pts = [[-0.37, -0.12], [-0.2, -0.34], [0.2, -0.34], [0.37, -0.12], [0, 0.39]];
    poly(g, pts, s); g.fillStyle = withAlpha(c1, 0.22); g.fill();
    neon(g, () => poly(g, pts, s), c1, s * 0.055);
    neon(g, () => { g.beginPath(); g.moveTo(-0.37 * s, -0.12 * s); g.lineTo(0.37 * s, -0.12 * s); g.moveTo(-0.13 * s, -0.12 * s); g.lineTo(0, 0.39 * s); g.lineTo(0.13 * s, -0.12 * s); }, c1, s * 0.03);
  },
  crown(g, s, c1) {
    const pts = [[-0.38, 0.28], [-0.38, -0.18], [-0.18, 0.04], [0, -0.32], [0.18, 0.04], [0.38, -0.18], [0.38, 0.28]];
    poly(g, pts, s); g.fillStyle = withAlpha(c1, 0.22); g.fill();
    neon(g, () => poly(g, pts, s), c1, s * 0.055);
    g.save(); g.fillStyle = mixHex(c1, '#ffffff', 0.5); g.shadowColor = c1; g.shadowBlur = s * 0.12 * scaleOf(g);
    for (const [x, y] of [[-0.38, -0.27], [0, -0.42], [0.38, -0.27]]) { g.beginPath(); g.arc(x * s, y * s, s * 0.05, 0, TAU); g.fill(); }
    g.restore();
  },
  node(g, s, c1, c2) {   // 亮着的灯
    neon(g, () => { g.beginPath(); g.arc(0, 0, s * 0.3, 0, TAU); }, c1, s * 0.06);
    g.save(); g.shadowColor = c2; g.shadowBlur = s * 0.3 * scaleOf(g); g.fillStyle = c2;
    g.beginPath(); g.arc(0, 0, s * 0.16, 0, TAU); g.fill(); g.restore();
    g.fillStyle = '#ffffff'; g.beginPath(); g.arc(0, 0, s * 0.075, 0, TAU); g.fill();
  },
  off(g, s, c1) {        // 没亮的灯
    dull(g, () => { g.beginPath(); g.arc(0, 0, s * 0.15, 0, TAU); }, c1, s * 0.045);
  },
  boost(g, s, c1) {      // 倍率：两道向上的箭头
    neon(g, () => {
      g.beginPath();
      g.moveTo(-0.27 * s, 0.0); g.lineTo(0, -0.27 * s); g.lineTo(0.27 * s, 0.0);
      g.moveTo(-0.27 * s, 0.3 * s); g.lineTo(0, 0.03 * s); g.lineTo(0.27 * s, 0.3 * s);
    }, c1, s * 0.075);
  },
  power(g, s, c1, c2) {  // 电源开关
    neon(g, () => { g.beginPath(); g.arc(0, s * 0.04, s * 0.32, -Math.PI * 0.5 + 0.62, Math.PI * 1.5 - 0.62); }, c2, s * 0.075);
    neon(g, () => { g.beginPath(); g.moveTo(0, -s * 0.4); g.lineTo(0, s * 0.02); }, c1, s * 0.075);
  },
  grid(g, s, c1, c2) {   // 九宫格，中间一行连成线
    g.fillStyle = withAlpha(c1, 0.55);
    for (const y of [-0.27, 0.27]) for (const x of [-0.27, 0, 0.27]) { g.beginPath(); g.arc(x * s, y * s, s * 0.055, 0, TAU); g.fill(); }
    neon(g, () => { g.beginPath(); g.moveTo(-0.27 * s, 0); g.lineTo(0.27 * s, 0); }, c2, s * 0.06);
    g.fillStyle = '#ffffff';
    for (const x of [-0.27, 0, 0.27]) { g.beginPath(); g.arc(x * s, 0, s * 0.06, 0, TAU); g.fill(); }
  },
  seven(g, s, c1, c2) {
    text(g, '7', -s * 0.02, s * 0.02, s * 0.92, c2, { num: true, italic: true, weight: 900, glow: s * 0.14, back: withAlpha(c1, 0.9) });
  },
  versus(g, s, c1, c2) {
    text(g, 'VS', -s * 0.02, s * 0.02, s * 0.62, c2, { num: true, italic: true, weight: 900, glow: s * 0.12, back: withAlpha(c1, 0.9) });
  },
};

function icon(g, name, cx, cy, s, c1, c2) {
  const fn = ICON[name];
  if (!fn) return;
  g.save(); g.translate(cx, cy); fn(g, s, c1, c2 || c1); g.restore();
}

// ---------- 涂层下面印的一格 ----------
function drawSwitch(g, cell, state) {   // 终局卡：一整格的「全场通电」
  const { x, y, w, h } = cell, cx = x + w / 2, cy = y + h / 2;
  rr(g, x, y, w, h, 14); g.fillStyle = '#100e22'; g.fill();
  g.save(); rr(g, x, y, w, h, 14); g.clip();
  g.translate(cx, cy);
  for (let i = 0; i < 28; i++) {
    g.rotate(TAU / 28);
    g.fillStyle = i % 2 ? 'rgba(233,255,58,0.11)' : 'rgba(46,230,255,0.08)';
    g.beginPath(); g.moveTo(0, 0); g.lineTo(w, -w * 0.056); g.lineTo(w, w * 0.056); g.closePath(); g.fill();
  }
  g.restore();
  icon(g, 'power', x + w * 0.21, cy, h * 0.62, '#ffffff', HOT);
  text(g, '全场通电', x + w * 0.62, cy - 12, 62, '#ffffff', { weight: 900, glow: 14, back: '#ff3fa4', maxW: w * 0.56 });
  text(g, 'MAIN SWITCH ON', x + w * 0.62, cy + 44, 15, HOT, { num: true, weight: 700, spacing: 5 });
  neon(g, () => rr(g, x + 2, y + 2, w - 4, h - 4, 12), state === 'win' ? HOT : '#ffffff', 3);
}

function drawCell(g, cell, tier, card, state) {
  if (cell.icon === 'switch') { drawSwitch(g, cell, state); return; }
  const { x, y, w, h } = cell, A = tier.inkA, B = tier.inkB;
  const cx = x + w / 2, cy = y + h / 2, mute = cell.tone === 'mute', win = state === 'win';
  rr(g, x, y, w, h, 14); g.fillStyle = win ? mixHex(CELL, B, 0.11) : CELL; g.fill();
  g.save(); rr(g, x, y, w, h, 14); g.clip();          // 很淡的斜纹底
  g.strokeStyle = mute ? 'rgba(255,255,255,0.03)' : withAlpha(A, 0.075); g.lineWidth = 6;
  g.beginPath();
  for (let d = -h; d < w + h; d += 22) { g.moveTo(x + d, y + h); g.lineTo(x + d + h, y); }
  g.stroke(); g.restore();
  if (!win) { g.strokeStyle = mute ? withAlpha(MUTE, 0.5) : withAlpha(A, 0.6); g.lineWidth = 1.5; rr(g, x + 0.75, y + 0.75, w - 1.5, h - 1.5, 13.5); g.stroke(); }
  const numOpt = { num: true, italic: true, weight: 900 };
  switch (card.rule) {
    case 'find':
      if (cell.amount > 0) {
        icon(g, 'bolt', cx, cy - h * 0.15, Math.min(w, h) * 0.56, B);
        text(g, '+' + cell.big, cx, cy + h * 0.24, 44, B, { ...numOpt, glow: 9, maxW: w - 24 });
        text(g, cell.small, cx, cy + h * 0.39, 14, DIM, { weight: 600 });
      } else {
        icon(g, 'dead', cx, cy - h * 0.07, Math.min(w, h) * 0.5, MUTE);
        text(g, cell.small, cx, cy + h * 0.24, 16, MUTE, { weight: 700 });
      }
      break;
    case 'match3':
      icon(g, cell.icon, cx, cy - h * 0.15, h * 0.52, M3_HUE[cell.icon] || A);
      text(g, cell.big, cx, cy + h * 0.31, 27, win ? B : TEXT, { ...numOpt, glow: win ? 8 : 0, maxW: w - 18 });
      break;
    case 'key':
      if (cell.key) {
        text(g, cell.small, cx, y + 26, 14, SOFT, { weight: 700, spacing: 2 });
        neon(g, () => { g.beginPath(); g.arc(cx, cy + 10, w * 0.37, 0, TAU); }, B, 3.2);
        text(g, cell.big, cx - 3, cy + 12, 104, B, { ...numOpt, glow: 16, back: withAlpha(A, 0.85) });
      } else {
        text(g, cell.big, cx - 2, cy - h * 0.13, 54, win ? B : TEXT, { ...numOpt, glow: win ? 12 : 0 });
        text(g, cell.small, cx, cy + h * 0.32, 21, win ? TEXT : B, { ...numOpt, weight: 800, maxW: w - 14 });
      }
      break;
    case 'duel': {
      const col = cell.side === 'r' ? COOL : A;
      text(g, cell.small, x + 16, cy, 14, SOFT, { align: 'left', weight: 700 });
      text(g, cell.big, x + w * 0.63, cy + 1, 50, col, { ...numOpt, glow: win ? 12 : 5, maxW: w * 0.56 });
      break;
    }
    case 'lines':
      if (cell.on) icon(g, 'node', cx, cy, h * 0.86, A, B); else icon(g, 'off', cx, cy, h * 0.86, MUTE);
      break;
    case 'multi':
      if (cell.mult > 1) {
        icon(g, 'boost', cx, cy - h * 0.17, h * 0.42, B);
        text(g, cell.big, cx - 2, cy + h * 0.25, 40, B, { ...numOpt, glow: 9, maxW: w - 14 });
      } else if (cell.amount > 0) {
        icon(g, 'bolt', cx, cy - h * 0.16, h * 0.5, A);
        text(g, cell.big, cx, cy + h * 0.27, 26, TEXT, { ...numOpt, maxW: w - 14 });
      } else {
        icon(g, 'dead', cx, cy - h * 0.06, h * 0.5, MUTE);
        text(g, cell.small, cx, cy + h * 0.31, 15, MUTE, { weight: 700 });
      }
      break;
    default:
      break;
  }
  if (win) neon(g, () => rr(g, x + 2, y + 2, w - 4, h - 4, 12), B, 3);
  else if (state === 'lose') { g.fillStyle = 'rgba(7,6,15,0.58)'; rr(g, x, y, w, h, 14); g.fill(); }
}

function drawLabel(g, label, tier, card, result) {
  const { x, y, w, h } = label, A = tier.inkA, B = tier.inkB;
  if (label.kind === 'prize') {
    const won = result && card.winCells.some(i => card.cells[i].row === label.row);
    g.strokeStyle = withAlpha(A, 0.55); g.lineWidth = 1.5; g.setLineDash([3, 4]);
    g.beginPath(); g.moveTo(x - 8, y + h / 2); g.lineTo(x + 10, y + h / 2); g.stroke(); g.setLineDash([]);
    rr(g, x + 14, y + 4, w - 14, h - 8, 12); g.fillStyle = won ? withAlpha(B, 0.2) : 'rgba(255,255,255,0.04)'; g.fill();
    if (won) neon(g, () => rr(g, x + 15, y + 5, w - 16, h - 10, 11), B, 2.4);
    const mid = x + 14 + (w - 14) / 2;
    text(g, label.sub, mid, y + h * 0.27, 12, DIM, { weight: 600 });
    text(g, label.text, mid, y + h * 0.64, 29, result && !won ? MUTE : B, { num: true, italic: true, weight: 900, glow: won ? 10 : 0, maxW: w - 30 });
  } else if (label.kind === 'legend') {
    rr(g, x, y, w, h, 14); g.fillStyle = 'rgba(255,255,255,0.04)'; g.fill();
    g.strokeStyle = withAlpha(A, 0.45); g.lineWidth = 1.5; rr(g, x + 0.75, y + 0.75, w - 1.5, h - 1.5, 13.5); g.stroke();
    text(g, '连线奖金', x + w / 2, y + 25, 15, A, { weight: 800, spacing: 2 });
    let n = 0;
    for (const l of LINES) if (l.every(i => card.cells[i].on)) n++;
    const hit = result && n > 0 ? (n >= 8 ? 4 : n >= 4 ? 3 : n - 1) : -1;
    label.rows.forEach((row, i) => {
      const yy = y + 64 + i * 42, on = i === hit;
      if (on) { rr(g, x + 6, yy - 17, w - 12, 34, 8); g.fillStyle = withAlpha(B, 0.22); g.fill(); }
      text(g, row[0], x + 16, yy, 14, on ? TEXT : SOFT, { align: 'left', weight: 600 });
      text(g, row[1], x + w - 16, yy, 20, on ? B : TEXT, { align: 'right', num: true, italic: true, weight: 900, glow: on ? 8 : 0, maxW: w - 96 });
      if (i < label.rows.length - 1) { g.strokeStyle = 'rgba(255,255,255,0.08)'; g.lineWidth = 1; g.beginPath(); g.moveTo(x + 14, yy + 21); g.lineTo(x + w - 14, yy + 21); g.stroke(); }
    });
  }
}

// 结算后盖在右上角的章
function drawStamp(g, result) {
  const label = result.goal ? '通电' : STAMP[result.win ? result.size || 1 : 0];
  const color = !result.win ? MUTE : result.size >= 3 || result.goal ? '#ffffff' : HOT;
  g.save();
  g.translate(config.cardW - 94, 48); g.rotate(-0.12);
  rr(g, -64, -27, 128, 54, 9); g.fillStyle = result.win ? withAlpha(HOT, 0.14) : 'rgba(255,255,255,0.03)'; g.fill();
  if (result.win) neon(g, () => rr(g, -64, -27, 128, 54, 9), color === '#ffffff' ? HOT : color, 3);
  else dull(g, () => rr(g, -64, -27, 128, 54, 9), MUTE, 2.5);
  text(g, label, 0, 1, 30, color, { weight: 900, glow: result.win ? 12 : 0, back: result.win ? '#ff3fa4' : null, spacing: 3 });
  g.restore();
}

// card: rules.js 生成的卡；result 传入后画出中奖高亮和右上角的章。
export function drawFace(card, tier, result = null, target = null) {
  const cv = target || makeCanvas(FACE_W, FACE_H);
  const g = cv.getContext('2d');
  g.setTransform(FACE_SCALE, 0, 0, FACE_SCALE, 0, 0);
  g.globalAlpha = 1; g.globalCompositeOperation = 'source-over'; g.shadowBlur = 0; g.setLineDash([]);
  const W = config.cardW, H = config.cardH, A = tier.inkA, B = tier.inkB;
  // 底色、两角的色晕、细网格
  const base = g.createLinearGradient(0, 0, W, H);
  base.addColorStop(0, '#0e0c1e'); base.addColorStop(1, '#07060f');
  g.fillStyle = base; g.fillRect(0, 0, W, H);
  let halo = g.createRadialGradient(W * 0.94, 0, 0, W * 0.94, 0, 340);
  halo.addColorStop(0, withAlpha(A, 0.3)); halo.addColorStop(1, withAlpha(A, 0));
  g.fillStyle = halo; g.fillRect(0, 0, W, H);
  halo = g.createRadialGradient(0, H, 0, 0, H, 300);
  halo.addColorStop(0, withAlpha(B, 0.15)); halo.addColorStop(1, withAlpha(B, 0));
  g.fillStyle = halo; g.fillRect(0, 0, W, H);
  g.strokeStyle = 'rgba(255,255,255,0.035)'; g.lineWidth = 1;
  g.beginPath();
  for (let x = 16; x < W; x += 32) { g.moveTo(x, 0); g.lineTo(x, H); }
  for (let y = 12; y < H; y += 32) { g.moveTo(0, y); g.lineTo(W, y); }
  g.stroke();
  // 右上角的印刷网点
  for (let r = 0; r < 6; r++) for (let c = 0; c < 15; c++) {
    const fade = 1 - Math.hypot(c, r * 1.5) / 15, rad = 4.8 * fade;
    if (rad < 0.5) continue;
    g.fillStyle = withAlpha(A, 0.3 * fade);
    g.beginPath(); g.arc(W - 13 - c * 13, 17 + r * 13, rad, 0, TAU); g.fill();
  }
  // 顶边：普通卡是一条渐变色带，高压卡是黄黑警示纹
  if (card.charged) {
    g.save(); g.beginPath(); g.rect(0, 0, W, 9); g.clip();
    g.fillStyle = HOT; g.fillRect(0, 0, W, 9);
    g.strokeStyle = '#0b0a16'; g.lineWidth = 7; g.beginPath();
    for (let x = -12; x < W + 12; x += 18) { g.moveTo(x, 12); g.lineTo(x + 12, -3); }
    g.stroke(); g.restore();
  } else {
    const band = g.createLinearGradient(0, 0, W, 0);
    band.addColorStop(0, A); band.addColorStop(1, B);
    g.fillStyle = band; g.fillRect(0, 0, W, 6);
  }
  // 徽标、英文小标、卡名、玩法
  rr(g, 24, 22, 60, 60, 14); g.fillStyle = withAlpha(A, 0.13); g.fill();
  neon(g, () => rr(g, 24, 22, 60, 60, 14), A, 2.2);
  icon(g, BADGE[card.rule], 54, 52, 42, A, B);
  text(g, tier.en, 101, 24, 11, B, { align: 'left', num: true, weight: 700, spacing: 3 });
  text(g, tier.name, 100, 50, 34, TEXT, { align: 'left', weight: 900, back: withAlpha(A, 0.95), maxW: 250 });
  text(g, tier.hint, 100, 80, 14, SOFT, { align: 'left', weight: 600, maxW: 330 });
  // 右上：售价（高压卡换成「高压 ×3」的牌子），下面是卡号
  const price = card.cost > 0 ? `售价 ${fmt(card.cost)} 电` : '免费';
  const serial = 'NO.' + String(card.serial).padStart(5, '0');
  if (!result) {
    if (card.charged) {
      g.save(); g.shadowColor = HOT; g.shadowBlur = 14 * FACE_SCALE; g.fillStyle = HOT;
      poly(g, [[W - 178, 50], [W - 166, 20], [W - 22, 20], [W - 34, 50]], 1); g.fill(); g.restore();
      text(g, `高压 ×${card.boost}`, W - 100, 35, 21, '#0b0a16', { weight: 900, italic: true });
    } else {
      g.font = `800 14px ${FONT}`;
      const pw = g.measureText(price).width + 24;
      rr(g, W - 24 - pw, 22, pw, 26, 13); g.fillStyle = 'rgba(7,6,15,0.6)'; g.fill();
      g.strokeStyle = withAlpha(B, 0.7); g.lineWidth = 1.5; g.stroke();
      text(g, price, W - 24 - pw / 2, 35, 14, B, { weight: 800 });
    }
  }
  text(g, card.charged && !result ? `${price} · ${serial}` : serial, W - 24, 80, 11, DIM, { align: 'right', num: true, weight: 600, spacing: 1.5 });
  g.strokeStyle = withAlpha(A, 0.5); g.lineWidth = 1.5; g.setLineDash([2, 5]);
  g.beginPath(); g.moveTo(24, 95); g.lineTo(W - 24, 95); g.stroke(); g.setLineDash([]);
  // 格子和说明
  const winSet = new Set(card.winCells);
  card.cells.forEach((cell, i) => drawCell(g, cell, tier, card, result ? (winSet.has(i) ? 'win' : 'lose') : 'plain'));
  for (const label of card.labels) drawLabel(g, label, tier, card, result);
  text(g, '刮出火花 · SCRATCH SPARKS', W / 2, H - 11, 9, 'rgba(255,255,255,0.3)', { weight: 600, spacing: 3 });
  if (result) drawStamp(g, result);
  return cv;
}

// ---------- 涂层上的花纹：每种卡一种，中间一个「刮」字（高压卡是一道闪电） ----------
const PATTERN = [
  (g, c) => {              // 斜条纹
    g.lineWidth = 6; g.beginPath();
    for (let d = -c.h; d < c.w + c.h; d += 18) { g.moveTo(c.x + d, c.y + c.h); g.lineTo(c.x + d + c.h, c.y); }
    g.stroke();
  },
  (g, c) => {              // 四角星
    let row = 0;
    for (let y = c.y + 14; y < c.y + c.h + 10; y += 24, row++) for (let x = c.x + 10 + (row % 2) * 15; x < c.x + c.w + 12; x += 30) {
      g.beginPath();
      for (let i = 0; i < 8; i++) { const a = i * TAU / 8, r = i % 2 ? 2.6 : 9; g.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r); }
      g.closePath(); g.fill();
    }
  },
  (g, c) => {              // 圆点
    let row = 0;
    for (let y = c.y + 10; y < c.y + c.h + 8; y += 16, row++) for (let x = c.x + 8 + (row % 2) * 9; x < c.x + c.w + 8; x += 18) { g.beginPath(); g.arc(x, y, 4.6, 0, TAU); g.fill(); }
  },
  (g, c) => {              // 折线
    g.lineWidth = 4;
    for (let y = c.y + 8; y < c.y + c.h + 12; y += 18) {
      g.beginPath();
      for (let x = c.x - 4, k = 0; x < c.x + c.w + 14; x += 13, k++) g.lineTo(x, y + (k % 2 ? -6 : 6));
      g.stroke();
    }
  },
  (g, c, idx) => {         // 线路
    g.lineWidth = 3;
    let seed = (idx + 1) * 7919;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    for (let y = c.y + 12; y < c.y + c.h; y += 22) {
      let x = c.x + 6 + rnd() * 16;
      while (x < c.x + c.w - 8) {
        const x2 = Math.min(c.x + c.w - 6, x + 18 + rnd() * 44), up = rnd() < 0.5 ? -11 : 11;
        g.beginPath(); g.moveTo(x, y); g.lineTo(x2, y);
        if (rnd() < 0.6) g.lineTo(x2 + 8, y + up);
        g.stroke();
        g.beginPath(); g.arc(x, y, 3.6, 0, TAU); g.fill();
        x = x2 + 14 + rnd() * 14;
      }
    }
  },
  (g, c) => {              // 同心圆
    g.lineWidth = 5;
    const cx = c.x + c.w / 2, cy = c.y + c.h / 2, R = Math.hypot(c.w, c.h) / 2;
    for (let r = 12; r < R; r += 16) { g.beginPath(); g.arc(cx, cy, r, 0, TAU); g.stroke(); }
  },
  (g, c) => {              // 放射线
    const cx = c.x + c.w / 2, cy = c.y + c.h / 2, R = Math.hypot(c.w, c.h);
    for (let i = 0; i < 36; i += 2) {
      const a0 = i * TAU / 36, a1 = (i + 1) * TAU / 36;
      g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + Math.cos(a0) * R, cy + Math.sin(a0) * R); g.lineTo(cx + Math.cos(a1) * R, cy + Math.sin(a1) * R); g.closePath(); g.fill();
    }
  },
];

function coatPattern(g, cell, index, style, charged, line, glyph) {
  g.save();
  rr(g, cell.x, cell.y, cell.w, cell.h, 12); g.clip();
  g.strokeStyle = line; g.fillStyle = line; g.lineCap = 'round'; g.lineJoin = 'round';
  (PATTERN[style] || PATTERN[0])(g, cell, index);
  g.fillStyle = glyph;
  const cx = cell.x + cell.w / 2, cy = cell.y + cell.h / 2, size = Math.min(76, Math.min(cell.w, cell.h) * 0.5);
  if (charged) {
    g.translate(cx, cy); poly(g, BOLT, size * 1.25); g.fill();
  } else {
    g.textAlign = 'center'; g.textBaseline = 'alphabetic';
    g.font = `900 ${size}px ${FONT}`;
    g.fillText('刮', cx, cy + size * 0.36);
  }
  g.restore();
}

// 红色通道：哪里有涂层；绿色通道：涂层上的花纹深浅（着色器用它让镭射变色）。
export function drawCoat(card, tier, target = null) {
  const cv = target || makeCanvas(COAT_W, COAT_H);
  const g = cv.getContext('2d');
  g.setTransform(COAT_SCALE, 0, 0, COAT_SCALE, 0, 0);
  g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1; g.shadowBlur = 0;
  g.fillStyle = '#000'; g.fillRect(0, 0, config.cardW, config.cardH);
  g.fillStyle = 'rgb(255,0,0)';
  for (const c of card.cells) { rr(g, c.x - 1, c.y - 1, c.w + 2, c.h + 2, 13); g.fill(); }
  g.globalCompositeOperation = 'lighter';
  card.cells.forEach((c, i) => coatPattern(g, c, i, tier.foil, card.charged, 'rgb(0,150,0)', 'rgb(0,235,0)'));
  g.globalCompositeOperation = 'source-over';
  return cv;
}

// 兼容渲染（Canvas 2D）用的涂层图：直接画成带花纹和彩虹的金属色块。
export function drawFoil2D(card, tier, target = null) {
  const cv = target || makeCanvas(config.cardW, config.cardH);
  const g = cv.getContext('2d');
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1; g.shadowBlur = 0;
  g.clearRect(0, 0, cv.width, cv.height);
  const f = foils[tier.foil] || foils[0];
  const css = c => `rgb(${c.map(v => Math.round(v * 255)).join(',')})`;
  card.cells.forEach((c, i) => {
    const grad = g.createLinearGradient(c.x, c.y, c.x + c.w, c.y + c.h);
    grad.addColorStop(0, css(f.b)); grad.addColorStop(0.5, css(f.a)); grad.addColorStop(1, css(f.b));
    g.fillStyle = grad; rr(g, c.x - 1, c.y - 1, c.w + 2, c.h + 2, 13); g.fill();
    coatPattern(g, c, i, tier.foil, card.charged, 'rgba(10,8,26,0.17)', 'rgba(10,8,26,0.25)');
  });
  // 镭射：整张卡斜着铺一层彩虹，只落在有涂层的地方
  g.globalCompositeOperation = 'source-atop';
  const rainbow = g.createLinearGradient(0, 0, config.cardW, config.cardH * 0.55);
  const k = Math.min(1, f.irid + (card.charged ? 0.5 : 0)) * 0.42;
  const hues = ['255,63,164', '255,225,74', '184,255,60', '46,230,255', '155,123,255', '255,63,164', '255,225,74', '46,230,255'];
  hues.forEach((rgb, i) => rainbow.addColorStop(i / (hues.length - 1), `rgba(${rgb},${k})`));
  g.fillStyle = rainbow; g.fillRect(0, 0, config.cardW, config.cardH);
  g.globalCompositeOperation = 'source-over';
  return cv;
}

// 卡架用的小图标（返回 data URL）
export function iconDataUrl(name, size, c1, c2) {
  const cv = makeCanvas(size * 2, size * 2);
  const g = cv.getContext('2d');
  g.scale(2, 2);
  icon(g, name, size / 2, size / 2, size * 0.74, c1, c2);
  return cv.toDataURL('image/png');
}
