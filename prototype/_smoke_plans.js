/* 前端渲染冒烟测试：在 Node 里喂一个最小 DOM，跑真实的 index.html 脚本 */
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const m = html.match(/<script>([\s\S]*?)<\/script>/);
if (!m) { console.error('没找到 script'); process.exit(1); }
let src = m[1];

/* 只在测试副本里把 IIFE 内部函数暴露出来，源文件不动 */
const tail = '})();';
const idx = src.lastIndexOf(tail);
if (idx < 0) { console.error('没找到 IIFE 结尾'); process.exit(1); }
src = src.slice(0, idx) +
  'globalThis.__T = { S: S, viewPlans: viewPlans, noticeBell: noticeBell, planModal: planModal, navItems: navItems, planStTag: planStTag, dueText: dueText, renderView: renderView, paint: paint, shell: shell };\n' +
  src.slice(idx);

/* ---------- 最小 DOM ---------- */
function makeEl(tag) {
  return {
    tagName: tag, innerHTML: '', className: '', style: {}, children: [],
    appendChild(c) { this.children.push(c); return c; },
    querySelector() { return null; },
    setAttribute() {}, getAttribute() { return null; },
    addEventListener() {}, remove() {}, classList: { contains() { return false; }, add() {}, remove() {} },
    parentNode: null, firstChild: null
  };
}
const app = makeEl('div');
const toastEl = makeEl('div');
const body = makeEl('body');
const handlers = {};
const document = {
  querySelector(sel) {
    if (sel === '#app') return app;
    if (sel === '#toast') return toastEl;
    return null;
  },
  querySelectorAll() { return []; },
  createElement: makeEl,
  getElementById() { return null; },
  addEventListener(ev, fn) { handlers[ev] = fn; },
  body: body
};
const store = {};
const sandbox = {
  console,
  document,
  window: { scrollTo() {}, addEventListener() {} },
  location: { protocol: 'http:', host: '127.0.0.1:8788', search: '' },
  localStorage: { getItem(k) { return store[k] || null; }, setItem(k, v) { store[k] = v; }, removeItem(k) { delete store[k]; } },
  setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {},
  AbortController: global.AbortController,
  fetch: () => Promise.reject(new Error('test-no-net')),
  URLSearchParams: global.URLSearchParams,
  Date, Math, JSON, Object, Array, String, Number, Boolean, Error, RegExp, Promise, encodeURIComponent, decodeURIComponent, parseInt, parseFloat, isNaN
};
sandbox.globalThis = sandbox;
sandbox.self = sandbox;

/* ---------- 跑 ---------- */
const results = [];
function check(name, cond, extra) {
  results.push({ name, ok: !!cond });
  console.log((cond ? '  OK   ' : '  FAIL  ') + name + (extra ? '  ' + extra : ''));
}

try {
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: 'index.html<script>' });
} catch (e) {
  console.log('脚本执行异常: ' + e.message);
  process.exitCode = 1;
}

const T = sandbox.__T;
if (!T) { console.log('暴露内部对象失败'); process.exit(1); }

/* 造一份和真实接口同构的数据 */
T.S.user = { role: 'admin', id: 'ADM', name: '孙淑华' };
T.S.cats = {
  water: { name: '水电', trade: '水工' }, furniture: { name: '家具', trade: '木工' },
  media: { name: '多媒体', trade: '电教' }, door: { name: '门窗五金', trade: '五金工' },
  network: { name: '网络通信', trade: '网络工' }, env: { name: '环境设施', trade: '保洁/杂工' },
  hardware: { name: '通用硬件', trade: '维修工' }, other: { name: '待归类', trade: '待定' }
};
T.S.staff = [
  { id: 'S01', name: '李建国', trade: '水工' }, { id: 'S02', name: '王德明', trade: '木工' },
  { id: 'S03', name: '陈志远', trade: '电教' }, { id: 'S04', name: '刘涛', trade: '网络工' },
  { id: 'S05', name: '张文武', trade: '五金工' }, { id: 'S06', name: '赵桂芳', trade: '保洁/杂工' },
  { id: 'S07', name: '周正', trade: '维修工' }, { id: 'ADM', name: '孙淑华', trade: '后勤审核', admin: true }
];
T.S.plans = [
  { id: 'P1002', title: '多媒体教室设备月检', cat: 'media', trade: '电教', workerId: 'S03', workerName: '陈志远',
    catName: '多媒体', loc: '教学南楼 3 层', cycleDays: 30, nextDueAt: Date.now() - 2 * 86400000,
    status: 'overdue', daysLeft: -2, enabled: true, trace: [], log: [] },
  { id: 'P1001', title: '卫生间给排水管道巡检', cat: 'water', trade: '水工', workerId: 'S01', workerName: '李建国',
    catName: '水电', loc: '3 号楼 2 层', cycleDays: 30, nextDueAt: Date.now() + 3 * 86400000,
    status: 'soon', daysLeft: 3, enabled: true, trace: [], log: [] },
  { id: 'P1004', title: '校园网络机柜巡检', cat: 'network', trade: '网络工', workerId: 'S04', workerName: '刘涛',
    catName: '网络通信', loc: '弱电间', cycleDays: 60, nextDueAt: Date.now() + 25 * 86400000,
    status: 'ok', daysLeft: 25, enabled: true, trace: [], log: [] }
];
T.S.notices = [
  { id: 'N12', to: 'ADM', type: 'inspect', title: '有新的定期巡检任务', body: '#20261007 多媒体教室设备月检 · 教学南楼 3 层',
    ticketId: '20261007', planId: 'P1002', created: Date.now() - 120000, read: false },
  { id: 'N11', to: 'ADM', type: 'assigned', title: '有新工单派给你', body: '#20261004 门锁坏了',
    ticketId: '20261004', planId: null, created: Date.now() - 3600000, read: true }
];
T.S.unread = 1;

/* ---- 1. 后端管理端：维保计划页 ---- */
const adminHtml = T.viewPlans();
check('维保计划页能生成', adminHtml.length > 800, adminHtml.length + ' 字符');
check('含标题「维保计划」', adminHtml.indexOf('维保计划') >= 0);
check('含四条指标', adminHtml.indexOf('已逾期') >= 0 && adminHtml.indexOf('3 天内到期') >= 0 && adminHtml.indexOf('已停用') >= 0);
check('含计划名称', adminHtml.indexOf('多媒体教室设备月检') >= 0);
check('含负责人姓名', adminHtml.indexOf('陈志远') >= 0);
check('逾期文案正确', adminHtml.indexOf('逾期 2 天') >= 0);
check('即将到期文案正确', adminHtml.indexOf('3 天后到期') >= 0);
check('有新建计划按钮', adminHtml.indexOf('data-act="plan-new"') >= 0);
check('有完成本次按钮', adminHtml.indexOf('data-act="plan-done"') >= 0);
check('有编辑与停用按钮', adminHtml.indexOf('data-act="plan-edit"') >= 0 && adminHtml.indexOf('data-act="plan-toggle"') >= 0);
check('桌面表格 + 手机卡片都在', adminHtml.indexOf('class="tbl"') >= 0 && adminHtml.indexOf('only-mob') >= 0);
check('无 undefined/NaN 漏出', adminHtml.indexOf('undefined') < 0 && adminHtml.indexOf('NaN') < 0);

/* ---- 2. 校工端：只看到自己的 ---- */
T.S.user = { role: 'staff', id: 'S01', name: '李建国', trade: '水工' };
const staffHtml = T.viewPlans();
check('校工端标题是「维保任务」', staffHtml.indexOf('维保任务') >= 0);
check('校工只看自己的计划', staffHtml.indexOf('卫生间给排水管道巡检') >= 0 && staffHtml.indexOf('校园网络机柜巡检') < 0);
check('校工看不到新建按钮', staffHtml.indexOf('data-act="plan-new"') < 0);

/* ---- 3. 通知铃铛 ---- */
T.S.user = { role: 'admin', id: 'ADM', name: '孙淑华' };
const bellClosed = T.noticeBell();
check('铃铛能渲染', bellClosed.indexOf('class="bell"') >= 0);
check('未读数显示 1', bellClosed.indexOf('>1</span>') >= 0);
check('未展开时没有面板', bellClosed.indexOf('notice-pop') < 0);

T.S.noticeOpen = true;
const bellOpen = T.noticeBell();
check('展开后有面板', bellOpen.indexOf('notice-pop') >= 0);
check('通知标题正确', bellOpen.indexOf('有新的定期巡检任务') >= 0);
check('通知正文正确', bellOpen.indexOf('多媒体教室设备月检') >= 0);
check('有全部已读按钮', bellOpen.indexOf('data-act="notice-read-all"') >= 0);
check('未读项带 un 类', bellOpen.indexOf('nt un') >= 0);
T.S.noticeOpen = false;

/* ---- 4. 导航与弹窗 ---- */
const nav = T.navItems().map(x => x.label);
check('后勤导航含维保计划', nav.indexOf('维保计划') >= 0, nav.join(' / '));
const planBadgeNav = T.navItems().filter(x => x.k === 'plans')[0];
check('维保导航带逾期红点', planBadgeNav && planBadgeNav.badge === 1, 'badge=' + (planBadgeNav && planBadgeNav.badge));

T.S.user = { role: 'staff', id: 'S03', name: '陈志远', trade: '电教' };
const staffNav = T.navItems().map(x => x.label);
check('校工导航含维保任务', staffNav.indexOf('维保任务') >= 0, staffNav.join(' / '));

T.S.user = { role: 'admin', id: 'ADM', name: '孙淑华' };
const modal = T.planModal({ type: 'plan', mode: 'new', title: '', loc: '', cat: 'media', cycleDays: 30, workerId: 'S03' });
check('新建计划弹窗', modal.indexOf('新建维保计划') >= 0 && modal.indexOf('plan-save') >= 0);
check('弹窗含类别与负责人下拉', modal.indexOf('plan.cat') >= 0 && modal.indexOf('plan.workerId') >= 0);
check('弹窗默认选中类别', modal.indexOf('value="media" selected') >= 0);

const modalEdit = T.planModal({ type: 'plan', mode: 'edit', id: 'P1002', title: '多媒体教室设备月检', loc: '教学南楼', cat: 'media', cycleDays: 30, workerId: 'S03' });
check('编辑弹窗回填数据', modalEdit.indexOf('编辑维保计划') >= 0 && modalEdit.indexOf('多媒体教室设备月检') >= 0);

/* ---- 5. renderView 路由 ---- */
T.S.view = 'plans';
T.S.loading = false;
const rv = T.renderView();
check('renderView 能路由到维保页', rv.indexOf('维保计划') >= 0);

/* ---- 6. 整页 shell ---- */
T.S.health = { mode: 'live', model: 'deepseek-flash', provider: 'DeepSeek' };
const shell = T.shell(rv);
check('整页含铃铛', shell.indexOf('bell-wrap') >= 0);
check('整页显示后端连接状态', shell.indexOf('在线') >= 0 || shell.indexOf('连接中') >= 0);
check('整页导航含维保入口', shell.indexOf('维保计划') >= 0);

const pass = results.filter(r => r.ok).length;
const fail = results.length - pass;
console.log('');
console.log('通过 ' + pass + ' 项，失败 ' + fail + ' 项');
if (fail) {
  console.log('失败项：' + results.filter(r => !r.ok).map(r => r.name).join(' / '));
  process.exitCode = 1;
}
