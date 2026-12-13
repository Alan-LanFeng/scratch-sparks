// 刮出火花 · 声音。全部用 Web Audio 现场合成，没有音频文件。
// 背景是一段 108 拍的循环：连击越高，加进来的声部越多，过载时全开。刮的声音跟着手速走，每种反馈各有一个短音效。
const BPM = 108;
const STEP = 60 / BPM / 4;                          // 一个十六分音符的秒数
const MUSIC_GAIN = 0.2;                             // 背景音乐的总音量
const ROOTS = [110.0, 87.31, 130.81, 98.0];         // 四小节的根音：A F C G
const CHORDS = [[0, 3, 7, 10], [0, 4, 7, 11], [0, 4, 7, 9], [0, 4, 7, 10]];   // 每小节琶音用的和弦音（半音数）
const ARP = [0, 1, 2, 3, 2, 1, 2, 3];
const BASS = { 0: 1, 3: 1, 6: 2, 10: 1, 12: 1, 14: 2 };                       // 第几步弹贝斯，值是高几个八度
const PENTA = [0, 2, 4, 7, 9];                      // 音效用的五声音阶
const semi = (f, n) => f * Math.pow(2, n / 12);
const penta = (f, i) => semi(f, PENTA[((i % 5) + 5) % 5] + 12 * Math.floor(i / 5));

export function createAudio() {
  let ctx = null, master = null, sfx = null, music = null, arpBus = null, noiseBuf = null;
  let scratchGain = null, scratchFilter = null, zipGain = null;
  let muted = false, hostMuted = false, paused = false;
  let timer = null, nextTime = 0, stepIndex = 0, lastTick = 0;
  let bright = 0, level = 0.2, hot = false;

  const silent = () => muted || hostMuted;
  const ready = () => ctx && ctx.state === 'running' && !silent();

  function applyGain() {
    if (master) master.gain.setTargetAtTime(silent() ? 0 : 1, ctx.currentTime, 0.02);
  }

  // 浏览器要求先有一次点击或按键才能出声；第一次操作时调用。
  function unlock() {
    if (ctx) {
      if (ctx.state === 'suspended' && !paused) ctx.resume().catch(() => {});
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try { ctx = new AC(); } catch { ctx = null; return; }
    master = ctx.createGain();
    master.gain.value = silent() ? 0 : 1;
    master.connect(ctx.destination);
    const comp = ctx.createDynamicsCompressor();     // 大奖时几层声音叠在一起，压一下不破音
    comp.threshold.value = -14; comp.knee.value = 10; comp.ratio.value = 4; comp.attack.value = 0.003; comp.release.value = 0.16;
    comp.connect(master);
    sfx = ctx.createGain(); sfx.gain.value = 0.9; sfx.connect(comp);
    music = ctx.createGain(); music.gain.value = MUSIC_GAIN; music.connect(comp);
    // 琶音带一点回声
    arpBus = ctx.createGain(); arpBus.connect(music);
    const delay = ctx.createDelay(1), feedback = ctx.createGain(), wet = ctx.createGain();
    delay.delayTime.value = STEP * 3; feedback.gain.value = 0.34; wet.gain.value = 0.5;
    arpBus.connect(delay); delay.connect(feedback); feedback.connect(delay); delay.connect(wet); wet.connect(music);

    noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    // 刮的声音：一直循环的噪声，平时音量为 0。一路是沙沙声，一路是硬涂层才有的尖细摩擦声
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf; src.loop = true;
    scratchFilter = ctx.createBiquadFilter();
    scratchFilter.type = 'bandpass'; scratchFilter.frequency.value = 2400; scratchFilter.Q.value = 0.8;
    scratchGain = ctx.createGain(); scratchGain.gain.value = 0;
    src.connect(scratchFilter); scratchFilter.connect(scratchGain); scratchGain.connect(sfx);
    const zipFilter = ctx.createBiquadFilter();
    zipFilter.type = 'highpass'; zipFilter.frequency.value = 6500;
    zipGain = ctx.createGain(); zipGain.gain.value = 0;
    src.connect(zipFilter); zipFilter.connect(zipGain); zipGain.connect(sfx);
    src.start();
    if (paused) ctx.suspend().catch(() => {});
    nextTime = ctx.currentTime + 0.15;
    timer = setInterval(schedule, 100);
  }

  function tone(freq, t0, dur, type = 'sine', vol = 0.2, bus = sfx, attack = 0.005, slideTo = 0) {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t0);
    if (slideTo > 0) o.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol, t0 + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g); g.connect(bus);
    o.start(t0); o.stop(t0 + dur + 0.05);
  }

  // 锯齿波过一个低通：贝斯、铺底、和弦都用它
  function saw(freq, t0, dur, vol, cutoff, bus = sfx, attack = 0.006, slideTo = 0) {
    const o = ctx.createOscillator(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(freq, t0);
    if (slideTo > 0) o.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
    f.type = 'lowpass'; f.Q.value = 1.2;
    f.frequency.setValueAtTime(cutoff, t0);
    f.frequency.exponentialRampToValueAtTime(Math.max(120, cutoff * 0.45), t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol, t0 + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(f); f.connect(g); g.connect(bus);
    o.start(t0); o.stop(t0 + dur + 0.05);
  }

  function hiss(t0, dur, f0, f1, vol, q = 1.2, kind = 'bandpass', bus = sfx, rise = 0.25) {
    const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    s.buffer = noiseBuf;
    f.type = kind; f.Q.value = q;
    f.frequency.setValueAtTime(f0, t0);
    f.frequency.exponentialRampToValueAtTime(f1, t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol, t0 + Math.max(0.002, dur * rise));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    s.connect(f); f.connect(g); g.connect(bus);
    s.start(t0, Math.random() * 1.5, dur + 0.05);
  }

  // 大的音效响起时，把背景音乐压低一会儿
  function duck(t, depth, dur) {
    music.gain.cancelScheduledValues(t);
    music.gain.setValueAtTime(MUSIC_GAIN * depth, t);
    music.gain.linearRampToValueAtTime(MUSIC_GAIN, t + dur);
  }

  const kick = (t, v) => { tone(150, t, 0.17, 'sine', 0.85 * v, music, 0.003, 42); hiss(t, 0.02, 2500, 800, 0.1 * v, 0.7, 'bandpass', music, 0.05); };
  const hat = (t, v) => hiss(t, 0.035, 8000, 7000, v, 0.8, 'highpass', music, 0.05);
  const clap = t => { hiss(t, 0.11, 1700, 1500, 0.2, 0.9, 'bandpass', music, 0.04); hiss(t + 0.012, 0.09, 1900, 1500, 0.12, 0.9, 'bandpass', music, 0.04); };
  const pluck = (f, t, v) => { tone(f, t, 0.15, 'square', v, arpBus, 0.004); tone(f * 2, t, 0.09, 'triangle', v * 0.8, arpBus, 0.004); };

  // 背景音乐：提前一点把接下来 0.4 秒的音符排好
  function schedule() {
    if (!ctx || ctx.state !== 'running') return;
    if (nextTime < ctx.currentTime - 0.5) nextTime = ctx.currentTime + 0.05;   // 切回页面后不补播
    while (nextTime < ctx.currentTime + 0.4) {
      const s = stepIndex % 64, bar = s >> 4, k = s & 15, root = ROOTS[bar], chord = CHORDS[bar], t = nextTime, L = level;
      // 鼓：平时只有一三拍的底鼓，连击上来以后四拍全踩，再加镲和拍手
      if (k % 8 === 0 || (L >= 0.45 && k % 4 === 0)) kick(t, k % 8 === 0 ? 1 : 0.8);
      if (hot && k === 14) kick(t, 0.6);
      if (L >= 0.3 && k % 4 === 2) hat(t, 0.1);
      if (L >= 0.75 && k % 2 === 1) hat(t, 0.05);
      if (L >= 0.55 && (k === 4 || k === 12)) clap(t);
      // 贝斯
      if (BASS[k]) saw(root / 2 * BASS[k], t, STEP * 1.7, 0.6, 260 + 900 * L + 500 * bright, music);
      // 铺底的和弦
      if (k === 0) for (const n of [0, chord[1], chord[2]]) saw(semi(root * 2, n) * (1 + (Math.random() - 0.5) * 0.006), t, STEP * 15.5, 0.07, 500 + 900 * bright, music, 0.35);
      // 琶音
      if (L >= 0.2 && k % 2 === 0) pluck(semi(root * 2, chord[ARP[(k / 2) % 8]]), t, 0.07 + 0.04 * L);
      if (L >= 0.7 && k % 2 === 1 && (s * 5 + 1) % 3 !== 0) pluck(semi(root * 4, chord[ARP[((k + 3) >> 1) % 8]]), t, 0.05);
      nextTime += STEP;
      stepIndex++;
    }
  }

  return {
    unlock,
    get unlocked() { return !!ctx; },
    setMuted(v) { muted = !!v; applyGain(); },
    setHostMuted(v) { hostMuted = !!v; applyGain(); },
    setPaused(v) {
      paused = !!v;
      if (!ctx) return;
      if (paused) ctx.suspend().catch(() => {}); else ctx.resume().catch(() => {});
    },
    setBright(v) { bright = v; },                    // 通电进度：越高音色越亮
    setIntensity(v, over = false) { level = v; hot = !!over; },   // 连击带动的热闹程度 0–1

    // 每帧调用：amount 0–1 是这一帧刮得多快，hardness 是涂层硬度
    scratch(amount, hardness = 1) {
      if (!ctx || ctx.state !== 'running') return;
      const t = ctx.currentTime, a = Math.min(1, amount);
      const grit = 0.75 + Math.random() * 0.5;       // 一点颗粒感
      scratchGain.gain.setTargetAtTime(Math.min(0.3, a * 0.28 * grit), t, a > 0 ? 0.02 : 0.06);
      scratchFilter.frequency.setTargetAtTime(1300 + a * 2800 + hardness * 90, t, 0.04);
      zipGain.gain.setTargetAtTime(Math.min(0.12, a * a * 0.02 * hardness), t, 0.03);
    },
    deal() { if (ready()) hiss(ctx.currentTime, 0.16, 500, 2600, 0.16); },
    // 卡片落桌
    land() {
      if (!ready()) return;
      const t = ctx.currentTime;
      tone(120, t, 0.13, 'sine', 0.4, sfx, 0.003, 46);
      hiss(t, 0.05, 900, 300, 0.12, 0.7, 'lowpass');
    },
    slide(win = false) { if (ready()) hiss(ctx.currentTime, 0.16, win ? 900 : 2200, win ? 3600 : 500, 0.1); },
    // 揭开一格。kind：good 中了，boost 倍率，key 幸运数字，node 亮灯，pair 成对，bad 没中，其余是普通的一声
    cell(kind, i = 0) {
      if (!ready()) return;
      const t = ctx.currentTime;
      if (kind === 'good') {
        tone(penta(523.25, i), t, 0.24, 'triangle', 0.2);
        tone(penta(1046.5, i), t, 0.14, 'sine', 0.08);
        hiss(t, 0.04, 5000, 8000, 0.05, 0.8);
      } else if (kind === 'boost') {
        tone(520, t, 0.16, 'square', 0.055, sfx, 0.004, 1560);
        tone(1040, t + 0.07, 0.14, 'triangle', 0.09);
      } else if (kind === 'key') {
        tone(880, t, 0.12, 'triangle', 0.14);
        tone(1318.5, t + 0.08, 0.22, 'triangle', 0.14);
      } else if (kind === 'node') {
        tone(penta(659.25, i), t, 0.12, 'triangle', 0.13);
        hiss(t, 0.03, 6000, 9000, 0.04, 0.8);
      } else if (kind === 'pair') {
        tone(987.77, t, 0.1, 'triangle', 0.12);
        tone(987.77, t + 0.09, 0.16, 'triangle', 0.12);
      } else if (kind === 'bad') {
        tone(170, t, 0.11, 'sine', 0.13, sfx, 0.004, 95);
      } else {
        tone(penta(392, i), t, 0.09, 'triangle', 0.08);
        hiss(t, 0.03, 3000, 5000, 0.035, 0.8);
      }
    },
    // 只差一格就中：一串越来越急的轻响
    tension() {
      if (!ready()) return;
      const t = ctx.currentTime;
      for (let i = 0; i < 4; i++) tone(1568, t + i * 0.07, 0.06, 'sine', 0.05 + i * 0.012);
      tone(1760, t + 0.3, 0.25, 'triangle', 0.07);
    },
    // 结算那一下的重音（顿帧开始时响）。size 1–3：来电、带劲、爆表
    impact(size) {
      if (!ready()) return;
      const t = ctx.currentTime, v = [0.3, 0.5, 0.7][size - 1] || 0.3;
      tone(150, t, 0.2 + size * 0.08, 'sine', v, sfx, 0.003, 38);
      hiss(t, 0.06 + size * 0.03, 2500, 600, v * 0.3, 0.7);
      if (size >= 2) duck(t, 0.35, 0.5);
    },
    // 顿帧结束后的一串上行音
    win(size) {
      if (!ready()) return;
      const t = ctx.currentTime, n = [3, 5, 9][size - 1] || 3, gap = size >= 3 ? 0.055 : 0.065;
      for (let i = 0; i < n; i++) {
        tone(penta(523.25, i), t + i * gap, 0.3, 'triangle', 0.19);
        tone(penta(1046.5, i), t + i * gap, 0.2, 'square', 0.035);
      }
      const end = t + n * gap;
      if (size >= 2) for (const k of [0, 2, 4]) saw(penta(523.25, k + 5), end, 0.8, 0.07, 3200);
      if (size >= 3) {
        hiss(t, 1.1, 9000, 4000, 0.12, 0.5, 'highpass', sfx, 0.02);   // 镲
        tone(82, t, 0.9, 'sine', 0.5, sfx, 0.005, 30);                 // 低音下坠
        for (const k of [0, 2, 4, 7]) saw(penta(261.63, k + 5), end, 1.3, 0.06, 4200);
      }
    },
    // 电弧：一声带颤的滋啦
    zap(v = 1) {
      if (!ready()) return;
      const t = ctx.currentTime;
      hiss(t, 0.2, 5200, 500, 0.16 * v, 2.2);
      const o = ctx.createOscillator(), g = ctx.createGain(), lfo = ctx.createOscillator(), depth = ctx.createGain();
      o.type = 'sawtooth';
      o.frequency.setValueAtTime(140, t);
      o.frequency.exponentialRampToValueAtTime(70, t + 0.22);
      lfo.type = 'square'; lfo.frequency.value = 48;
      depth.gain.value = 0.05 * v;
      g.gain.setValueAtTime(0.06 * v, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.24);
      lfo.connect(depth); depth.connect(g.gain);
      o.connect(g); g.connect(sfx);
      o.start(t); lfo.start(t);
      o.stop(t + 0.26); lfo.stop(t + 0.26);
    },
    // 没中：断电的下滑音
    lose() {
      if (!ready()) return;
      const t = ctx.currentTime;
      saw(196, t, 0.4, 0.13, 1400, sfx, 0.006, 52);
      tone(98, t + 0.05, 0.3, 'sine', 0.12, sfx, 0.01, 49);
    },
    combo(n) {
      if (!ready()) return;
      const t = ctx.currentTime, k = Math.min(n, 12) * 2;
      tone(semi(587.33, k), t, 0.08, 'square', 0.045);
      tone(semi(1174.66, k), t + 0.04, 0.1, 'triangle', 0.07);
    },
    comboBreak() { if (ready()) tone(392, ctx.currentTime, 0.14, 'triangle', 0.07, sfx, 0.005, 196); },
    overload() {
      if (!ready()) return;
      const t = ctx.currentTime;
      duck(t, 0.3, 0.7);
      tone(110, t, 0.8, 'sine', 0.5, sfx, 0.005, 34);
      hiss(t, 0.9, 400, 9000, 0.14, 0.9);
      [[0, 0], [4, 0.09], [7, 0.18], [12, 0.27]].forEach(([k, at]) => {
        saw(semi(220, k), t + at, 0.5, 0.09, 3600);
        tone(semi(880, k), t + at, 0.3, 'square', 0.04);
      });
    },
    overloadEnd() { if (ready()) saw(660, ctx.currentTime, 0.45, 0.09, 2400, sfx, 0.006, 110); },
    upgrade() {
      if (!ready()) return;
      const t = ctx.currentTime;
      [0, 2, 4, 5].forEach((k, i) => {
        tone(penta(659.25, k), t + i * 0.05, 0.24, 'triangle', 0.13);
        tone(penta(659.25, k), t + i * 0.05, 0.2, 'square', 0.04);
      });
      hiss(t + 0.15, 0.3, 4000, 8000, 0.05, 0.7);
    },
    // 新的一圈霓虹亮起：灯管闪两下，再响两个音
    unlockTier() {
      if (!ready()) return;
      const t = ctx.currentTime;
      for (const at of [0, 0.07, 0.16]) tone(104, t + at, 0.05, 'sawtooth', 0.05);
      tone(783.99, t + 0.2, 0.3, 'triangle', 0.15);
      tone(1174.66, t + 0.32, 0.5, 'triangle', 0.15);
    },
    // 放出一样新东西：三个往上的音，尾巴上带一点气声
    feature() {
      if (!ready()) return;
      const t = ctx.currentTime;
      [0, 3, 5].forEach((k, i) => tone(penta(880, k), t + i * 0.07, 0.22, 'triangle', 0.14));
      tone(220, t, 0.3, 'sine', 0.1, sfx, 0.005, 330);
      hiss(t + 0.12, 0.32, 5000, 11000, 0.045, 0.8);
    },
    deny() {
      if (!ready()) return;
      const t = ctx.currentTime;
      tone(150, t, 0.09, 'square', 0.05);
      tone(120, t + 0.11, 0.13, 'square', 0.05);
    },
    click() { if (ready()) tone(1100, ctx.currentTime, 0.05, 'triangle', 0.07); },
    // 把刮完的卡抓起来、甩出去
    grab() { if (ready()) hiss(ctx.currentTime, 0.05, 2600, 5200, 0.06); },
    toss() { if (ready()) hiss(ctx.currentTime, 0.2, 700, 4200, 0.13, 0.9); },
    // 进了回炉口：咕咚一声，连着进音越来越高；甩得正再加一声亮的
    bin(streak = 1, clean = false) {
      if (!ready()) return;
      const t = ctx.currentTime, k = Math.min(Math.max(streak, 1) - 1, 9) * 2;
      tone(240, t, 0.16, 'sine', 0.32, sfx, 0.004, 70);
      hiss(t, 0.07, 1800, 500, 0.08, 0.8, 'lowpass');
      tone(semi(659.25, k), t + 0.07, 0.12, 'triangle', 0.12);
      if (clean) { tone(semi(1318.5, k), t + 0.13, 0.22, 'triangle', 0.11); hiss(t + 0.12, 0.2, 6000, 10000, 0.04, 0.8); }
    },
    binMiss() { if (ready()) tone(200, ctx.currentTime, 0.14, 'triangle', 0.09, sfx, 0.004, 110); },
    // 线圈充满：一声往上滑的电流声
    coilReady() {
      if (!ready()) return;
      const t = ctx.currentTime;
      saw(220, t, 0.28, 0.06, 2600, sfx, 0.01, 880);
      tone(1318.5, t + 0.2, 0.18, 'triangle', 0.1);
    },
    // 线圈放电：一声闷雷垫在滋啦声下面
    coilFire() {
      if (!ready()) return;
      const t = ctx.currentTime;
      duck(t, 0.3, 0.4);
      tone(190, t, 0.3, 'sine', 0.5, sfx, 0.003, 40);
      hiss(t, 0.28, 7000, 900, 0.2, 0.7);
    },
    // 寻呼机来消息：两声短促的方波「哔哔」
    pager() {
      if (!ready()) return;
      const t = ctx.currentTime;
      for (const at of [0, 0.13]) tone(2730, t + at, 0.075, 'square', 0.045, sfx, 0.002);
    },
    // 电鳗放电：一声往上蹿的电流，后面一串亮晶晶的小音
    eelZap() {
      if (!ready()) return;
      const t = ctx.currentTime;
      saw(160, t, 0.22, 0.07, 3200, sfx, 0.004, 1200);
      hiss(t, 0.18, 4000, 9000, 0.07, 0.8);
      [0, 2, 4, 7].forEach((k, i) => tone(penta(1046.5, k), t + 0.08 + i * 0.05, 0.14, 'triangle', 0.08));
    },
    // 敲玻璃，它在歇着：咚的一声闷响
    eelBonk() {
      if (!ready()) return;
      const t = ctx.currentTime;
      tone(520, t, 0.08, 'sine', 0.16, sfx, 0.002, 300);
      tone(1560, t, 0.03, 'triangle', 0.04);
    },
    // 小电生气了：一声往下拐的噗噜
    eelMad() {
      if (!ready()) return;
      const t = ctx.currentTime;
      saw(300, t, 0.3, 0.08, 1400, sfx, 0.004, 90);
      tone(180, t + 0.05, 0.25, 'square', 0.04, sfx, 0.004, 70);
    },
    // 发卡机的开关：咔哒两声，开是往上的，关是往下的
    flip(on) {
      if (!ready()) return;
      const t = ctx.currentTime;
      tone(on ? 620 : 520, t, 0.035, 'square', 0.06);
      tone(on ? 930 : 390, t + 0.055, 0.05, 'square', 0.06);
    },
    // 光点飞进计数器时的轻响，最多每 40 毫秒一次
    tick(pitch = 0) {
      if (!ready()) return;
      const t = ctx.currentTime;
      if (t - lastTick < 0.04) return;
      lastTick = t;
      tone(1320 * Math.pow(2, pitch / 12), t, 0.06, 'triangle', 0.06);
    },
    // 通关
    fanfare() {
      if (!ready()) return;
      const t = ctx.currentTime;
      duck(t, 0.25, 3.2);
      tone(98, t, 1.2, 'sine', 0.5, sfx, 0.005, 30);
      hiss(t, 1.4, 9000, 3000, 0.12, 0.5, 'highpass', sfx, 0.02);
      [[220.0, 0], [174.61, 0.5], [261.63, 1.0], [392.0, 1.5]].forEach(([f, at]) => {
        for (const m of [1, 1.25, 1.5, 2]) saw(f * m, t + at, at > 1.2 ? 2.4 : 0.6, 0.07, 3800);
        for (let i = 0; i < 6; i++) tone(penta(f * 2, i), t + at + i * 0.07, 0.3, 'triangle', 0.08);
      });
      hiss(t + 1.5, 1.8, 4000, 10000, 0.08, 0.5);
    },
  };
}
