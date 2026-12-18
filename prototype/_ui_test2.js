/* 前端链路回归：登录鉴权 / 类型选择 / 公开墙 / 部门答复台
   用法：先 node server.js，再另开终端 node _ui_test2.js */
const { spawn } = require('child_process');

const BASE = 'http://127.0.0.1:8787';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9346;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function waitJson(url, tries = 40) {
  for (let i = 0; i < tries; i++) {
    try { const r = await fetch(url); if (r.ok) return await r.json(); } catch (e) {}
    await sleep(250);
  }
  throw new Error('devtools 未就绪');
}

(async () => {
  const userDir = 'C:/tmp/chrome-prof2-' + Date.now();
  const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
    '--remote-debugging-port=' + PORT, '--user-data-dir=' + userDir,
    '--window-size=1440,1100', 'about:blank'], { stdio: 'ignore' });

  let ok = 0; const bad = [];
  const check = (n, c, d) => {
    if (c) { ok++; console.log('  [OK]   ' + n + (d ? '  ' + d : '')); }
    else { bad.push(n); console.log('  [FAIL] ' + n + '  ' + (d || '')); }
  };

  try {
    await waitJson('http://127.0.0.1:' + PORT + '/json/version');
    const t = await (await fetch('http://127.0.0.1:' + PORT + '/json/new?about:blank', { method: 'PUT' })).json();
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

    let id = 0; const waiting = new Map();
    const errs = [];
    ws.onmessage = ev => {
      const m = JSON.parse(ev.data);
      if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); }
      if (m.method === 'Runtime.exceptionThrown') {
        errs.push((m.params.exceptionDetails.exception || {}).description || m.params.exceptionDetails.text);
      }
    };
    const send = (method, params) => new Promise(res => {
      const i = ++id; waiting.set(i, res); ws.send(JSON.stringify({ id: i, method, params }));
    });
    const ev = async (expr) => {
      const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.result && r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails));
      return r.result && r.result.result ? r.result.result.value : undefined;
    };
    await send('Runtime.enable');
    await send('Page.enable');

    await send('Page.navigate', { url: BASE });
    await sleep(2400);

    console.log('--- 0. 访客直接可用 ---');
    check('打开就是身份确认页', await ev("!!document.querySelector('.gate-card')"));
    check('访客能看到导航', await ev("!!document.querySelector('.topbar .nav')"));
    check('访客有公开墙入口', await ev("Array.from(document.querySelectorAll('.nav button')).some(b=>b.textContent.indexOf('公开墙')>=0)"));
    check('访客没有校方菜单', await ev("!Array.from(document.querySelectorAll('.nav button')).some(b=>b.textContent.indexOf('审核派单')>=0)"));
    check('顶栏有校徽', await ev("!!document.querySelector('.brand img.logo')"));

    console.log('--- 1. 登录页 ---');
    await send('Page.navigate', { url: BASE + '/?view=login' });
    await sleep(2200);
    check('渲染出登录卡片', await ev("!!document.querySelector('.login-card')"));
    check('有密码输入框', await ev("!!document.querySelector('#loginPass')"));
    check('身份含部门处理人', await ev("!!document.querySelector('[data-role=\"dept\"]')"));
    check('登录页有校徽', await ev("!!document.querySelector('.login-emblem')"));
    check('有访客直接入口', await ev("!!document.querySelector('[data-act=\"go\"][data-view=\"report\"]')"));

    const fill = async (sel, val) => {
      await ev(`(function(){var e=document.querySelector('${sel}');e.value=${JSON.stringify(val)};` +
        `e.dispatchEvent(new Event('input',{bubbles:true}));return 1})()`);
    };
    const click = async (sel) => ev(`(function(){var e=document.querySelector('${sel}');if(!e)return 0;e.click();return 1})()`);

    console.log('--- 0b. 身份闸门 ---');
    await send('Page.navigate', { url: BASE + '/' });
    await sleep(1800);
    check('先选身份（教师/学生）', await ev("document.querySelectorAll('[data-act=\"pick-identity\"]').length") === 2);
    await click('[data-act="pick-identity"][data-identity="student"]');
    await sleep(500);
    check('学生看到只能看的提示', /只面向教师开放提交/.test(await ev("document.body.textContent")));
    await click('[data-act="pick-identity"][data-identity="teacher"]');
    await sleep(500);
    check('教师身份看到四类问题', await ev("document.querySelectorAll('.type-card').length") === 4);
    await send('Page.navigate', { url: BASE + '/?view=login' });
    await sleep(1600);

    console.log('--- 2. 教师登录 ---');
    await click('[data-role="teacher"]');
    await fill('#loginId', '20249001');
    await fill('#loginPass', 'abc123');
    await click('[data-act="login"]');
    await sleep(2500);
    check('登录成功进入主界面', await ev("!!document.querySelector('.topbar')"));
    check('导航含公开墙', await ev("Array.from(document.querySelectorAll('.nav button')).some(b=>b.textContent.indexOf('公开墙')>=0)"));
    check('本地存了令牌', await ev("!!(JSON.parse(localStorage.getItem('campusrepair.session')||'{}').token)"));

    console.log('--- 3. 反馈类型选择 ---');
    await click('[data-act="go"][data-view="report"]');
    await sleep(600);
    check('四张类型卡', await ev("document.querySelectorAll('.type-card').length") === 4,
      await ev("document.querySelectorAll('.type-card').length"));
    await click('[data-act="pick-type"][data-type="canteen"]');
    await sleep(500);
    const canteenTxt = await ev("document.querySelector('.report-grid')?document.querySelector('.report-grid').textContent:''");
    check('食堂表单有情况说明', /情况说明/.test(canteenTxt || ''));
    check('食堂表单无故障位置必填', !/故障位置/.test(canteenTxt || ''));
    check('食堂表单有隐私设置', /隐私设置/.test(canteenTxt || ''));
    await click('[data-act="toggle-anon"]');
    await sleep(300);
    check('匿名开关可切换', /匿名提交/.test(await ev("document.body.textContent")));

    await click('[data-act="pick-type"][data-type="repair"]');
    await sleep(500);
    const repairTxt = await ev("document.querySelector('.report-grid').textContent");
    check('报修表单有故障位置', /故障位置/.test(repairTxt || ''));
    check('报修表单要照片', /现场照片/.test(repairTxt || ''));

    console.log('--- 4. 公开墙 ---');
    await click('[data-act="go"][data-view="feed"]');
    await sleep(1500);
    check('公开墙有内容', await ev("document.querySelectorAll('.feed-item').length") > 0,
      await ev("document.querySelectorAll('.feed-item').length"));
    check('有类型筛选', await ev("document.querySelectorAll('[data-act=\"feed-type\"]').length") >= 5);
    check('有附议按钮', await ev("document.querySelectorAll('[data-act=\"support\"]').length") > 0);

    console.log('--- 5. 越权前端不暴露 ---');
    check('教师导航无审核派单', !(await ev("document.querySelector('.nav').textContent")).includes('审核派单'));

    console.log('--- 6. 退出与部门登录 ---');
    await click('[data-act="logout"]');
    await sleep(1200);
    check('退出后回到访客反馈页', await ev("(!!document.querySelector('.type-card')||!!document.querySelector('.gate-card')) && !document.querySelector('.login-card')"));
    check('退出后清掉令牌', !(await ev("localStorage.getItem('campusrepair.session')")));

    await click('[data-act="go"][data-view="login"]');
    await sleep(700);
    await click('[data-role="dept"]');
    await fill('#loginId', 'C01');
    await fill('#loginPass', '123456');
    await click('[data-act="login"]');
    await sleep(2500);
    check('部门登录成功', await ev("!!document.querySelector('.topbar')"));
    check('默认进入反馈目录', /反馈目录/.test(await ev("document.body.textContent")));
    check('左侧是标题目录', await ev("document.querySelectorAll('.dir-item').length") > 0);
    check('右侧有详情与答复框', await ev("!!document.querySelector('.desk-main') && !!document.querySelector('[data-model=\"dept.text\"]')"));
    check('导航无审核派单', !(await ev("document.querySelector('.nav').textContent")).includes('审核派单'));

    console.log('--- 7. 后勤登录 ---');
    await click('[data-act="logout"]');
    await sleep(1200);
    await click('[data-act="go"][data-view="login"]');
    await sleep(700);
    await click('[data-role="admin"]');
    await fill('#loginId', 'ADM');
    await fill('#loginPass', 'admin123');
    await click('[data-act="login"]');
    await sleep(2500);
    const adminNav = await ev("document.querySelector('.nav').textContent");
    check('后勤有反馈目录', /反馈目录/.test(adminNav || ''));
    check('后勤有统计看板', /统计看板/.test(adminNav || ''));
    check('后勤默认进入反馈目录', await ev("document.querySelectorAll('.dir-item').length") > 0);
    check('后勤详情有转交部门', await ev("!!document.querySelector('[data-model=\"desk.dept\"]')"));

    console.log('--- 8. 无脚本异常 ---');
    check('没有未捕获异常', errs.length === 0, errs.slice(0, 3).join(' | '));

    console.log('');
    console.log('通过 ' + ok + ' 项，失败 ' + bad.length + ' 项');
    if (bad.length) console.log('失败：', bad);
    process.exitCode = bad.length ? 1 : 0;
  } catch (e) {
    console.error('测试中断：' + (e && e.stack || e));
    process.exitCode = 1;
  } finally {
    try { chrome.kill(); } catch (e) {}
  }
})();
