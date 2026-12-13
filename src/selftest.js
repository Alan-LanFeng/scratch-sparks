// 刮出火花 · 自测：用固定种子另开几局，把开局、刮卡、结算、连击、过载、保底、高压卡、升级、逐步解锁、通关、重开各走一遍。
// 不碰正在玩的那一局，也不碰 DOM，所以浏览器和 Node 里都能跑。
import { config, tiers, goal, upgrades, unlocks, upGate, unlockGap } from './config.js';
import { createGame as newGame, normalizeSave, defaultSave } from './game.js';
import { makeRng, generateCard, evaluateCard, upgradeCost, expectedReturn, allTiers, winSize } from './rules.js';

const finite = v => typeof v === 'number' && Number.isFinite(v);
export function saveIsFinite(sv) {
  return ['power', 'spark', 'totalPower', 'cards', 'wins', 'best', 'charged', 'top', 'time', 'serial'].every(k => finite(sv[k]) && sv[k] >= 0)
    && Object.values(sv.lv).every(v => finite(v) && v >= 0) && sv.streak.every(v => finite(v) && v >= 0);
}

// 除了专门测「逐步解锁」的那两项，别的都把功能全放开再测
function createGame(opts) { const g = newGame(opts); g.unlockAll(); return g; }
const STEP = 1 / 30;
function toActive(g) { for (let i = 0; i < 90 && g.state.card?.state === 'enter'; i++) g.tick(STEP); }
function scratchAll(g) { const c = g.state.card; for (let k = 0; k < c.data.cells.length; k++) g.scratchCell(k); }
function wait(g, sec) { for (let i = 0; i < sec / STEP; i++) g.tick(STEP); g.drain(); }
// 把桌上这张卡刮完，等它走掉
function finishCard(g) { toActive(g); scratchAll(g); for (let i = 0; i < 200 && g.state.card; i++) g.tick(STEP); g.drain(); }
// 等桌上这张卡走掉（自动续卡开着的话，等到下一张发出来），一路把事件交给 note
function wait2(g, note) { for (let i = 0; i < 120; i++) { g.tick(STEP); note(); const c = g.state.card; if (!c || c.state === 'enter' || c.state === 'active') break; } }

export function runLogicTests() {
  const out = {};
  const check = (name, fn) => {
    try { const r = fn(); out[name] = { pass: !!r.pass, detail: r.detail }; } catch (err) { out[name] = { pass: false, detail: '出错：' + (err?.message || err) }; }
  };

  check('boot_ready_start', () => {
    const g = newGame({ seed: 11 });
    const before = g.state.phase === 'ready' && g.state.card === null && g.state.save.power === config.startPower;
    const started = g.start();
    const c = g.state.card;
    return { pass: before && started && g.state.phase === 'playing' && !!c && c.tier.id === tiers[0].id && g.state.save.power === config.startPower, detail: `开局 ${g.state.save.power} 电，发出「${c?.tier.name}」` };
  });

  check('cards_pay_what_they_print', () => {
    let bad = 0, n = 0;
    for (const tier of allTiers) {
      const rng = makeRng(500 + tier.cost);
      for (let i = 0; i < 400; i++, n++) {
        const charged = i % 7 === 3;
        const card = generateCard(tier, { luck: i % 11, rng, serial: i, charged });
        const res = evaluateCard(card);
        if (res.payout !== card.payout || !finite(card.payout) || card.payout < 0) bad++;
        if (tier.rule !== 'final' && (card.intended > 0) !== res.win) bad++;
        if (tier.rule !== 'final' && charged && !(card.win && card.boost === config.chargedMult)) bad++;
      }
    }
    return { pass: bad === 0, detail: `${n} 张卡（含高压卡），印的和算的不一致 ${bad} 张` };
  });

  check('scratch_reveals_then_pays', () => {
    const g = createGame({ seed: 23 });
    g.state.save.auto = false;
    g.rig({ charged: false });
    g.start(); toActive(g);
    const c = g.state.card, before = g.state.save.power;
    g.scratchCell(0);
    const early = c.state === 'active' && c.board.open[0] && c.board.openCount === 1;
    scratchAll(g);
    const done = c.state === 'resolved' && c.board.openCount === c.data.cells.length;
    const paid = g.state.save.power - before === c.result.payout && c.result.payout === Math.round(c.data.payout * c.result.mult);
    return { pass: early && done && paid && g.state.save.spark > 0 && g.state.save.cards === 1, detail: `刮开 ${c.board.openCount}/${c.data.cells.length} 格，到账 ${c.result.payout}，火花 ${g.state.save.spark}` };
  });

  check('combo_window', () => {
    const g = createGame({ seed: 31 });
    g.state.save.auto = false;
    g.start(); toActive(g); scratchAll(g);
    const first = g.state.card.result.combo;
    wait(g, 2.5);
    g.buy(0); toActive(g); scratchAll(g);
    const second = g.state.card.result;
    wait(g, config.comboWindow + 3);
    const ok = first === 0 && second.combo === 1 && second.comboUp === true && Math.abs(second.mult - (1 + config.comboStep)) < 1e-9 && g.state.combo.n === 0;
    return { pass: ok, detail: `连击第 2 张加成 ×${second.mult.toFixed(2)}，停 ${config.comboWindow} 秒后归零` };
  });

  check('overload_cycle', () => {
    const g = createGame({ seed: 37 });
    g.start();
    const s = g.state;
    let started = 0, ended = 0, guard = 0, firstOverMult = 0, lastBuild = null;
    while (ended < 1 && guard++ < 40000) {
      if (s.card?.state === 'active') {
        scratchAll(g);
        const r = s.card.result;
        if (r.over && !firstOverMult) firstOverMult = r.mult;
        if (!r.over) lastBuild = r;
      }
      g.tick(STEP);
      for (const e of g.drain()) { if (e.type === 'overload') started++; if (e.type === 'overloadEnd') ended++; }
    }
    const full = 1 + config.comboStep * (config.comboMax - 1);
    const ok = started === 1 && ended === 1 && lastBuild.combo === config.comboMax - 1 && Math.abs(lastBuild.mult - full) < 1e-9
      && firstOverMult === config.overloadMult && s.over.t === 0 && s.combo.n === 0;
    return { pass: ok, detail: `连到第 ${config.comboMax} 张触发过载，过载时奖金 ×${firstOverMult}，${config.overloadTime} 秒后连击清零` };
  });

  check('pity_guarantee', () => {
    let wins = 0, reset = 0;
    const N = 40;
    for (let i = 0; i < N; i++) {
      const g = createGame({ seed: 700 + i });
      Object.assign(g.state.save, { power: 1e6, sel: 1, auto: false });
      g.state.save.streak[1] = config.pityAfter;
      g.start(); toActive(g);
      if (g.state.card.data.win) wins++;
      scratchAll(g);
      if (g.state.save.streak[1] === 0) reset++;
    }
    return { pass: wins === N && reset === N, detail: `连输 ${config.pityAfter} 张后的 ${N} 张卡，中奖 ${wins} 张` };
  });

  check('charged_card_boost', () => {
    let ok = true, seen = 0;
    for (let i = 0; i < tiers.length; i++) {
      const g = createGame({ seed: 900 + i });
      Object.assign(g.state.save, { power: 1e7, sel: i, auto: false });
      g.rig({ charged: true });
      g.start(); toActive(g);
      const c = g.state.card, d = c.data;
      const plain = evaluateCard({ ...d, boost: 1 }).payout;
      if (!(d.charged && d.win && d.boost === config.chargedMult && d.payout === plain * config.chargedMult)) ok = false;
      const before = g.state.save.power;
      scratchAll(g);
      if (g.state.save.power - before !== d.payout) ok = false;       // 第一张没有连击加成
      if (g.state.save.charged !== 1) ok = false;
      seen++;
    }
    // 不指定时，高压卡按 chargedChance 随机出现
    const g2 = createGame({ seed: 4242 });
    g2.start();
    let charged = 0, guard = 0;
    while (g2.state.save.cards < 400 && guard++ < 200000) {
      if (g2.state.card?.state === 'active') { if (g2.state.card.data.charged) charged++; scratchAll(g2); }
      g2.tick(STEP); g2.drain();
    }
    const rate = charged / 400;
    return { pass: ok && rate > config.chargedChance * 0.3 && rate < config.chargedChance * 2.5, detail: `${seen} 种卡的高压卡都必中、奖金 ×${config.chargedMult}；400 张里随机出现 ${charged} 张` };
  });

  check('upgrades_spend_and_cap', () => {
    const g = createGame({ seed: 41 });
    g.state.save.spark = 0;
    const poor = g.upgrade('edge');
    let ok = !poor.ok && poor.why === 'spark' && g.state.save.lv.edge === 0;
    Object.assign(g.state.save, { spark: 1e9, power: 1e12 });
    let spentSpark = 0, spentPower = 0;
    for (const kind of Object.keys(upgrades)) {
      let last = 0;
      for (let lv = 0; lv < upgrades[kind].max; lv++) {
        const cost = upgradeCost(kind, lv);
        if (!(cost > last)) ok = false;
        last = cost;
        if (upgrades[kind].cur === 'spark') spentSpark += cost; else spentPower += cost;
        if (!g.upgrade(kind).ok) ok = false;
      }
      const over = g.upgrade(kind);
      if (over.ok || over.why !== 'max' || g.state.save.lv[kind] !== upgrades[kind].max) ok = false;
    }
    ok = ok && g.state.save.spark === 1e9 - spentSpark && g.state.save.power === 1e12 - spentPower;
    return { pass: ok, detail: `全部升满共花 ${spentSpark} 火花、${spentPower} 电` };
  });

  check('poor_falls_back_to_free_card', () => {
    const g = createGame({ seed: 53 });
    Object.assign(g.state.save, { power: 0, sel: 3 });
    g.start();
    const fell = g.state.card.tier.id === tiers[0].id && g.state.save.power === 0;
    toActive(g); scratchAll(g); wait(g, 3);
    const again = !!g.state.card && g.state.save.power >= 0;
    const g2 = createGame({ seed: 54 });
    Object.assign(g2.state.save, { power: 0, auto: false });
    g2.start(); toActive(g2); scratchAll(g2); wait(g2, 3);
    g2.state.save.power = 5;
    const denied = g2.buy(3);
    return { pass: fell && again && !denied.ok && denied.why === 'power' && g2.state.save.power === 5, detail: '电不够时自动发免费卡，手动买贵的卡会被拒绝' };
  });

  check('long_run_stays_finite', () => {
    const g = createGame({ seed: 67 });
    g.start();
    let ok = true, guard = 0, sizes = true;
    const rng = makeRng(99);
    while (g.state.save.cards < 150 && guard++ < 60000) {
      const s = g.state;
      if (s.card?.state === 'active') {
        scratchAll(g);
        const r = s.card.result;
        if (r && r.size !== winSize(r.payout, s.card.tier.cost)) sizes = false;
      }
      for (const kind of Object.keys(upgrades)) if (rng.next() < 0.3) g.upgrade(kind);
      let best = 0;
      for (let i = 0; i < tiers.length; i++) if (tiers[i].cost * 3 <= s.save.power) best = i;
      g.select(best);
      g.tick(STEP);
      g.drain();
      if (!saveIsFinite(s.save)) { ok = false; break; }
    }
    const positive = tiers.every(t => expectedReturn(t, 0) > 1);
    const topOk = g.state.save.top >= 0 && g.state.save.top < tiers.length;
    return { pass: ok && sizes && positive && topOk && g.state.save.cards >= 150, detail: `连刮 ${g.state.save.cards} 张，电 ${g.state.save.power}，火花 ${g.state.save.spark}，没有出现无效数字` };
  });

  check('goal_win_resume_reset', () => {
    const g = createGame({ seed: 79 });
    g.state.save.power = goal.cost;
    g.start(); toActive(g);
    const queued = g.buyGoal();
    scratchAll(g); wait(g, 3); toActive(g);
    const onTable = g.state.card?.index === -1 && g.state.card.tier.id === goal.id;
    const paid = g.state.save.power < goal.cost;
    scratchAll(g);
    const won = g.state.phase === 'win' && g.state.save.won === true;
    const resumed = g.resume() && g.state.phase === 'playing';
    wait(g, 2);
    const endless = !!g.state.card && g.state.card.index >= 0;
    g.reset();
    const sv = g.state.save;
    const fresh = g.state.phase === 'playing' && sv.power === config.startPower && sv.won === false && sv.top === 0 && Object.values(sv.lv).every(v => v === 0) && !!g.state.card;
    return { pass: !!queued.queued && onTable && paid && won && resumed && endless && fresh, detail: '买下终局卡 → 刮开通关 → 继续刮 → 重新开始，状态都对' };
  });

  check('starts_simple_and_unlocks_step_by_step', () => {
    const g = newGame({ seed: 61 }), s = g.state, sv = s.save;
    g.start(); toActive(g);
    const seen = [], at = [], newTiers = [];
    let chargedCard = false;
    const note = () => { for (const e of g.drain()) { if (e.type === 'feature') { seen.push(e.id); at.push(sv.cards); if (e.id === 'charged') chargedCard = s.card?.data.charged === true; } if (e.type === 'tier') newTiers.push(e.index); } };
    const firstWins = s.card.data.win === true && s.card.tier.id === tiers[0].id;
    // 开局：只有免费的试电，别的卡、升级、总闸都点不了
    sv.power = 1e9; sv.spark = 1e6;
    const shut = !g.tierOpen(1) && !g.buy(1).ok && !g.select(1) && Object.keys(upgrades).every(k => !g.upOpen(k) && g.upgrade(k).why === 'locked') && Object.keys(sv.un).length === 0;
    sv.power = config.startPower; sv.spark = 0;
    const one = () => { toActive(g); scratchAll(g); note(); wait2(g, note); if (!s.card) { g.buy(0); note(); } };
    one();                                                     // 第 1 张：刮完不会自己上下一张，得点
    const manual = sv.cards === 1 && !!s.card && s.card.state !== 'resolved' && s.combo.n === 0 && seen.length === 0;
    one();
    const rack = seen.join() === 'rack' && g.tierOpen(1) && newTiers.length === 0 && sv.reach >= 1 && !g.tierOpen(sv.reach + 1);
    let noCombo = true, noCharged = true, autoAt = 0;
    for (let i = 0; i < 40 && sv.cards < 40; i++) {
      if (!seen.includes('combo') && s.combo.n > 0) noCombo = false;
      if (!seen.includes('charged') && s.card?.data.charged) noCharged = false;
      sv.spark += 30; sv.totalPower += 60;                     // 让带资源条件的那几项也按张数放出来
      one();
      if (!autoAt && seen.includes('auto')) autoAt = sv.cards;
    }
    // 按张数放的那几样，先后和表里一样；「总闸」看的是电，可以插在中间。每样只出现一次。
    const byCards = unlocks.filter(u => u.when.cards != null).map(u => u.id);
    const inOrder = seen.filter(id => byCards.includes(id)).join() === byCards.join() && unlocks.every(u => seen.filter(id => id === u.id).length === 1);
    const autoOk = autoAt > 0 && s.card != null;                // 「自动续卡」放出来以后，下一张自己上
    const spaced = at.every((c, i) => i === 0 || c - at[i - 1] >= unlockGap);
    const chargedAt = at[seen.indexOf('charged')];
    const opened = Object.keys(upgrades).every(k => g.upOpen(k)) && sv.un.goal === 1;
    const covered = Object.keys(upgrades).every(k => unlocks.some(u => u.id === upGate[k]));
    const why = Object.entries({ firstWins, shut, manual, rack, noCombo, noCharged, inOrder, spaced, opened, covered, autoOk, chargedCard, charged: chargedAt >= 18 }).filter(([, v]) => !v).map(([k]) => k).join();
    return { pass: !why, detail: why ? `没过：${why}（${seen.join()} @ ${at.join()}）` : `第一张必中；开局只能刮试电；依次放出 ${seen.join(' → ')}（刮完第 ${at.join('、')} 张时），每样只提示一次` };
  });

  check('first_card_of_each_kind_wins', () => {
    let firstWins = 0, laterLosses = 0, n = 0;
    for (let seed = 1; seed <= 6; seed++) {
      const g = createGame({ seed: 700 + seed }), s = g.state;
      s.save.auto = false; s.save.power = 1e9;
      g.start();
      for (let i = 0; i < tiers.length; i++) {
        if (i > 0) { finishCard(g); g.buy(i); }
        n++;
        if (s.card.tier.id === tiers[i].id && s.card.data.win === true && s.card.data.payout >= Math.max(1, tiers[i].cost) * config.firstMult) firstWins++;
        for (let k = 0; k < 6; k++) { finishCard(g); g.buy(i); if (!s.card.data.win) laterLosses++; }
      }
    }
    return { pass: firstWins === n && laterLosses > 0, detail: `${n} 次第一回买的卡全中，奖金至少是价格的 ${config.firstMult} 倍；之后的 ${n * 6} 张里有 ${laterLosses} 张不中` };
  });

  check('old_saves_keep_what_they_had', () => {
    const d = defaultSave();
    const old = { v: d.v, power: 900, spark: 5, totalPower: 2600, cards: 31, wins: 12, best: 300, charged: 1, top: 2, lv: { edge: 3, size: 1, luck: 0, motor: 0 }, sel: 2, streak: [0, 1, 0, 0, 0, 0], time: 200, serial: 31 };
    const g = newGame({ seed: 3, save: old }), sv = g.state.save;
    g.start();
    const quiet = g.drain().every(e => e.type !== 'feature' && e.type !== 'tier');
    const kept = ['rack', 'shop', 'auto', 'combo', 'size', 'luck', 'charged', 'motor', 'goal', 'hover'].every(id => g.has(id)) && sv.reach === 3 && g.tierOpen(2) && g.state.card.tier.id === tiers[2].id && sv.hints.scratch === 1;
    const early = newGame({ seed: 4, save: { v: d.v, power: 25, spark: 3, totalPower: 5, cards: 3, top: 0, lv: { edge: 0, size: 0, luck: 0, motor: 0 }, sel: 0 } });
    const few = early.has('rack') && !early.has('shop') && !early.has('combo') && !early.upOpen('edge');
    const blank = newGame({ seed: 5, save: { v: d.v } });
    const fresh = Object.keys(blank.state.save.un).length === 0 && !blank.state.save.hints.scratch;
    return { pass: quiet && kept && few && fresh, detail: '老存档读进来：进度到了的、手里有的都还在，不重新弹提示；刚开局的老存档照样一步一步来' };
  });

  check('save_normalize', () => {
    const d = defaultSave();
    const junk = [null, 42, 'x', {}, { v: 999, power: 5 }, { v: 1, sun: 5 }].every(x => JSON.stringify(normalizeSave(x)) === JSON.stringify(d));
    const odd = normalizeSave({ v: d.v, cards: 3, un: { rack: 1, shop: 'yes', nope: 1 }, unAt: 99, reach: 99, hints: { scratch: 1, x: 1 } });
    const unOk = JSON.stringify(odd.un) === '{"rack":1}' && odd.unAt === 3 && odd.reach === tiers.length - 1 && JSON.stringify(odd.hints) === '{"scratch":1}';
    const fixed = normalizeSave({ v: d.v, power: NaN, spark: -5, lv: { edge: 999, luck: 'a' }, sel: 77, top: 99, streak: [1e9] });
    const clamped = fixed.power === 0 && fixed.spark === 0 && fixed.lv.edge === upgrades.edge.max && fixed.lv.luck === 0 && fixed.sel === tiers.length - 1 && fixed.top === tiers.length - 1 && saveIsFinite(fixed);
    const g = createGame({ seed: 5 });
    g.start(); toActive(g); scratchAll(g);
    const round = JSON.stringify(normalizeSave(JSON.parse(JSON.stringify(g.state.save)))) === JSON.stringify(g.state.save);
    return { pass: junk && clamped && round && unOk, detail: '坏存档回到默认值，越界的数被夹回范围，正常存档读回来不变' };
  });

  return out;
}
