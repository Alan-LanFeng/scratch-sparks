// 刮出火花 · 自测：用固定种子另开几局，把开局、刮卡、结算、连击、过载、保底、高压卡、升级、逐步解锁、回炉口、放电线圈、发卡机、电鳗缸、剧情消息、通关、重开各走一遍。
// 不碰正在玩的那一局，也不碰 DOM，所以浏览器和 Node 里都能跑。
import { config, tiers, goal, upgrades, unlocks, upGate, unlockGap } from './config.js';
import { createGame as newGame, normalizeSave, defaultSave } from './game.js';
import { beats, sides, storyGap } from './story.js';
import { makeRng, generateCard, evaluateCard, upgradeCost, expectedReturn, allTiers, winSize } from './rules.js';

const finite = v => typeof v === 'number' && Number.isFinite(v);
export function saveIsFinite(sv) {
  return ['power', 'spark', 'totalPower', 'cards', 'wins', 'best', 'charged', 'top', 'time', 'serial', 'binned', 'zaps', 'coil', 'read', 'beat', 'msgT', 'eelGifts', 'eelCd', 'eelMad'].every(k => finite(sv[k]) && sv[k] >= 0) && sv.coil <= 1 && finite(sv.binAt) && sv.binAt >= -1
    && finite(sv.wonAt) && sv.wonAt >= -1 && Array.isArray(sv.msgs) && sv.read <= sv.msgs.length && sv.beat <= beats.length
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
    const sv0 = g.state.save;
    sv0.msgs.push('m14'); sv0.read = sv0.msgs.length - 1;      // 「够了，买下总闸」还没看就去刮了
    scratchAll(g);
    const won = g.state.phase === 'win' && g.state.save.won === true && sv0.read === sv0.msgs.length && sv0.wonAt === sv0.cards;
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
    let noCombo = true, noCharged = true, autoAt = 0, dealerKnown = false;
    for (let i = 0; i < 40 && sv.cards < 40; i++) {
      if (!seen.includes('combo') && s.combo.n > 0) noCombo = false;
      if (!seen.includes('charged') && s.card?.data.charged) noCharged = false;
      sv.spark += 30; sv.totalPower += 60;                     // 让带资源条件的那几项也按张数放出来
      if (sv.cards >= 12) sv.top = Math.max(sv.top, 2);        // 买过一张「幸运数字」：霓虹街要用
      one();
      if (!autoAt && seen.includes('auto')) { autoAt = sv.cards; dealerKnown = sv.hints.dealer === 1; }      // 放出来的那一刻就记下：中途刷新也不会误报「搬到桌面上了」
    }
    // 按张数放的那几样，先后和表里一样；「总闸」看的是电，可以插在中间。每样只出现一次。
    const byCards = unlocks.filter(u => u.when.cards != null).map(u => u.id);
    const inOrder = seen.filter(id => byCards.includes(id)).join() === byCards.join() && unlocks.every(u => seen.filter(id => id === u.id).length === 1);
    const autoOk = autoAt > 0 && s.card != null;                // 「自动续卡」放出来以后，下一张自己上
    // 不占间隔的（寻呼机）不算；别的两两之间至少隔 unlockGap 张
    const paid = at.filter((c, i) => !unlocks.find(u => u.id === seen[i]).free);
    const spaced = paid.every((c, i) => i === 0 || c - paid[i - 1] >= unlockGap) && at[seen.indexOf('pager')] === unlocks.find(u => u.id === 'pager').when.cards;
    const chargedAt = at[seen.indexOf('charged')];
    const opened = Object.keys(upgrades).every(k => g.upOpen(k)) && sv.un.goal === 1;
    const covered = Object.keys(upgrades).every(k => unlocks.some(u => u.id === upGate[k]));
    const why = Object.entries({ firstWins, shut, manual, rack, noCombo, noCharged, inOrder, spaced, opened, covered, autoOk, dealerKnown, chargedCard, charged: chargedAt >= 18 }).filter(([, v]) => !v).map(([k]) => k).join();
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

  check('bin_toss_recycles_sparks', () => {
    const g = createGame({ seed: 71 }), s = g.state, sv = s.save;
    g.start(); toActive(g);
    const early = !g.hold(true) && !g.toss(true).ok;                     // 没刮完的卡抓不起来
    scratchAll(g); g.drain();
    const tier = s.card.tier, base = Math.max(1, Math.round(tier.spark * config.binRate));
    const held = g.hold(true);
    wait(g, 3);
    const stays = held && s.card?.state === 'resolved';                  // 抓在手里：不走
    let before = sv.spark;
    const r1 = g.toss(true);
    const ev = g.drain().find(e => e.type === 'toss');
    const first = r1.ok && r1.hit && sv.spark - before === base && s.bin.streak === 1 && sv.binned === 1 && ev?.spark === base && s.card.state === 'exit';
    wait(g, config.tossTime + 0.1);
    const next = !!s.card && s.card.state !== 'exit';                    // 发卡机开着：甩走以后下一张自己上
    toActive(g); scratchAll(g); before = sv.spark;
    g.toss(true, true);                                                  // 连进第二张，又甩得正
    const second = sv.spark - before === Math.max(1, Math.round(s.card.tier.spark * config.binRate * (1 + config.binStep) * config.binClean)) && s.bin.streak === 2;
    wait(g, config.tossTime + 0.1); toActive(g); scratchAll(g); before = sv.spark;
    g.toss(false);                                                       // 没进：不回收，连进数清零
    const miss = sv.spark === before && s.bin.streak === 0 && sv.binned === 2;
    wait(g, config.tossTime + 0.1); toActive(g); scratchAll(g); g.toss(true);
    wait(g, config.tossTime + 0.1); toActive(g); scratchAll(g);
    const one = s.bin.streak === 1;
    wait(g, 4);                                                          // 这一张不甩，让它自己走：连进数清零
    const lapse = s.bin.streak === 0;
    const fresh = newGame({ seed: 72 });                                 // 回炉口没放出来之前：抓不了，也甩不了
    fresh.start(); toActive(fresh); scratchAll(fresh);
    const locked = !fresh.has('bin') && !fresh.hold(true) && !fresh.toss(true).ok && fresh.state.card.state === 'resolved';
    const why = Object.entries({ early, stays, first, next, second, miss, one, lapse, locked }).filter(([, v]) => !v).map(([k]) => k).join();
    return { pass: !why, detail: why ? `没过：${why}` : `甩进回炉口回收 ${base} 火花，连进、甩得正都加码；没进或者让卡自己走，连进数清零` };
  });

  check('coil_charges_by_hand_then_zaps', () => {
    const g = createGame({ seed: 81 }), s = g.state, sv = s.save;
    g.select(0); g.start(); toActive(g);
    const empty = sv.coil === 0 && g.zap().why === 'charge';
    let ready = 0, cards = 0;
    const note = () => { for (const e of g.drain()) if (e.type === 'coilReady') ready++; };
    while (sv.coil < 1 && cards < 12) { toActive(g); scratchAll(g); note(); cards++; for (let i = 0; i < 200 && s.card?.state !== 'active' && s.card?.state !== 'enter'; i++) g.tick(STEP); note(); }
    const charged = sv.coil === 1 && ready === 1 && cards >= 2 && cards <= 8;
    toActive(g);
    const c = s.card, n = c.data.cells.length, want = Math.min(n, Math.max(config.coilMin, Math.ceil(n * config.coilShare)));
    const z = g.zap();
    const evs = g.drain(), zapEv = evs.find(e => e.type === 'zap');
    const opened = z.ok && z.cells === want && c.board.openCount === want && zapEv?.cells.length === want && sv.coil === 0 && sv.zaps === 1;
    const again = g.zap().why === 'charge';                              // 放电本身不给线圈充电
    // 硬涂层（刮片 0 级刮一遍只掉一部分）：放电也是一遍刮透
    const hard = createGame({ seed: 82 }), hs = hard.state;
    hs.save.power = 1e9; hs.save.coil = 1; hard.select(tiers.length - 1); hard.start(); toActive(hard);
    const hz = hard.zap(), hc = hs.card;
    const through = hz.ok && hc.board.openCount === hz.cells && hc.tier.hardness > 1;
    // 小马达刮的只算一小部分
    const m = createGame({ seed: 83 }), ms = m.state;
    ms.save.lv.motor = 3; ms.save.motorOn = true; m.select(0); m.start();
    for (let i = 0; i < 900 && ms.save.cards < 1; i++) m.tick(STEP);
    const slow = ms.save.cards >= 1 && ms.save.coil > 0 && ms.save.coil < 0.25;
    const noCard = (() => { const x = createGame({ seed: 84 }); x.state.save.coil = 1; x.state.save.auto = false; x.start(); toActive(x); scratchAll(x); return x.zap().why === 'card'; })();
    // 总闸只有一整格：线圈劈不了，电留着，卡一点没动
    const fin = createGame({ seed: 85 }), fs = fin.state;
    fs.save.power = goal.cost; fs.save.coil = 1; fin.start(); toActive(fin); fin.buyGoal(); scratchAll(fin); wait(fin, 3); toActive(fin);
    fs.save.coil = 1;
    const fz = fin.zap();
    const goalNo = fs.card?.index === -1 && fs.card.state === 'active' && fz.ok === false && fz.why === 'goal' && fs.save.coil === 1 && fs.card.board.openCount === 0 && fs.phase === 'playing';
    const why = Object.entries({ empty, charged, opened, again, through, slow, noCard, goalNo }).filter(([, v]) => !v).map(([k]) => k).join();
    return { pass: !why, detail: why ? `没过：${why}（充满用了 ${cards} 张，线圈 ${sv.coil}，马达 ${ms.save.coil.toFixed(3)}）` : `亲手刮 ${cards} 张充满；放一次电劈开 ${want}/${n} 格，硬涂层也一遍刮透；小马达刮的只算 ${Math.round(config.coilMotor * 100)}%；总闸劈不动` };
  });

  check('dealer_switch', () => {
    const g = createGame({ seed: 91 }), s = g.state;
    g.start(); finishCard(g);
    const autoOn = s.save.auto === true && !!s.card;                     // 开着：下一张自己上
    toActive(g); g.toggle('auto');
    scratchAll(g); for (let i = 0; i < 200 && s.card; i++) g.tick(STEP);
    const off = s.card === null;                                         // 关了：桌上空着，等人来买
    g.drain();
    g.toggle('auto');
    const on = !!s.card && s.card.state === 'enter' && g.drain().some(e => e.type === 'card');      // 桌上空着的时候打开：马上发一张
    const fresh = newGame({ seed: 92 });                                 // 发卡机没放出来之前：拨开关不发卡
    fresh.start(); finishCard(fresh);
    const before = fresh.state.card === null;
    fresh.toggle('auto'); fresh.toggle('auto');
    const locked = before && fresh.state.card === null;
    return { pass: autoOn && off && on && locked, detail: '发卡机开着，刮完自己发下一张；关了就不发；桌上空着的时候打开，马上发一张' };
  });

  check('new_desk_tools_come_with_hints', () => {
    const d = defaultSave(), had = ['rack', 'shop', 'auto', 'combo', 'size', 'luck', 'charged', 'motor', 'goal', 'hover'];
    // 上一版（有解锁记录、没有回炉口和线圈）的存档：这两样照常一样一样放出来，各带提示
    const prev = newGame({ seed: 93, save: { ...d, power: 900, spark: 5, totalPower: 2600, cards: 40, top: 2, sel: 0, reach: 2, un: Object.fromEntries(had.map(k => [k, 1])), unAt: 40, hints: { scratch: 1, rack: 1, edge: 1 } } });
    const seen = [], at = [];
    const note = g => { for (const e of g.drain()) if (e.type === 'feature') { seen.push(e.id); at.push(g.state.save.cards); } };
    prev.start(); note(prev);
    const none = seen.length === 0 && !prev.has('bin') && !prev.has('coil') && !prev.has('pager') && prev.has('auto');
    for (let i = 0; i < 10; i++) { toActive(prev); scratchAll(prev); note(prev); for (let k = 0; k < 200 && prev.state.card?.state !== 'active' && prev.state.card?.state !== 'enter'; k++) prev.tick(STEP); note(prev); }
    // 寻呼机不占间隔，刮完第一张就来；回炉口、线圈、霓虹街、电鳗缸照常隔着放
    const want = unlocks.filter(u => u.since).map(u => u.id), gaps = at.slice(2).map((c, i) => c - at[i + 1]);
    const stepwise = seen.join() === want.join() && at[0] === 41 && gaps.every(g => g >= unlockGap) && !prev.state.save.hints.bin;
    // 回炉口是在某张卡刮完的那一刻放出来的：那张卡还甩不了（回炉口要等它走了才摆上桌），下一张起才行
    const later = newGame({ seed: 95, save: { ...d, cards: 40, un: Object.fromEntries(had.map(k => [k, 1])), unAt: 30, hints: { scratch: 1, rack: 1, edge: 1 } } });
    later.start(); toActive(later); scratchAll(later);
    const notYet = later.has('bin') && later.state.card.canToss === false && !later.hold(true) && !later.toss(true).ok;
    const binAt = later.state.save.binAt === later.state.save.cards && later.state.save.cards > unlocks.find(u => u.id === 'bin').when.cards + config.binLearn;
    for (let k = 0; k < 200 && later.state.card?.state !== 'active'; k++) later.tick(STEP);
    scratchAll(later);
    // 放得晚的回炉口，头几张也多等一会儿（卡上有手势提示）；嫌慢点一下，还是马上走
    const lc = later.state.card;
    const longest = Math.max(config.binWait, config.holdBig) + 0.3;      // 平常最久也就停这么长
    wait(later, longest);
    const learns = binAt && lc.state === 'resolved' && config.binLearnWait > longest + 0.2;
    later.skip(); later.tick(STEP);
    const skips = lc.state === 'exit';
    for (let k = 0; k < 200 && later.state.card?.state !== 'active'; k++) later.tick(STEP);
    scratchAll(later);
    const nextOne = later.state.card.canToss === true && later.hold(true) && later.toss(true).ok;
    // 更早的（没有解锁记录的）老存档：别的悄悄补齐，这两样也留着照常提示
    const old = newGame({ seed: 94, save: { v: d.v, power: 900, spark: 5, totalPower: 2600, cards: 31, wins: 12, top: 2, lv: { edge: 3, size: 1, luck: 0, motor: 0 }, sel: 0 } });
    old.start();
    const quiet = old.drain().every(e => e.type !== 'feature') && old.has('auto') && ['bin', 'coil', 'pager', 'street', 'eel'].every(id => !old.has(id)) && !old.state.save.hints.bin && !old.state.save.hints.dealer && old.state.save.hints.scratch === 1;
    const since = unlocks.filter(u => u.since).map(u => u.id).join() === 'pager,bin,coil,street,eel';
    const ok = none && stepwise && quiet && since && notYet && learns && skips && nextOne;
    return { pass: ok, detail: ok ? `老存档读进来不会悄悄多出东西：${seen.join('、')} 在第 ${at.join('、')} 张后先后放出来，各提示一次；回炉口从放出来的下一张卡起才能甩` : `没过：${JSON.stringify({ none, stepwise, quiet, since, notYet, learns, skips, nextOne, seen, at })}` };
  });

  check('story_arrives_in_order', () => {
    // 寻呼机放出来之前一条都不来
    const pre = newGame({ seed: 71 });
    pre.start(); toActive(pre);
    let quietBefore = true;
    for (let i = 0; i < 20 / STEP; i++) { pre.tick(STEP); if (pre.drain().some(e => e.type === 'msg')) quietBefore = false; }
    quietBefore = quietBefore && pre.state.save.msgs.length === 0 && !pre.has('pager');
    // 条件一下子全满足：还是按顺序一条一条来，两条之间至少隔 storyGap 秒；主线发完才轮到支线
    const g = createGame({ seed: 72 }), s = g.state, sv = s.save, got = [], times = [];
    let twoAtOnce = false;
    const run = sec => { for (let i = 0; i < sec / STEP; i++) { g.tick(STEP); const m = g.drain().filter(e => e.type === 'msg'); if (m.length > 1) twoAtOnce = true; for (const e of m) { got.push(e.id); times.push(sv.time); } } };
    g.start(); toActive(g); run(1);
    const first = got.join() === 'm1';
    const replied = g.reply('m1', 1) && sv.re.m1 === 1 && sv.read === 1 && !g.reply('m1', 0) && !g.reply('m2', 0) && !g.readMsg();
    Object.assign(sv, { top: 5, totalPower: 3e6, power: 6e6, cards: 30 });
    run(beats.filter(b => !b.post).length * storyGap + 4);
    const mains = beats.filter(b => !b.post).map(b => b.id);
    const ordered = got.join() === [...mains, 's-eel'].join();
    const spaced = times.every((t, i) => i === 0 || t - times[i - 1] >= storyGap - 1e-6);
    // 看消息：一条一条往后翻，翻完就停
    let reads = 0;
    while (g.readMsg()) reads++;
    const readAll = reads === got.length - 1 && sv.read === sv.msgs.length;
    // 通关以后：后记按顺序来；「通关以后又刮了 20 张」那条要等张数到了
    Object.assign(sv, { won: true, wonAt: sv.cards });
    got.length = 0; times.length = 0;
    run(beats.filter(b => b.post).length * storyGap + 4);
    const post = got.join() === beats.filter(b => b.post).map(b => b.id).join();
    sv.cards += 20; run(storyGap + 1);
    const p20 = got[got.length - 1] === 's-p20';
    // 通关前没来得及发的主线，通关以后就跳过，直接发后记
    const skip = createGame({ seed: 73 }), ss = skip.state.save;
    skip.start(); toActive(skip);
    for (let i = 0; i < 1 / STEP; i++) skip.tick(STEP);
    skip.drain();
    Object.assign(ss, { won: true, wonAt: ss.cards });
    const sk = [];
    for (let i = 0; i < (storyGap + 1) / STEP; i++) { skip.tick(STEP); for (const e of skip.drain()) if (e.type === 'msg') sk.push(e.id); }
    const skips = ss.msgs.join() === 'm1,e1' && sk.join() === 'e1' && ss.beat === beats.findIndex(b => b.id === 'e1') + 1;
    // 存档读回来一样
    const round = JSON.stringify(normalizeSave(JSON.parse(JSON.stringify(sv)))) === JSON.stringify(sv);
    const why = Object.entries({ quietBefore, first, replied, ordered, spaced, twoAtOnce: !twoAtOnce, readAll, post, p20, skips, round }).filter(([, v]) => !v).map(([k]) => k).join();
    return { pass: !why, detail: why ? `没过：${why}（${sv.msgs.join()}）` : `寻呼机放出来之前不来消息；主线 ${mains.length} 条按顺序、每条至少隔 ${storyGap} 秒；回复记下来；通关后发后记，没发完的主线跳过` };
  });

  check('old_save_story_catch_up', () => {
    const d = defaultSave(), had = ['rack', 'shop', 'auto', 'bin', 'combo', 'size', 'coil', 'luck', 'charged', 'motor', 'goal', 'hover'];
    // 上一版（有解锁记录、没有剧情）的存档：走过的剧情悄悄记进记录，只有最近一条主线算没看；寻呼机照常带提示放出来
    const raw = { ...d, power: 50000, spark: 30, totalPower: 90000, cards: 120, top: 3, sel: 0, reach: 3, time: 900, un: Object.fromEntries(had.map(k => [k, 1])), unAt: 120, hints: { scratch: 1, rack: 1, edge: 1 } };
    delete raw.msgs; delete raw.read; delete raw.beat; delete raw.msgT; delete raw.re; delete raw.flags; delete raw.wonAt; delete raw.eelGifts;
    const g = newGame({ seed: 81, save: raw }), sv = g.state.save;
    g.start();
    const quiet = g.drain().every(e => e.type !== 'msg' && e.type !== 'feature') && !g.has('pager');
    const want = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 's-100', 'm8'];
    const caught = sv.msgs.join() === want.join() && sv.read === want.length - 1 && sv.beat === 8;
    const evs = [];
    toActive(g); scratchAll(g);
    for (let i = 0; i < 12 / STEP; i++) { g.tick(STEP); evs.push(...g.drain()); }
    const pager = evs.some(e => e.type === 'feature' && e.id === 'pager') && !evs.some(e => e.type === 'msg') && sv.msgs.length === want.length;
    // 更早的（没有解锁记录的）老存档也一样补
    const older = newGame({ seed: 82, save: { v: d.v, power: 900, spark: 5, totalPower: 2600, cards: 31, wins: 12, top: 2, lv: { edge: 3, size: 1, luck: 0, motor: 0 }, sel: 0 } });
    const olderOk = older.state.save.msgs.join() === 'm1,m2,m3,m4,m5,m6' && older.state.save.read === 5;
    // 一张都没刮过的：什么都不补
    const blank = newGame({ seed: 83, save: { v: d.v, power: 20 } });
    const blankOk = blank.state.save.msgs.length === 0 && blank.state.save.read === 0;
    const why = Object.entries({ quiet, caught, pager, olderOk, blankOk }).filter(([, v]) => !v).map(([k]) => k).join();
    return { pass: !why, detail: why ? `没过：${why}（${sv.msgs.join()} / ${older.state.save.msgs.join()}）` : `老存档读进来补上已经走过的 ${want.length} 条消息，只留最近一条没看；寻呼机照常带提示放出来，不会一下子来一串` };
  });

  check('story_edge_cases', () => {
    // 一到五百万就买总闸的人：手里的电花掉了，最后两条照样来（总闸上桌也算）
    const g = createGame({ seed: 74 }), sv = g.state.save, got = [];
    g.start(); toActive(g); g.drain();
    const i13 = beats.findIndex(b => b.id === 'm13');
    Object.assign(sv, { beat: i13, msgs: beats.slice(0, i13).map(b => b.id), read: i13, msgT: sv.time - storyGap - 1, power: 1000, flags: { goal: 1 } });
    for (let i = 0; i < (storyGap * 2 + 2) / STEP; i++) { g.tick(STEP); for (const e of g.drain()) if (e.type === 'msg') got.push(e.id); }
    const lastTwo = got.slice(0, 2).join() === 'm13,m14';
    // 通关以后才读到有剧情的版本：走过的都算看过，后记不会排在一条通关前的话后面
    const d = defaultSave(), raw = { ...d, power: 3.5e6, totalPower: 9e6, cards: 400, top: 5, won: true, time: 3000, un: { rack: 1, shop: 1, goal: 1 } };
    delete raw.msgs; delete raw.read; delete raw.beat; delete raw.msgT; delete raw.re; delete raw.flags; delete raw.wonAt;
    const won = newGame({ seed: 75, save: raw }).state.save;
    const wonRead = won.msgs.length > 0 && won.read === won.msgs.length;
    // 坏存档里混进 'constructor' 这种 id：丢掉，主线进度还是个数
    const bad = normalizeSave({ ...defaultSave(), cards: 5, msgs: ['m1', 'constructor', 'toString', '__proto__'], read: 4, beat: 1 });
    const noNaN = bad.msgs.join() === 'm1' && bad.beat === 1 && bad.read === 1 && saveIsFinite(bad);
    // 电鳗刚放过电就刷新页面：还在歇，不能白拿一次；生气也接着生
    const e1 = createGame({ seed: 76 });
    e1.start(); toActive(e1); e1.drain();
    e1.tapEel(); wait(e1, 2);
    const back = newGame({ seed: 77, save: normalizeSave(JSON.parse(JSON.stringify(e1.state.save))) });
    back.unlockAll(); back.start();
    const rested = back.state.eel.cd > config.eelRest - 3 && back.tapEel().why === 'rest';
    const why = Object.entries({ lastTwo, wonRead, noNaN, rested }).filter(([, v]) => !v).map(([k]) => k).join();
    return { pass: !why, detail: why ? `没过：${why}（${got.join()} / read ${won.read}/${won.msgs.length} / ${JSON.stringify({ msgs: bad.msgs, beat: bad.beat })}）` : '买下总闸以后最后两条照样来；通关的老存档补剧情全算看过；坏 id 不会带出 NaN；刷新页面电鳗接着歇' };
  });

  check('eel_gives_sparks_then_rests', () => {
    const locked = newGame({ seed: 91 });
    locked.start();
    const lockedNo = locked.tapEel().why === 'locked';
    const g = createGame({ seed: 92 }), s = g.state, sv = s.save, evs = [];
    const idle = createGame({ seed: 90 });
    const phaseNo = idle.tapEel().why === 'phase';
    const run = sec => { for (let i = 0; i < sec / STEP; i++) { g.tick(STEP); evs.push(...g.drain()); } };
    g.start(); toActive(g); g.drain();
    const before = sv.spark, want = Math.max(config.eelMin, Math.round(s.card.tier.spark * config.eelShare));
    const r1 = g.tapEel(); evs.push(...g.drain());
    const gives = r1.ok && r1.spark === want && sv.spark === before + want && sv.eelGifts === 1 && evs.some(e => e.type === 'eelZap' && e.spark === want);
    // 歇着的时候敲：不给；2.5 秒里敲满 3 下，生气 8 秒
    const r2 = g.tapEel(); run(0.5);
    const r3 = g.tapEel(); run(0.5);
    const r4 = g.tapEel(); evs.push(...g.drain());
    const rests = !r2.ok && r2.why === 'rest' && !r3.ok && r3.why === 'rest' && sv.spark === before + want;
    const mad = !r4.ok && r4.why === 'mad' && evs.some(e => e.type === 'eelMad') && sv.flags.mad === 1 && s.eel.mad > 0;
    run(config.eelMadTime - 1);
    const stillMad = g.tapEel().why === 'mad';
    run(1.2);
    const calm = s.eel.mad === 0;
    // 歇满 eelRest 秒：响一声「好了」，又能敲
    evs.length = 0;
    run(config.eelRest - config.eelMadTime);
    const ready = evs.some(e => e.type === 'eelReady') && s.eel.cd === 0 && g.tapEel().ok && sv.eelGifts === 2;
    // 重新开始：小电也重新开始
    g.reset();
    const fresh = s.eel.cd === 0 && s.eel.mad === 0;
    const why = Object.entries({ lockedNo, phaseNo, gives, rests, mad, stillMad, calm, ready, fresh }).filter(([, v]) => !v).map(([k]) => k).join();
    return { pass: !why, detail: why ? `没过：${why}` : `敲一下给 ${want} 火花（这张卡火花的 ${config.eelShare * 100}%），歇 ${config.eelRest} 秒；歇着时连敲 ${config.eelMadTaps} 下它生气 ${config.eelMadTime} 秒` };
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
