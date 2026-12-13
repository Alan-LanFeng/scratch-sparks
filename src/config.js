// 刮出火花 · 全部可调参数都在这个文件里。
// 改数值只动这里：手感和特效强度在 config，卡的价格和中奖表在 tiers，升级价格在 upgrades。

export const config = {
  // 卡面逻辑尺寸和刮开判定网格（每格 4×4 逻辑像素）
  cardW: 640,
  cardH: 400,
  gridW: 160,
  gridH: 100,

  // 手感
  cellRevealAt: 0.6,     // 一格刮到这个比例就整格揭开
  baseRadius: 18,        // 刮片尺寸 0 级的刮开半径（逻辑像素）
  radiusStep: 5,         // 刮片尺寸每级增加的半径
  minStrength: 0.1,      // 刮片远软于涂层时，每次刮掉的最少比例

  // 连击：连着刮，从第二张起每张奖金多 comboStep；连到第 comboMax 张就「过载」
  comboWindow: 8,        // 结算后多少秒内刮完下一张才算连击
  comboStep: 0.06,       // 每多连一张，奖金 +6%
  comboMax: 10,
  // 过载：持续 overloadTime 秒，期间每张卡的奖金乘 overloadMult（不再叠连击加成），结束后连击清零重新攒
  overloadTime: 12,
  overloadMult: 3,

  // 运气
  pityAfter: 3,          // 同一种卡连输这么多张后，下一张必中
  firstMult: 2,                 // 每种卡的第一张至少中这么多倍（逐步解锁时照着提示换卡，不会一把输光）
  luckStep: 0.14,        // 手气每级让中奖权重 +14%

  // 高压卡：随机出现，必中，奖金乘 chargedMult
  chargedChance: 0.04,
  chargedMult: 3,

  // 开局送的电
  startPower: 20,

  // 节奏（秒）
  enterTime: 0.34,
  holdWin: 1.15,
  holdBig: 1.7,          // 大奖多停一会儿，把特效放完
  holdLose: 0.6,
  exitTime: 0.26,

  // 小马达各级移动速度（逻辑像素/秒），0 级表示未解锁
  motorSpeeds: [0, 240, 340, 470, 640, 840, 1080],

  // 回炉口：刮完的卡甩进去，回收一点火花；连着甩进去，回收得越来越多
  binRate: 0.25,         // 甩进去一张，回收这张卡整张火花的这么多
  binStep: 0.12,         // 每多连进一张，多回收 12%
  binMax: 8,             // 加码加到连进第几张为止
  binClean: 1.5,         // 甩得正（正对着回炉口）：这一张多回收一半
  binWait: 0.9,          // 回炉口放出来以后，亲手刮完的卡至少在桌上停这么久，来得及抓
  binLearn: 4,           // 回炉口刚放出来的头几张，还没甩进去过：多等一会儿，卡上有手势提示
  binLearnWait: 2.6,
  tossTime: 0.42,        // 甩出去的卡飞多久

  // 放电线圈：亲手刮掉 coilCards 张卡的涂层就充满（小马达刮的只算 coilMotor 成）；
  // 放一次电，劈开桌上这张卡 coilShare 的格子，至少 coilMin 格
  coilCards: 2.2,
  coilMotor: 0.35,
  coilShare: 0.45,
  coilMin: 2,

  // 电鳗缸：敲一下玻璃，小电放一道电，给桌上这张卡整张火花的 eelShare（至少 eelMin）；放完歇 eelRest 秒才能再放。
  // 歇着的时候 eelMadWin 秒里连敲 eelMadTaps 下，它生气 eelMadTime 秒，这期间敲了也不给。eelSleep 秒没人亲手刮卡，它就睡着（只是画面）
  eelShare: 0.6,
  eelMin: 2,
  eelRest: 18,
  eelMadTaps: 3,
  eelMadWin: 2.5,
  eelMadTime: 8,
  eelSleep: 25,
};

// 特效强度。想更克制就把数调小；设置里的「减弱闪光和震动」会再整体打折。
export const juice = {
  shakePx: 16,           // 震屏最大位移（CSS 像素）
  shakeDecay: 1.9,       // 震动每秒衰减多少
  hitStop: [0, 0.05, 0.12],          // 来电、带劲、爆表三档奖的顿帧秒数
  winShake: [0.16, 0.42, 0.9],
  winFlash: [0.08, 0.20, 0.38],
  aberration: [0.25, 0.7, 1.6],      // 色差强度
  bloom: 0.9,            // 泛光强度（只在 WebGPU 下有）
  calmScale: 0.3,        // 「减弱闪光和震动」打开后，震动和闪光乘这个数
};

// 每张卡：cost 价格（电），hardness 涂层硬度，spark 整张刮完擦出的火花，
// table 是 [奖金倍数, 权重]，倍数乘以价格就是奖金（试电免费，按 1 计）。
// inkA / inkB 是这张卡的两种霓虹色，foil 是涂层的样式编号。
export const tiers = [
  {
    id: 'test', name: '试电', en: 'TEST PEN', cost: 0, hardness: 1, spark: 6, rule: 'find', foil: 0,
    hint: '刮出闪电就来电', inkA: '#2ee6ff', inkB: '#e9ff3a',
    table: [[0, 26], [1, 34], [2, 20], [3, 10], [5, 6], [8, 3], [15, 1]],
  },
  {
    id: 'trio', name: '三连', en: 'TRIPLE', cost: 10, hardness: 2, spark: 10, rule: 'match3', foil: 1,
    hint: '三格金额相同，就中这个金额', inkA: '#ff3fa4', inkB: '#ffe14a',
    table: [[0, 55], [1, 20], [2, 13], [5, 8], [12, 3], [40, 0.8], [150, 0.2]],
  },
  {
    id: 'lucky', name: '幸运数字', en: 'LUCKY NO.', cost: 80, hardness: 3, spark: 16, rule: 'key', foil: 2,
    hint: '数字和「幸运数字」相同的格子中奖', inkA: '#b8ff3c', inkB: '#2ee6ff',
    table: [[0, 52], [0.5, 12], [1, 15], [2, 10], [4, 6], [10, 3.4], [30, 1.3], [100, 0.3]],
  },
  {
    id: 'duel', name: '三局对决', en: 'VERSUS', cost: 600, hardness: 5, spark: 26, rule: 'duel', foil: 3,
    hint: '你的点数比对手大，这一局就中奖', inkA: '#ff8a3d', inkB: '#ff3fa4',
    table: [[0, 54], [0.5, 12], [1, 15], [2, 10], [5, 6], [15, 2.6], [50, 0.7], [200, 0.1]],
  },
  {
    id: 'wire', name: '接线', en: 'CIRCUIT', cost: 5000, hardness: 7, spark: 42, rule: 'lines', foil: 4,
    hint: '三个亮点连成一线就通电，线越多越大', inkA: '#9b7bff', inkB: '#2ee6ff',
    table: [[0, 60], [1.5, 26], [4, 9], [12, 3.6], [40, 1], [300, 0.1]],
  },
  {
    id: 'trafo', name: '变压器', en: 'AMPLIFIER', cost: 40000, hardness: 9, spark: 70, rule: 'multi', foil: 5,
    hint: '所有电量相加，再乘上所有倍率', inkA: '#ffd23f', inkB: '#ff3fa4',
    table: [[0, 54], [0.4, 13], [1, 15], [2.5, 10], [6, 5.5], [20, 1.9], [80, 0.5], [400, 0.1]],
  },
];

// 终局卡：买下并整张刮开就通关。
export const goal = {
  id: 'main', name: '总闸', en: 'MAIN SWITCH', cost: 5000000, hardness: 11, spark: 200, rule: 'final', foil: 6,
  hint: '整张刮开，全场通电', inkA: '#ffffff', inkB: '#e9ff3a', table: [[1, 1]],
};

// 升级：cur 是花哪种资源，价格 = base × growth^当前等级。
export const upgrades = {
  edge: { name: '刮片材质', cur: 'spark', max: 11, base: 14, growth: 1.75, desc: '刮得更干净，硬涂层也能一遍刮开' },
  size: { name: '刮片尺寸', cur: 'spark', max: 8, base: 20, growth: 1.9, desc: '一次刮开的范围更大' },
  luck: { name: '手气', cur: 'power', max: 10, base: 30, growth: 2.7, desc: '所有卡更容易中奖' },
  motor: { name: '小马达', cur: 'power', max: 6, base: 250, growth: 3.2, desc: '自动帮你刮卡，升级后更快' },
};

// 逐步解锁。开局桌上只有一张卡和「电」的读数，别的东西一样一样地放出来，每放出一样，卡片下面弹一张提示卡。
// when 里的条件要全部满足：cards 刮完了多少张，spark 手里的火花，total 一共赢过多少电，top 买过的最贵的卡，has 另一项已经解锁。
// 表的先后就是放出来的先后；两样之间至少隔 unlockGap 张卡，提示卡不会挤成一堆。
// ups：这一项放出来哪几个升级。kind：提示卡上的小标题。text 不写就用升级自己的说明。at：提示卡指向哪儿。
// 「高压卡」是发牌的时候放出来的：条件到了，下一张就是高压卡。新卡（卡架上一张一张多出来）不在这张表里，见 game.js 的 reach。
// 每种卡的第一张必中、至少翻倍（config.firstMult），所以提示卡可以放心地叫人去试新卡。
// since：这一项是哪一版才有的。有解锁记录之前的老存档补齐进度时跳过带 since 的：没人见过的新东西，得照常弹一次提示。
// 桌上的东西（发卡机、回炉口、放电线圈、电鳗缸）是让手上有事做的：甩卡、放电、敲鱼缸都要自己动手，不做也不亏。
// free：不占解锁间隔，也不用等间隔（寻呼机：剧情从第三张卡开始讲，后面的解锁照原来的节奏走）。
// 寻呼机、霓虹街、电鳗缸是讲剧情的三样（见 story.js）：不用它们不亏，电鳗给的火花也只是一点零头。
export const unlocks = [
  { id: 'rack',    when: { cards: 2 },                              kind: '新功能', name: '卡架',       at: 'rack',    text: '这里换卡。贵的卡奖更大，涂层也更硬。先试试「三连」：每种卡的第一张必中，至少翻倍。' },
  { id: 'pager',   when: { cards: 3 },   free: true, since: 4,        kind: '新功能', name: '寻呼机',     at: 'pager',   text: '老板阿蔓留下的寻呼机，街坊们会发消息来。灯一闪就是有新消息，点它看下一条；没有新消息时点它，往前翻。' },
  { id: 'shop',    when: { cards: 4, spark: 14 },   ups: ['edge'],  kind: '新功能', name: '火花和升级', at: 'shop',    text: '刮的时候会擦出火花，火花用来升级刮片。先升「刮片材质」：硬涂层也能一遍刮开。' },
  { id: 'auto',    when: { cards: 6, has: 'shop' },                 kind: '新功能', name: '发卡机',     at: 'dealer',  text: '装上了：刮完一张，它自己发下一张。点它一下可以关掉。' },
  { id: 'bin',     when: { cards: 8 },             since: 3,        kind: '新玩法', name: '回炉口',     at: 'bin',     text: '刮完的卡不用等它自己走：按住它，往「回炉口」一甩。甩进去回收一点火花，连着进还加码。' },
  { id: 'combo',   when: { cards: 9 },                              kind: '新玩法', name: '连击',       at: 'combo',   text: '连着刮，奖金一张比一张高。连到第 10 张就「过载」：12 秒内奖金 ×3。' },
  { id: 'size',    when: { cards: 12, has: 'shop' }, ups: ['size'], kind: '新升级', name: '刮片尺寸',   at: 'shop' },
  { id: 'coil',    when: { cards: 14 },            since: 3,        kind: '新玩法', name: '放电线圈',   at: 'coil',    text: '你亲手刮卡的时候它在充电。充满了点它一下：一道闪电替你劈开几格，硬卡上最好使。' },
  { id: 'luck',    when: { cards: 15, total: 40, has: 'shop' }, ups: ['luck'], kind: '新升级', name: '手气', at: 'shop', text: '用电买。所有卡更容易中奖。' },
  { id: 'street',  when: { cards: 16, top: 2 },     since: 4,        kind: '新功能', name: '霓虹街',     at: 'street',  text: '你刮出来的电都接到了这条街上：电越多，亮的窗户越多；买到更贵的卡，就有一家店的招牌亮起来。点亮着的楼看看。' },
  { id: 'charged', when: { cards: 18 },                             kind: '新玩法', name: '高压卡',     at: 'card',    text: '桌上这张就是：必中，奖金 ×3。以后偶尔会再发一张。' },
  { id: 'motor',   when: { cards: 22, total: 150, has: 'shop' }, ups: ['motor'], kind: '新功能', name: '小马达', at: 'shop', text: '用电买。装上以后它替你自动刮，升级后更快。' },
  { id: 'goal',    when: { total: 400 },                            kind: '新目标', name: '总闸',       at: 'goal',    text: '最后一张卡。攒够 5,000,000 电买下它，整张刮开就通关。上面那道条是离它还有多远。' },
  { id: 'eel',     when: { cards: 26 },             since: 4,        kind: '新玩法', name: '电鳗缸',     at: 'eel',     text: '阿蔓养的电鳗「小电」。敲敲玻璃，它会放一道电，给你一点火花；歇一会儿才能再放，敲太勤它会生气。' },
  { id: 'hover',   when: { cards: 28, has: 'auto' },                kind: '新功能', name: '免按住',     at: 'hover',   text: '打开以后，鼠标移到卡上就刮，不用按着。' },
];
export const upGate = {};                 // 每个升级归哪一项解锁管
for (const u of unlocks) for (const k of u.ups || []) upGate[k] = u.id;
export const unlockGap = 2;

// 刮片材质 1–12 级的名字。
export const edgeNames = ['塑料', '尼龙', '亚克力', '黄铜', '不锈钢', '钛合金', '碳纤维', '钨钢', '陶瓷', '蓝宝石', '钻石', '等离子'];

// 涂层：暗色、亮色、镭射彩虹光强度、光泽度（给着色器用），顺序对应卡的 foil 编号。
export const foils = [
  { a: [0.36, 0.42, 0.56], b: [0.78, 0.86, 0.98], irid: 0.50, gloss: 0.90 }, // 试电：银
  { a: [0.80, 0.26, 0.56], b: [1.00, 0.72, 0.90], irid: 0.46, gloss: 0.90 }, // 三连：粉铬
  { a: [0.46, 0.70, 0.16], b: [0.88, 1.00, 0.52], irid: 0.42, gloss: 0.85 }, // 幸运数字：青柠
  { a: [0.82, 0.40, 0.16], b: [1.00, 0.76, 0.44], irid: 0.42, gloss: 0.90 }, // 三局对决：橙铜
  { a: [0.38, 0.32, 0.80], b: [0.76, 0.72, 1.00], irid: 0.55, gloss: 1.00 }, // 接线：紫钢
  { a: [0.80, 0.60, 0.14], b: [1.00, 0.92, 0.50], irid: 0.50, gloss: 1.00 }, // 变压器：金
  { a: [0.66, 0.68, 0.78], b: [1.00, 1.00, 1.00], irid: 1.00, gloss: 1.00 }, // 总闸：全镭射
];
