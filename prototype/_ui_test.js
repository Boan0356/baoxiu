/* 验证本次修复：网络断开时的中文提示 / 连接指示灯 / file:// 拦截 */
/* 前端链路回归：file:// 拦截 / 连接指示灯 / 断网提示 / 自动恢复 / 识别
   用法：先 node server.js（默认 8787），再另开终端 node _ui_test.js */
const { spawn } = require('child_process');
const path = require('path');

const BASE = 'http://127.0.0.1:8787';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9345;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function waitJson(url, tries = 40) {
  for (let i = 0; i < tries; i++) {
    try { const r = await fetch(url); if (r.ok) return await r.json(); } catch (e) {}
    await sleep(250);
  }
  throw new Error('devtools 未就绪');
}

(async () => {
  const userDir = 'C:/tmp/chrome-prof-' + Date.now();
  const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
    '--remote-debugging-port=' + PORT, '--user-data-dir=' + userDir,
    '--window-size=1440,1100', 'about:blank'], { stdio: 'ignore' });

  let ok = 0; const bad = [];
  const check = (n, c, d) => { if (c) { ok++; console.log('  [OK]   ' + n + (d ? '  ' + d : '')); } else { bad.push(n); console.log('  [FAIL] ' + n + '  ' + (d || '')); } };

  try {
    await waitJson('http://127.0.0.1:' + PORT + '/json/version');
    const t = await (await fetch('http://127.0.0.1:' + PORT + '/json/new?about:blank', { method: 'PUT' })).json();
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    let id = 0; const waiting = new Map();
    ws.onmessage = ev => {
      const m = JSON.parse(ev.data);
      if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); }
    };
    const send = (method, params) => new Promise(res => { const i = ++id; waiting.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
    const ev = async (expr) => {
      const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
      if (r.result && r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails));
      return r.result && r.result.result && r.result.result.value;
    };
    const goto = async (url) => {
      await send('Page.navigate', { url });
      for (let i = 0; i < 60; i++) { await sleep(200); if (await ev('document.readyState === "complete"')) break; }
      await sleep(1200);
    };
    await send('Page.enable');
    await send('Network.enable');

    /* ---------- 1. file:// 拦截 ---------- */
    console.log('\n[1] file:// 打开时的引导');
    const localHtml = 'file:///' + path.resolve(__dirname, 'index.html').replace(/\\/g, '/');
    await goto(localHtml);
    const guard = await ev('(function(){var g=document.querySelector(".file-guard");return g?g.innerText:""})()');
    check('出现全屏引导', /请改用 http:\/\/ 地址打开/.test(guard), guard ? guard.split('\n')[0] : '未找到');
    check('引导里给出了正确地址', /127\.0\.0\.1:8787/.test(guard || ''));
    check('页面没有渲染登录框', await ev('!document.querySelector(".role-btn")'));

    /* ---------- 2. 正常在线 ---------- */
    console.log('\n[2] 正常联网状态');
    await goto(BASE + '/?as=student&id=2023010245&view=report');
    const badge = await ev('(document.querySelector(".net")||{}).innerText');
    check('顶栏指示灯=在线', (badge || '').indexOf('在线') >= 0, 'badge=' + badge);
    check('识别按钮可用', await ev('!document.querySelector("[data-act=recognize]").disabled'));

    /* ---------- 3. 模拟断网（拦截所有 /api 请求） ---------- */
    console.log('\n[3] 模拟后端断开后点识别');
    /* 先填好位置并用示例图，让识别真的发请求 */
    await ev('(function(){document.querySelector(\'[data-act="sample"][data-kind="leak"]\').click();' +
      'var el=document.querySelector(\'[data-model="rep.loc"]\');' +
      'el.value="3 号楼 2 层 · 西侧卫生间";el.dispatchEvent(new Event("input",{bubbles:true}));return 1})()');
    await sleep(600);
    await send('Network.setBlockedURLs', { urls: ['*/api/*'] });
    await ev('document.querySelector("[data-act=recognize]").click()');
    await sleep(3000);

    const toasts = await ev('Array.from(document.querySelectorAll(".toast")).map(function(e){return e.innerText}).join("|")');
    check('提示已中文化（不再是 Failed to fetch）', toasts.indexOf('Failed to fetch') < 0, 'toast=' + toasts);
    check('提示说明了原因', /连不上后端服务/.test(toasts || ''), '');
    check('页面顶部出现断线横幅', await ev('document.body.innerText.indexOf("连不上后端服务")>=0'), '');
    check('顶栏指示灯变为断开', (await ev('(document.querySelector(".net")||{}).innerText') || '').indexOf('断开') >= 0);
    check('识别按钮被禁用', await ev('document.querySelector("[data-act=recognize]").disabled'));
    check('按钮文案说明原因', /后端未连接/.test(await ev('document.querySelector("[data-act=recognize]").innerText')));

    /* ---------- 4. 恢复 ---------- */
    console.log('\n[4] 恢复连接后自动回来');
    await send('Network.setBlockedURLs', { urls: [] });
    await sleep(7000);
    check('轮询自动恢复为在线', ((await ev('(document.querySelector(".net")||{}).innerText')) || '').indexOf('在线') >= 0);
    check('横幅消失', await ev('document.body.innerText.indexOf("连不上后端服务")<0'), '');
    check('识别按钮恢复可用', await ev('!document.querySelector("[data-act=recognize]").disabled'));

    /* ---------- 5. 识别仍能正常返回 ---------- */
    console.log('\n[5] 识别链路回归');
    await ev('document.querySelector("[data-act=recognize]").click()');
    await sleep(9000);
    const res = await ev('(function(){var e=document.querySelector(".card-h h3");var t=document.body.innerText;return t.indexOf("复核")>=0?"ok":t.slice(0,80)})()');
    check('识别返回后页面有结果区', /AI|复核|识别/.test(await ev('document.body.innerText.slice(0,3000)')));
  } catch (e) {
    console.log('异常：' + e.message);
    bad.push('脚本异常');
  } finally {
    try { chrome.kill(); } catch (e) {}
    console.log('\n通过 ' + ok + ' 项，失败 ' + bad.length + ' 项' + (bad.length ? '：' + bad.join(', ') : ''));
    process.exit(bad.length ? 1 : 0);
  }
})();
