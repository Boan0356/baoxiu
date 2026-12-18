/* 手机端检查：390x844（常见手机视口）下逐页截图 + 横向溢出 / 关键按钮可见性检查
   用法：先 node server.js，再另开终端 node _mobile_check.js */
const { spawn } = require('child_process');
const fs = require('fs');

const BASE = 'http://127.0.0.1:8787';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9355;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function waitJson(url, tries = 40) {
  for (let i = 0; i < tries; i++) {
    try { const r = await fetch(url); if (r.ok) return await r.json(); } catch (e) {}
    await sleep(250);
  }
  throw new Error('devtools 未就绪');
}

(async () => {
  const userDir = 'C:/tmp/chrome-mob-' + Date.now();
  const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
    '--remote-debugging-port=' + PORT, '--user-data-dir=' + userDir,
    '--window-size=390,844', 'about:blank'], { stdio: 'ignore' });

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

    let id = 0; const waiting = new Map(); const errs = [];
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
    await send('Emulation.setDeviceMetricsOverride', {
      width: 390, height: 844, deviceScaleFactor: 2, mobile: true
    });
    await send('Emulation.setTouchEmulationEnabled', { enabled: true });

    const shot = async (file) => {
      const r = await send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(file, Buffer.from(r.result.data, 'base64'));
      console.log('已截图 ' + file);
    };
    const go = async (url, wait) => { await send('Page.navigate', { url }); await sleep(wait || 2200); };
    const click = sel => ev(`(function(){var e=document.querySelector(${JSON.stringify(sel)});if(!e)return 0;e.click();return 1})()`);

    /* 通用检查：横向不溢出、关键元素是否在首屏 */
    const noOverflow = () => ev('document.documentElement.scrollWidth <= window.innerWidth + 1');
    const inView = (sel) => ev(`(function(){var e=document.querySelector(${JSON.stringify(sel)});if(!e)return false;
      var r=e.getBoundingClientRect();return r.width>0&&r.height>0&&r.top>=0&&r.bottom<=window.innerHeight})()`);
    const rect = (sel) => ev(`(function(){var e=document.querySelector(${JSON.stringify(sel)});if(!e)return null;
      var r=e.getBoundingClientRect();return {t:Math.round(r.top),b:Math.round(r.bottom),h:Math.round(r.height),w:Math.round(r.width)}})()`);

    /* ---------- 1. 身份确认页 ---------- */
    console.log('--- 1. 身份确认页 ---');
    await go(BASE + '/', 2400);
    check('身份页无横向溢出', await noOverflow());
    check('两张身份卡都在首屏内', await inView('.gate-card:last-child'));
    const r1 = await rect('.gate-card');
    check('身份卡高度足够点按（>=56px）', r1 && r1.h >= 56, JSON.stringify(r1));
    await shot('_m_gate.png');

    /* ---------- 2. 教师：四类问题 ---------- */
    console.log('--- 2. 教师 · 四类问题 ---');
    await click('[data-act="pick-identity"][data-identity="teacher"]');
    await sleep(700);
    check('类型页无横向溢出', await noOverflow());
    check('四张类型卡齐全', await ev("document.querySelectorAll('.type-card').length") === 4);
    const r2 = await rect('.type-card:nth-child(4)');
    check('四张卡全部在首屏内', await inView('.type-card:nth-child(4)'), JSON.stringify(r2));
    await shot('_m_types.png');

    /* ---------- 3. 报修表单 ---------- */
    console.log('--- 3. 报修表单 ---');
    await click('[data-act="pick-type"][data-type="repair"]');
    await sleep(700);
    check('表单页无横向溢出', await noOverflow());
    check('照片区可见', await inView('.drop'));
    check('情况说明输入框可用', await ev("!!document.querySelector('[data-model=\"rep.desc\"]')"));
    check('识别按钮存在且够大', (await rect('[data-act="recognize"]') || {}).h >= 40,
      JSON.stringify(await rect('[data-act="recognize"]')));
    await shot('_m_form.png');

    /* ---------- 4. 公开墙 ---------- */
    console.log('--- 4. 公开墙 ---');
    await go(BASE + '/?view=feed', 2600);
    check('公开墙无横向溢出', await noOverflow());
    check('公开墙有内容', await ev("document.querySelectorAll('.feed-item').length") > 0);
    check('附议按钮在首屏可见', await inView('[data-act="support"]'));
    await shot('_m_feed.png');

    /* ---------- 5. 登录页 ---------- */
    console.log('--- 5. 登录页 ---');
    await go(BASE + '/?view=login', 2200);
    check('登录页无横向溢出', await noOverflow());
    check('登录页有校徽', await ev("!!document.querySelector('.login-emblem')"));
    await shot('_m_login.png');

    /* ---------- 6. 工作人员 · 反馈目录 ---------- */
    console.log('--- 6. 工作人员 · 反馈目录 ---');
    await click('[data-act="demo"][data-role="admin"]');
    await sleep(2800);
    check('反馈目录无横向溢出', await noOverflow());
    check('左侧目录有标题条目', await ev("document.querySelectorAll('.dir-item').length") > 0);
    check('右侧详情已展开', await ev("!!document.querySelector('.desk-main .desk-card')"));
    await shot('_m_desk.png');

    check('无脚本异常', errs.length === 0, errs.join(' | '));

    console.log('\n通过 ' + ok + ' 项，失败 ' + bad.length + ' 项');
    if (bad.length) console.log('失败：', bad);

    ws.close(); chrome.kill();
    process.exit(bad.length ? 1 : 0);
  } catch (e) {
    console.error('检查中断：' + (e && e.stack || e));
    chrome.kill();
    process.exit(1);
  }
})();
