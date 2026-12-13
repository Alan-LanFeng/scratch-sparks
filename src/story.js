// 刮出火花 · 剧情：霓虹街停电夜。
// 寻呼机上的消息、霓虹街上每栋楼的话、走字屏的快讯都在这个文件里。哪条什么时候发由 game.js 的 checkStory 按这里的条件定，画面在 main.js。
// 故事：霓虹街停电第七天，只剩街角的刮卡铺还亮着。老板阿蔓把电封进刮刮卡，自己去了变电站（总闸被掐电的「灰盒电力」锁了）。
// 你刮出来的电接回街坊家里，一家一家亮起来；攒够五百万电，买下「总闸」整张刮开，整条街通电，阿蔓回来。
// 条件 when(sv) 只读存档：top 买过的最贵的卡（0–5），cards 刮了几张，totalPower 一共赢过的电，power 手里的电，won 通关了没有，
// un 已经放出来的功能，flags 一次性的事（over 第一次过载、big 第一次爆表、pity 连输到保底、bin8 回炉口八连进、goal 总闸上桌、mad 惹电鳗生气），
// wonAt 通关时刮了几张。

const GOAL = 5000000;      // 和 config.js 里总闸的价格一样

export const storyGap = 12;      // 两条消息之间至少隔几秒（游戏时间）

// 发消息的人：名字和颜色
export const people = {
  aman: { name: '阿蔓', col: '#e9ff3a' },
  fat: { name: '胖叔', col: '#ff8a3d' },
  rain: { name: '小雨', col: '#2ee6ff' },
  kun: { name: '阿坤', col: '#b38bff' },
  zhou: { name: '老周', col: '#ffd23f' },
  nai: { name: '奶奶', col: '#ff9ec7' },
  fuse: { name: '保险丝', col: '#ff3fa4' },
  grey: { name: '灰盒电力', col: '#8f8ab0' },
  me: { name: '你', col: '#ffffff' },
};

// 主线：按顺序一条一条来，前一条没发，后面的等着。re：两个回答，[你说的, 对方回的]。
// post：通关以后才发（点「继续刮」回到桌上之后）。通关前没来得及发的，通关以后就不发了。
export const beats = [
  { id: 'm1', by: 'aman', text: '店交给你了。电都封在卡里，刮出来先接给街坊。我去变电站看看。', re: [['收到', '好。'], ['工钱呢？', '火花归你。']], when: sv => sv.un.pager === 1 },
  { id: 'm2', by: 'fat', text: '便利店的冰柜有电了！雪糕一根没化。刮卡铺新来的？好样的。', when: sv => sv.top >= 1 },
  { id: 'm3', by: 'aman', text: '灰盒电力把整条街的电掐了，说咱们这儿「不赚钱」。他们不送，咱们自己刮。', when: sv => sv.cards >= 8 },
  { id: 'm4', by: 'rain', text: '我是 302 的小雨。台灯亮了，作业终于不用打着手电写了！', when: sv => sv.totalPower >= 150 },
  { id: 'm5', by: 'kun', text: '天台的音箱回来了，坤 FM 复播。今晚第一首，送给刮卡铺。', when: sv => sv.top >= 2 },
  { id: 'm6', by: 'aman', text: '变电站的总闸被灰盒锁了，要五百万电才撬得开。你攒，我在这儿守着。', re: [['交给我', '就知道你行。'], ['五百万？！', '对，五百万。不急，慢慢刮。']], when: sv => sv.un.goal === 1 },
  { id: 'm7', by: 'zhou', text: '修车铺通电了。我给你那台发卡机上了点油，听着顺多了吧？', when: sv => sv.top >= 3 },
  { id: 'm8', by: 'grey', text: '【灰盒电力】您所在区域因收益不足暂停供电。如需恢复，请办理灰盒尊享套餐，月费 999。', when: sv => sv.totalPower >= 20000 },
  { id: 'm9', by: 'nai', text: '面馆的灶又能点火了。孩子，给你留了一碗，记得来吃。楼顶的鸽子也不怕黑了。', when: sv => sv.top >= 4 },
  { id: 'm10', by: 'aman', text: '灰盒的车在街口转了三圈了。别理它，接着刮。', when: sv => sv.totalPower >= 300000 },
  { id: 'm11', by: 'fuse', text: '地下室通电！保险丝乐队今晚开唱，门票是一张刮过的卡。', when: sv => sv.top >= 5 },
  { id: 'm12', by: 'rain', text: '楼里都在数你还差多少电，我画了张进度表贴在楼道里。', when: sv => sv.power >= 1e6 || sv.totalPower >= 2e6 },
  { id: 'm13', by: 'grey', text: '【灰盒电力】检测到非法供电。请立即停止刮卡，否则……否则我们也没什么办法。', when: sv => sv.power >= 3e6 || sv.flags.goal === 1 },
  { id: 'm14', by: 'aman', text: '够了。去把总闸整张刮开。', when: sv => sv.power >= GOAL || sv.flags.goal === 1 },
  { id: 'e1', by: 'aman', post: true, text: '看见了吗？整条街。', when: sv => sv.won },
  { id: 'e2', by: 'fat', post: true, text: '今晚雪糕免费！', when: sv => sv.won },
  { id: 'e3', by: 'kun', post: true, text: '下一首，《全场通电》。', when: sv => sv.won },
  { id: 'e4', by: 'rain', post: true, text: '我从窗口数了，一盏都没落下。', when: sv => sv.won },
  { id: 'e5', by: 'aman', post: true, text: '我回来了。明天店照开，你还来吗？', re: [['来', '那我把卡备好。'], ['看情况', '……我还是把卡备好。']], when: sv => sv.won },
];

// 支线：各发一次，条件到了就发（主线有要发的先发主线）
export const sides = [
  { id: 's-bin', by: 'aman', text: '回炉口是我拿旧洗衣机滚筒改的，别把手伸进去。', when: sv => sv.binned >= 1 },
  { id: 's-over', by: 'kun', text: '刚才那一下过载，整栋楼的灯都闪了，我还以为是我打碟打的。', when: sv => sv.flags.over === 1 },
  { id: 's-big', by: 'fat', text: '刚才那一声是你？我冰柜门都震开了。', when: sv => sv.flags.big === 1 },
  { id: 's-chg', by: 'aman', text: '高压卡是我做的，几十张里才有一张。刮到算你运气。', when: sv => sv.charged >= 1 },
  { id: 's-zap', by: 'zhou', text: '线圈那一下劈得漂亮。下次劈之前喊一声，我好捂耳朵。', when: sv => sv.zaps >= 1 },
  { id: 's-eel', by: 'aman', text: '忘了说，柜台上那缸电鳗叫小电，我养的。敲敲玻璃它会放电，别敲太狠。', when: sv => sv.un.eel === 1 },
  { id: 's-mad', by: 'aman', text: '小电跟我告状了。', when: sv => sv.flags.mad === 1 },
  { id: 's-motor', by: 'zhou', text: '小马达是我那儿拆下来的雨刮器马达，转起来别客气。', when: sv => sv.lv.motor >= 1 },
  { id: 's-bin8', by: 'kun', text: '八连进炉？你该去打篮球。', when: sv => sv.flags.bin8 === 1 },
  { id: 's-pity', by: 'fat', text: '连着不中？别灰心，阿蔓的卡就这脾气，下一张准中。', when: sv => sv.flags.pity === 1 },
  { id: 's-goal', by: 'aman', text: '就是它。慢慢刮，别手抖。', when: sv => sv.flags.goal === 1 && !sv.won },
  { id: 's-100', by: 'rain', text: '你今晚刮了一百张了！我在窗口数的。', when: sv => sv.cards >= 100 },
  { id: 's-500', by: 'kun', text: '五百张了。手腕还好吗？', when: sv => sv.cards >= 500 },
  { id: 's-p20', by: 'aman', text: '灰盒电力今天上门道歉，带了一箱雪糕，被胖叔退回去了。', when: sv => sv.won && sv.wonAt >= 0 && sv.cards - sv.wonAt >= 20 },
  { id: 's-p60', by: 'rain', text: '我考了一百分。台灯功劳一半，你功劳一半。', when: sv => sv.won && sv.wonAt >= 0 && sv.cards - sv.wonAt >= 60 },
];

// 霓虹街：从左到右八栋楼。sign：招牌是哪种卡的图标（0–5 是卡架上的卡，6 是总闸，-1 没有招牌）；
// 招牌和背景第几圈霓虹一起亮：买过那种卡（变电站是通关）。win / cols：几扇窗、排几列，窗户按一共赢过的电一扇一扇亮。
// h：楼高（0–1）。always：一直亮着（刮卡铺）。onlyWon：通关才亮（变电站）。lines：点亮着的楼冒的话，轮着说；dark：还黑着的时候点它。
export const street = [
  { id: 'shop', name: '刮卡铺', sign: 0, win: 4, cols: 2, h: 0.56, always: true, lines: ['柜台上摆着发卡机和一缸电鳗。', '招牌上的「刮」字少了一点，阿蔓说这样更潮。'] },
  { id: 'fat', name: '胖叔便利', sign: 1, win: 4, cols: 2, h: 0.5, lines: ['胖叔在冰柜前数雪糕，一根没化。', '门口灯箱写着：刮卡铺的人买东西打八折。'] },
  { id: 'flats', name: '住宅楼', sign: -1, win: 12, cols: 3, h: 1, lines: ['302：小雨在写作业。', '401：有人在煮泡面，香味飘到街上。', '502：一只猫趴在窗台上看你。', '203：电视里在放灰盒电力的广告，被人关了。', '601：有人借着霓虹在阳台晾衣服。'] },
  { id: 'fm', name: '坤 FM', sign: 2, win: 6, cols: 2, h: 0.82, lines: ['阿坤在天台打碟，耳机挂在脖子上。', '今晚歌单第一首：《刮》。'] },
  { id: 'garage', name: '老周修车', sign: 3, win: 3, cols: 3, h: 0.42, lines: ['老周在修一辆没电的电动车，嘴里叼着手电。', '门口排了一溜等着充电的电动车。'] },
  { id: 'noodle', name: '奶奶面馆', sign: 4, win: 4, cols: 2, h: 0.62, lines: ['锅里煮着面，奶奶在跟鸽子说话。', '墙上贴着：本店支持刮刮卡付款。'] },
  { id: 'live', name: '保险丝 LIVE', sign: 5, win: 4, cols: 2, h: 0.5, lines: ['地下室传来鼓声，贝斯手在调音。', '门票是一张刮过的卡，门口收了一大摞。'] },
  { id: 'grid', name: '变电站', sign: 6, win: 3, cols: 3, h: 0.72, onlyWon: true, lines: ['变电站的灯全亮了。阿蔓在门口朝你挥手。'], dark: '远处的变电站黑着，阿蔓在里面。' },
];
export const streetDark = '这家还黑着。';
// 通关以前，灰盒电力的车时不时从街上开过去；点它，轮着说这几句
export const vanLines = ['灰盒电力的车。车窗摇得严严实实。', '车上的喇叭在念：「灰盒尊享套餐，月费 999。」', '它在刮卡铺门口放慢了，又开走了。'];

// 走字屏「霓虹街快讯」：条件满足的轮着放。{cards} {best} {lit} {all} {binned} {zaps} 换成实时的数。
export const news = [
  { text: '停电第七天，便利店改卖蜡烛', when: sv => sv.top === 0 },
  { text: '灰盒电力：霓虹街「收益不足」，恢复供电无限期推迟', when: sv => !sv.won },
  { text: '刮卡铺今晚已刮 {cards} 张', when: sv => sv.cards > 0 },
  { text: '今晚最大一笔：{best} 电', when: sv => sv.best > 0 },
  { text: '霓虹街已亮 {lit}/{all} 盏灯', when: () => true },
  { text: '回炉口今晚吞了 {binned} 张卡', when: sv => sv.binned > 0 },
  { text: '线圈今晚劈了 {zaps} 道闪电，无人受伤', when: sv => sv.zaps > 0 },
  { text: '胖叔便利恢复营业，雪糕一根没化', when: sv => sv.top >= 1 },
  { text: '302 的台灯亮了，小雨的作业有救了', when: sv => sv.totalPower >= 150 },
  { text: '坤 FM 复播，第一首点给刮卡铺', when: sv => sv.top >= 2 },
  { text: '老周修车铺通电，电动车排起长队', when: sv => sv.top >= 3 },
  { text: '奶奶面馆重新开火，鸽子飞回楼顶', when: sv => sv.top >= 4 },
  { text: '地下乐队「保险丝」今晚演出，门票是一张刮过的卡', when: sv => sv.top >= 5 },
  { text: '据传变电站总闸被锁，开锁要五百万电', when: sv => sv.un.goal === 1 && !sv.won },
  { text: '灰盒电力推出「尊享套餐」，月费 999，霓虹街无人订阅', when: sv => sv.totalPower >= 20000 && !sv.won },
  { text: '刚才全街的灯闪了一下，原因：刮卡铺过载', when: sv => sv.flags.over === 1 },
  { text: '气象台：今晚有雨，霓虹会更好看', when: () => true },
  { text: '便利店新品：冰镇电池，限时供应', when: sv => sv.top >= 1 },
  { text: '霓虹街全线通电！灰盒电力拒绝置评', when: sv => sv.won },
  { text: '今晚霓虹街没人睡觉', when: sv => sv.won },
  { text: '灰盒电力的车今晚没再来过', when: sv => sv.won },
];
