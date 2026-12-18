/* 界面截图：用于人工核对配色与排版。用法：node _shot.js */
const { spawn } = require('child_process');
const fs = require('fs');

const BASE = 'http://127.0.0.1:8787';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 9352;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function waitJson(url, tries = 40) {
  for (let i = 0; i < tries; i++) {
    try { const r = await fetch(url); if (r.ok) return await r.json(); } catch (e) {}
    await sleep(250);
  }
  throw new Error('devtools 未就绪');
}

(async () => {
  const userDir = 'C:/tmp/chrome-shot-' + Date.now();
  const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
    '--remote-debugging-port=' + PORT, '--user-data-dir=' + userDir,
    '--window-size=1440,1200', 'about:blank'], { stdio: 'ignore' });

  const list = await waitJson('http://127.0.0.1:' + PORT + '/json/list');
  const page = list.find(t => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r));

  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  });
  const send = (method, params) => new Promise(res => {
    const i = ++id;
    pending.set(i, res);
    ws.send(JSON.stringify({ id: i, method, params: params || {} }));
  });

  await send('Page.enable');
  await send('Runtime.enable');

  async function view(w, h) {
    await send('Emulation.setDeviceMetricsOverride', {
      width: w || 1440, height: h || 1100, deviceScaleFactor: 1, mobile: !!(w && w < 600)
    });
  }
  async function go(url, wait) {
    await send('Page.navigate', { url });
    await sleep(wait || 2400);
  }
  async function shot(file) {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(file, Buffer.from(r.result.data, 'base64'));
    console.log('已截图 ' + file);
  }
  const click = sel => send('Runtime.evaluate', {
    expression: 'document.querySelector(' + JSON.stringify(sel) + ').click()'
  });

  await view();
  await go(BASE + '/');
  await shot('_s_report.png');
  await click('[data-act="pick-identity"][data-identity="teacher"]');
  await sleep(1200);
  await shot('_s_landing.png');

  await go(BASE + '/?view=feed');
  await shot('_s_feed.png');

  await go(BASE + '/?view=login');
  await shot('_s_login.png');

  /* 一键演示进后勤，看管理端几个页面 */
  await click('[data-act="demo"][data-role="admin"]');
  await sleep(2600);
  await shot('_s_review.png');
  await go(BASE + '/?view=dashboard');
  await shot('_s_dash.png');
  await go(BASE + '/?view=dept');
  await shot('_s_dept.png');

  /* 手机端 */
  await view(390, 844);
  await go(BASE + '/?view=report', 2600);
  await shot('_s_mobile.png');

  ws.close();
  chrome.kill();
  console.log('完成');
})().catch(e => { console.error(e); process.exit(1); });
