// 刮出火花 · 兼容渲染（Canvas 2D）。浏览器没有 WebGPU 时用它，接口和 gpu.js 一样。
// 没有泛光、画面扭曲和色差；霓虹圈、镭射涂层、火花、电弧、震屏和闪光都有对应的简化画法。
import { config, foils, tiers, goal } from './config.js';
import { drawFoil2D } from './faces.js';

const TAU = Math.PI * 2;
const MAX_P = 700;
const RAMP_TIME = 0.2;
const HEAT_TIME = 0.3;             // 刚刮过的地方发亮多久
const lerp = (a, b, t) => a + (b - a) * t;
const RING_HEX = [...tiers.map(t => t.inkA), goal.inkB];

export function createCanvasRenderer(canvas) {
  const g = canvas.getContext('2d', { alpha: false });
  if (!g) return null;
  const CW = config.cardW, CH = config.cardH;
  const make = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
  const foilCv = make(CW, CH), workCv = make(CW, CH), bgCv = make(2, 2);
  const fg = foilCv.getContext('2d'), wg = workCv.getContext('2d'), bg = bgCv.getContext('2d');

  const glows = new Map();   // 光点贴图，按颜色缓存
  function glowSprite(css) {
    let s = glows.get(css);
    if (s) return s;
    if (glows.size > 48) glows.clear();
    s = make(48, 48);
    const sg = s.getContext('2d');
    const rg = sg.createRadialGradient(24, 24, 0, 24, 24, 24);
    rg.addColorStop(0, '#fff'); rg.addColorStop(0.3, css); rg.addColorStop(1, 'rgba(0,0,0,0)');
    sg.fillStyle = rg;
    sg.fillRect(0, 0, 48, 48);
    glows.set(css, s);
    return s;
  }

  let W = canvas.width, H = canvas.height;
  let faceCv = null, hasCard = false, foil = foils[0], inkA = '#ffffff', inkB = '#ffffff';
  let ramps = [], parts = [], heat = [];
  let frames = 0, lastDraws = 0, bgKey = '';

  function resize(w, h) {
    W = Math.max(1, Math.round(w));
    H = Math.max(1, Math.round(h));
    if (canvas.width !== W) canvas.width = W;
    if (canvas.height !== H) canvas.height = H;
  }

  function setCard({ face, card, tier }) {
    faceCv = face;
    drawFoil2D(card, tier, foilCv);
    foil = foils[tier.foil] || foils[0];
    inkA = tier.inkA;
    inkB = tier.inkB;
    ramps = [];
    heat = [];
    hasCard = true;
  }
  function updateFace(face) { faceCv = face; }
  function clearCard() { hasCard = false; ramps = []; heat = []; }

  function stamp(list) {
    fg.setTransform(1, 0, 0, 1, 0, 0);
    fg.globalCompositeOperation = 'destination-out';
    fg.globalAlpha = 1;
    for (const s of list) {
      if (s.shape === 1) { ramps.push({ x: s.x, y: s.y, rx: s.rx, ry: s.ry, acc: 0 }); continue; }
      const rg = fg.createRadialGradient(s.x, s.y, s.rx * 0.55, s.x, s.y, s.rx);
      rg.addColorStop(0, `rgba(0,0,0,${Math.min(1, s.s)})`);
      rg.addColorStop(1, 'rgba(0,0,0,0)');
      fg.fillStyle = rg;
      fg.beginPath(); fg.arc(s.x, s.y, s.rx, 0, TAU); fg.fill();
      if ((s.heat ?? 1) > 0.5) heat.push({ x: s.x, y: s.y, r: s.rx, life: HEAT_TIME });
    }
    if (heat.length > 20) heat = heat.slice(-20);
    fg.globalCompositeOperation = 'source-over';
  }

  function spawn(kind, x, y, vx, vy, life, size, color, destX = 0, destY = 0, rot = 0, spin = 0) {
    if (parts.length >= MAX_P) parts.shift();
    const css = `rgb(${Math.round(color[0] * 255)},${Math.round(color[1] * 255)},${Math.round(color[2] * 255)})`;
    parts.push({ kind, x, y, sx: x, sy: y, vx, vy, life, span: life, size, css, alpha: color[3], destX, destY, rot, spin });
  }

  // 背景画在一张缓存里：只有霓虹圈的亮灭、通电进度或窗口大小变了才重画（过载和通关时每秒重画 8 次，让彩虹转起来）
  function drawBackdrop(st) {
    const s = st.stage, r = st.rest;
    const moving = s.overload > 0.5 || s.won > 0.5;
    const key = [W, H, Math.round(r.cx), Math.round(r.cy), Math.round(r.hh), Array.from(s.lit, v => Math.round(v * 6)).join(''), Math.round(s.glow * 8), moving ? Math.floor(st.time * 8) : -1].join('|');
    if (key === bgKey) return;
    bgKey = key;
    if (bgCv.width !== W || bgCv.height !== H) { bgCv.width = W; bgCv.height = H; }
    bg.setTransform(1, 0, 0, 1, 0, 0);
    bg.globalAlpha = 1; bg.globalCompositeOperation = 'source-over'; bg.shadowBlur = 0;
    const base = bg.createLinearGradient(0, 0, 0, H);
    base.addColorStop(0, '#05040c'); base.addColorStop(1, '#0d0616');
    bg.fillStyle = base;
    bg.fillRect(0, 0, W, H);
    const fog = (x, y, rad, rgb, a) => {
      const rg = bg.createRadialGradient(x, y, 0, x, y, rad);
      rg.addColorStop(0, `rgba(${rgb},${a})`); rg.addColorStop(1, `rgba(${rgb},0)`);
      bg.fillStyle = rg;
      bg.fillRect(0, 0, W, H);
    };
    const fa = 0.1 + 0.3 * s.glow;
    fog(W * 0.2, H * 0.25, H * 0.8, '90,20,160', fa);
    fog(W * 0.85, H * 0.75, H * 0.8, '20,90,170', fa);
    bg.lineJoin = 'round';
    for (let k = 0; k < 7; k++) {
      const m = (0.10 + 0.085 * k) * r.hh, hw = r.hw + m, hh = r.hh + m, rad = 0.11 * r.hh + m;
      const path = () => { bg.beginPath(); bg.roundRect(r.cx - hw, r.cy - hh, hw * 2, hh * 2, rad); };
      const on = Math.max(s.lit[k], s.won > 0.5 ? 1 : 0);
      bg.globalAlpha = 1; bg.shadowBlur = 0;
      bg.strokeStyle = 'rgba(70,64,104,0.55)'; bg.lineWidth = Math.max(1, r.hh * 0.008);
      path(); bg.stroke();
      if (on > 0.03) {
        const hue = moving ? `hsl(${Math.round((k * 47 + st.time * 160) % 360)},100%,62%)` : RING_HEX[k];
        bg.globalAlpha = Math.min(1, on);
        bg.shadowColor = hue; bg.shadowBlur = r.hh * 0.1;
        bg.strokeStyle = hue; bg.lineWidth = Math.max(1.5, r.hh * 0.015);
        path(); bg.stroke();
        bg.shadowBlur = 0;
        bg.strokeStyle = 'rgba(255,255,255,0.75)'; bg.lineWidth = Math.max(0.8, r.hh * 0.005);
        path(); bg.stroke();
      }
    }
    bg.globalAlpha = 1; bg.shadowBlur = 0;
    const vg = bg.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.hypot(W, H) * 0.6);
    vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(0,0,0,0.6)');
    bg.fillStyle = vg;
    bg.fillRect(0, 0, W, H);
  }

  function drawCard(st) {
    const c = st.card;
    if (!hasCard || !faceCv || c.alpha <= 0.001) return;
    const k = c.hw / (CW / 2), t = st.time, e = st.stage.energy;
    g.save();
    g.translate(c.cx, c.cy);
    g.rotate(c.rot);
    g.globalAlpha = c.alpha;
    // 卡身，底下一圈这张卡颜色的光
    g.shadowColor = inkA;
    g.shadowBlur = c.hh * (0.2 + 0.3 * e + 0.25 * c.flash + 0.2 * c.charge) * (1 - c.dim * 0.7);
    g.fillStyle = '#0b0a16';
    g.beginPath(); g.roundRect(-c.hw, -c.hh, c.hw * 2, c.hh * 2, 22 * k); g.fill();
    g.shadowBlur = 0; g.shadowColor = 'transparent';
    g.save();
    g.clip();
    g.drawImage(faceCv, -c.hw, -c.hh, c.hw * 2, c.hh * 2);
    if (c.dim > 0.01) { g.globalAlpha = c.alpha * c.dim * 0.5; g.fillStyle = '#05040a'; g.fillRect(-c.hw, -c.hh, c.hw * 2, c.hh * 2); }
    if (c.flash > 0.01) {
      g.globalCompositeOperation = 'lighter';
      g.globalAlpha = c.alpha * Math.min(1, c.flash) * 0.3;
      g.fillStyle = inkB; g.fillRect(-c.hw, -c.hh, c.hw * 2, c.hh * 2);
      g.globalCompositeOperation = 'source-over';
    }
    g.globalAlpha = c.alpha;
    // 涂层：先抄一份，在上面扫一道带彩边的高光，再贴到卡上
    wg.setTransform(1, 0, 0, 1, 0, 0);
    wg.globalAlpha = 1;
    wg.globalCompositeOperation = 'copy';
    wg.drawImage(foilCv, 0, 0);
    wg.globalCompositeOperation = 'source-atop';
    const span = CW + CH * 0.55;
    const mid = st.ptr.show ? (st.ptr.x + st.ptr.y * 0.55) / span : ((t * 0.09) % 1) * 1.8 - 0.4;
    const x0 = mid * span - 170, x1 = mid * span + 170;
    const lg = wg.createLinearGradient(x0, 0, x1, 340 * 0.55);
    lg.addColorStop(0, 'rgba(255,255,255,0)');
    lg.addColorStop(0.32, `rgba(255,110,220,${0.2 * foil.irid})`);
    lg.addColorStop(0.5, `rgba(255,255,255,${0.36 * foil.gloss})`);
    lg.addColorStop(0.68, `rgba(110,240,255,${0.2 * foil.irid})`);
    lg.addColorStop(1, 'rgba(255,255,255,0)');
    wg.fillStyle = lg;
    wg.fillRect(0, 0, CW, CH);
    if (c.tension > 0.02) {   // 听牌：没刮的地方一下一下地亮
      wg.globalAlpha = c.tension * (0.1 + 0.1 * Math.sin(t * 9));
      wg.fillStyle = inkB;
      wg.fillRect(0, 0, CW, CH);
      wg.globalAlpha = 1;
    }
    wg.globalCompositeOperation = 'source-over';
    g.drawImage(workCv, -c.hw, -c.hh, c.hw * 2, c.hh * 2);
    // 下面的东西画在卡面坐标里
    g.scale(k, k);
    g.translate(-CW / 2, -CH / 2);
    if (heat.length) {        // 刚刮过的地方还亮着
      g.globalCompositeOperation = 'lighter';
      const sp = glowSprite(inkB);
      for (const h of heat) { g.globalAlpha = c.alpha * (h.life / HEAT_TIME) * 0.45; g.drawImage(sp, h.x - h.r * 1.5, h.y - h.r * 1.5, h.r * 3, h.r * 3); }
      g.globalCompositeOperation = 'source-over';
      g.globalAlpha = c.alpha;
    }
    if (st.ptr.show) {        // 刮片：一圈细线，按下时中心发亮
      g.lineWidth = 2.4 / k; g.strokeStyle = 'rgba(5,4,12,0.55)';
      g.beginPath(); g.arc(st.ptr.x, st.ptr.y, st.ptr.r + 1.4 / k, 0, TAU); g.stroke();
      g.lineWidth = 1.6 / k; g.strokeStyle = 'rgba(255,255,255,0.92)';
      g.beginPath(); g.arc(st.ptr.x, st.ptr.y, st.ptr.r, 0, TAU); g.stroke();
      if (st.ptr.down) {
        g.globalCompositeOperation = 'lighter';
        g.globalAlpha = c.alpha * 0.8;
        g.drawImage(glowSprite(inkA), st.ptr.x - st.ptr.r * 0.9, st.ptr.y - st.ptr.r * 0.9, st.ptr.r * 1.8, st.ptr.r * 1.8);
        g.globalCompositeOperation = 'source-over';
        g.globalAlpha = c.alpha;
      }
    }
    if (st.motor.show) {      // 小马达：三条旋转的弧
      g.strokeStyle = inkB; g.lineWidth = 3; g.lineCap = 'round';
      for (let a = 0; a < 3; a++) {
        g.beginPath();
        for (let i = 0; i <= 14; i++) {
          const u = i / 14, ang = a * TAU / 3 + t * 16 / 3 + u * 2.6, rad = u * st.motor.r * 0.9;
          const x = st.motor.x + Math.cos(ang) * rad, y = st.motor.y + Math.sin(ang) * rad;
          if (i) g.lineTo(x, y); else g.moveTo(x, y);
        }
        g.stroke();
      }
    }
    g.restore();
    // 卡边的霓虹线：刮得越猛越亮，高压卡是转着的彩色
    const edge = Math.min(1, 0.45 + 0.5 * e + 0.4 * c.tension + 0.5 * c.charge + 0.5 * c.flash) * (1 - c.dim * 0.8);
    const hue = c.charge > 0.5 ? `hsl(${Math.round((t * 220) % 360)},100%,62%)` : inkA;
    g.globalAlpha = c.alpha * edge;
    g.shadowColor = hue; g.shadowBlur = 10 * k;
    g.strokeStyle = hue; g.lineWidth = 2.4 * k;
    g.beginPath(); g.roundRect(-c.hw + 3.5 * k, -c.hh + 3.5 * k, c.hw * 2 - 7 * k, c.hh * 2 - 7 * k, 19 * k); g.stroke();
    g.restore();
  }

  function drawArcs(st) {
    if (!st.arcs.length) return;
    g.globalCompositeOperation = 'lighter';
    g.lineCap = 'round'; g.lineJoin = 'round';
    for (const a of st.arcs) {
      const p = a.pts;
      if (p.length < 4) continue;
      g.beginPath(); g.moveTo(p[0], p[1]);
      for (let i = 2; i + 1 < p.length; i += 2) g.lineTo(p[i], p[i + 1]);
      g.globalAlpha = Math.min(1, a.a) * 0.55;
      g.strokeStyle = `rgb(${a.col.map(v => Math.round(v * 255)).join(',')})`; g.lineWidth = a.w * 2.6;
      g.stroke();
      g.globalAlpha = Math.min(1, a.a);
      g.strokeStyle = '#fff'; g.lineWidth = Math.max(1, a.w * 0.9);
      g.stroke();
    }
    g.globalCompositeOperation = 'source-over';
    g.globalAlpha = 1;
  }

  function drawParticles(st) {
    const dt = st.dt, grav = st.gravity, next = [];
    for (const p of parts) {
      p.life -= dt;
      if (p.life <= 0) continue;
      next.push(p);
      const age = 1 - p.life / p.span;
      if (p.kind === 1 || p.kind === 2) {          // 光点：先散开，再飞向计数器
        const b = 1 - Math.exp(-age * 7), e0 = Math.min(1, Math.max(0, (age - 0.2) / 0.8)), e1 = e0 * e0 * (3 - 2 * e0), e = e1 * e1;
        const x = lerp(p.sx + p.vx * b, p.destX, e), y = lerp(p.sy + p.vy * b, p.destY, e);
        const size = p.size * lerp(1, 0.55, e1);
        g.globalCompositeOperation = 'lighter';
        g.globalAlpha = p.alpha * Math.min(1, age / 0.08);
        g.drawImage(glowSprite(p.css), x - size, y - size, size * 2, size * 2);
      } else if (p.kind === 0) {                   // 刮屑
        p.vy += grav * dt;
        const drag = Math.exp(-1.4 * dt);
        p.vx *= drag; p.vy *= drag;
        p.x += p.vx * dt; p.y += p.vy * dt;
        p.rot += p.spin * dt;
        g.globalCompositeOperation = 'source-over';
        g.globalAlpha = p.alpha * (1 - Math.min(1, Math.max(0, (age - 0.7) / 0.3)));
        g.save();
        g.translate(p.x, p.y);
        g.rotate(p.rot);
        g.scale(0.35 + 0.65 * Math.abs(Math.cos(p.rot * 1.7 + p.spin)), 0.42);
        g.fillStyle = p.css;
        g.fillRect(-p.size, -p.size, p.size * 2, p.size * 2);
        g.restore();
      } else if (p.kind === 3) {                   // 火星：沿飞行方向拉长
        p.vy += grav * 0.55 * dt;
        const drag = Math.exp(-2.4 * dt);
        p.vx *= drag; p.vy *= drag;
        p.x += p.vx * dt; p.y += p.vy * dt;
        const sp = Math.hypot(p.vx, p.vy) || 1, len = Math.min(p.size * 10, Math.max(p.size, sp * 0.028));
        g.globalCompositeOperation = 'lighter';
        g.globalAlpha = p.alpha * (1 - age * age);
        g.strokeStyle = p.css; g.lineWidth = Math.max(1, p.size * 0.9); g.lineCap = 'round';
        g.beginPath(); g.moveTo(p.x - p.vx / sp * len, p.y - p.vy / sp * len); g.lineTo(p.x + p.vx / sp * len, p.y + p.vy / sp * len); g.stroke();
      } else if (p.kind === 4) {                   // 闪片：慢慢飘落
        p.vy += grav * 0.3 * dt;
        p.vx += Math.sin(p.rot * 2) * 70 * dt;
        const drag = Math.exp(-1.1 * dt);
        p.vx *= drag; p.vy *= drag;
        p.x += p.vx * dt; p.y += p.vy * dt;
        p.rot += p.spin * dt;
        g.globalCompositeOperation = 'source-over';
        g.globalAlpha = p.alpha * (1 - Math.min(1, Math.max(0, (age - 0.75) / 0.25))) * (0.55 + 0.45 * Math.sin(p.rot * 6 + p.spin));
        g.save();
        g.translate(p.x, p.y);
        g.rotate(p.rot + Math.PI / 4);
        g.scale(0.25 + 0.75 * Math.abs(Math.cos(p.rot * 1.3)), 1);
        g.fillStyle = p.css;
        g.fillRect(-p.size * 0.6, -p.size * 0.6, p.size * 1.2, p.size * 1.2);
        g.restore();
      } else {                                     // 光环：越扩越大
        const e = 1 - Math.pow(1 - age, 3), rad = p.size * (0.15 + 0.85 * e) * 0.88;
        g.globalCompositeOperation = 'lighter';
        g.globalAlpha = p.alpha * (1 - age) * 0.8;
        g.strokeStyle = p.css; g.lineWidth = Math.max(1, Math.min(10, p.size * 0.035));
        g.beginPath(); g.arc(p.x, p.y, rad, 0, TAU); g.stroke();
      }
    }
    parts = next;
    g.globalCompositeOperation = 'source-over';
    g.globalAlpha = 1;
  }

  function frame(st) {
    const f = st.post, dt = st.dt;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';
    g.shadowBlur = 0;
    if (ramps.length && dt > 0) {   // 整格揭开：分几帧把涂层擦掉
      fg.setTransform(1, 0, 0, 1, 0, 0);
      fg.globalCompositeOperation = 'destination-out';
      fg.fillStyle = '#000';
      for (const r of ramps) {
        r.acc += dt / RAMP_TIME;
        fg.globalAlpha = r.acc >= 1 ? 1 : Math.min(1, dt / RAMP_TIME * 2.5);
        fg.beginPath(); fg.roundRect(r.x - r.rx, r.y - r.ry, r.rx * 2, r.ry * 2, 12); fg.fill();
      }
      fg.globalAlpha = 1;
      fg.globalCompositeOperation = 'source-over';
      ramps = ramps.filter(r => r.acc < 1);
    }
    if (heat.length) { for (const h of heat) h.life -= dt; heat = heat.filter(h => h.life > 0); }
    drawBackdrop(st);
    g.fillStyle = '#05040c';
    g.fillRect(0, 0, W, H);
    // 震屏：整幅画面一起挪、转、放大
    g.translate(W / 2, H / 2);
    g.rotate(-f.rot);
    g.scale(f.zoom, f.zoom);
    g.translate(-W / 2 - f.shakeX, -H / 2 - f.shakeY);
    g.drawImage(bgCv, 0, 0);
    drawCard(st);
    drawArcs(st);
    drawParticles(st);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalCompositeOperation = 'lighter';
    for (const w of f.waves) {     // 冲击波：一圈往外扩的亮环
      if (!w || w.r <= 0 || Math.abs(w.push) < 0.5) continue;
      g.globalAlpha = Math.min(0.5, Math.abs(w.push) / 60);
      g.strokeStyle = '#ffffff'; g.lineWidth = 6 + w.r * 0.03;
      g.beginPath(); g.arc(w.x, w.y, w.r, 0, TAU); g.stroke();
    }
    if (f.flash[3] > 0.004) {
      g.globalAlpha = Math.min(1, f.flash[3]);
      g.fillStyle = `rgb(${Math.round(f.flash[0] * 255)},${Math.round(f.flash[1] * 255)},${Math.round(f.flash[2] * 255)})`;
      g.fillRect(0, 0, W, H);
    }
    g.globalCompositeOperation = 'source-over';
    g.globalAlpha = 1;
    frames++;
    lastDraws = 12 + parts.length + st.arcs.length * 2 + (hasCard ? 6 + heat.length : 0);
  }

  function stats() {
    return { drawCalls: lastDraws, triangles: lastDraws * 2, particles: parts.length, frames, errors: 0 };
  }

  return {
    kind: 'canvas2d',
    label: '兼容模式',
    detail: 'Canvas 2D',
    resize, setCard, updateFace, clearCard, stamp, spawn, frame, stats,
    destroy() { parts = []; },
  };
}
