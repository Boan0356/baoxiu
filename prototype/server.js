#!/usr/bin/env node
/* ============================================================================
 *  校园报修 CampusRepair · 网站主服务
 *  ---------------------------------------------------------------------------
 *  纯网站：一套接口同时服务电脑浏览器和手机浏览器，无小程序、无 App。
 *
 *  零依赖：只用 Node 18+ 原生 http / fetch / fs，不需要 npm install。
 *
 *  启动（二选一）：
 *      node server.js                              # 不配 Key，走演示识别
 *      AI_API_KEY=你的密钥 node server.js           # 接真实视觉模型
 *
 *  默认厂商：DeepSeek —— deepseek-flash 同时支持文本与图片输入（视觉理解），
 *  base_url 为 https://api.deepseek.com，兼容 OpenAI 的 chat/completions 格式。
 *  文档：https://api-docs.deepseek.com/zh-cn ｜ 余额查询：/user/balance
 *  也兼容智谱 GLM、阿里云百炼等任意 OpenAI 兼容接口，改 AI_BASE_URL 即可。
 *
 *  数据持久化：所有工单写入 data/db.json，上传的图片写入 data/uploads/，
 *  重启服务后数据不丢。
 * ========================================================================== */

const http = require('http');
const fs   = require('fs');
const path = require('path');
const crypto = require('crypto');

/* ---------------------------- 配置 ---------------------------- */
/* 自动读取同目录下的 .env（零依赖，不覆盖已存在的环境变量）
   优先级：命令行环境变量 > .env 文件 > 代码默认值 */
(function loadEnvFile(){
  try {
    const f = path.join(__dirname, '.env');
    if (!fs.existsSync(f)) return;
    fs.readFileSync(f, 'utf8').split(/\r?\n/).forEach(function(line){
      line = line.trim();
      if (!line || line.charAt(0) === '#') return;
      const i = line.indexOf('=');
      if (i < 1) return;
      const k = line.slice(0, i).trim(), v = line.slice(i + 1).trim().replace(/^["']|["']$/g, '');
      if (k && process.env[k] === undefined) process.env[k] = v;
    });
  } catch (e) { /* 读不到就按环境变量走 */ }
})();

const PORT  = Number(process.env.PORT || 8787);
/* 默认监听所有网卡：本机用 localhost 打开，同一 Wi-Fi 的手机用 电脑局域网IP 打开 */
const HOST  = process.env.HOST || '0.0.0.0';

/* 默认：DeepSeek（deepseek-flash = 文本 + 图片输入，1M 上下文） */
const PROVIDER    = process.env.AI_PROVIDER || 'DeepSeek';
const BASE_URL    = (process.env.AI_BASE_URL || 'https://api.deepseek.com').replace(/\/$/, '');
const API_KEY     = process.env.AI_API_KEY || '';
const MODEL       = process.env.AI_MODEL || 'deepseek-flash';
const KEY_NAME    = process.env.AI_KEY_NAME || '';        // 密钥备注名，仅用于界面展示
const TRACKING_ID = process.env.AI_TRACKING_ID || '';     // 可选：随请求头透传的追踪 ID
const VISION      = (process.env.AI_VISION || '1') !== '0';      // 是否发送图片（文本模型设 0）
const JSON_MODE   = (process.env.AI_JSON_MODE || '1') !== '0';   // 是否用 response_format 强制 JSON
const FALLBACK    = (process.env.AI_FALLBACK || '1') !== '0';    // 模型失败时回退规则识别
const TIMEOUT     = Number(process.env.AI_TIMEOUT_MS || 60000);
const MAX_RETRY   = Number(process.env.AI_MAX_RETRY || 2);       // 限流/抖动重试次数
const CONF_NEED_HUMAN = 0.80;          // 低于此置信度必须人工复核
const MAX_BODY = 16 * 1024 * 1024;     // 单次请求上限

const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE  = path.join(DATA_DIR, 'db.json');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');

/* ---------------------------- 分类字典 ---------------------------- */
const CATS = {
  water:     { name:'水电',      trade:'水工',     desc:'漏水、跳闸、插座、灯具、下水堵' },
  furniture: { name:'家具',      trade:'木工',     desc:'课桌椅、柜子、床铺、讲台' },
  media:     { name:'多媒体',    trade:'电教',     desc:'电脑、投影、大屏、黑板、音响' },
  door:      { name:'门窗五金',  trade:'五金工',   desc:'门锁、合页、把手、玻璃、闭门器' },
  network:   { name:'网络通信',  trade:'网络工',   desc:'网络、电话、广播、监控、网口' },
  env:       { name:'环境设施',  trade:'保洁/杂工',desc:'厕所、洗手池、饮水机、空调、地面墙面' },
  hardware:  { name:'通用硬件',  trade:'维修工',   desc:'其他设备、仪器、器材' },
  other:     { name:'待归类',    trade:'待定',     desc:'描述不清、多问题混合' }
};
const PRI_SET = ['urgent', 'high', 'normal', 'tbd'];

/* -------------------------------------------------------------------------
 *  反馈类型字典 —— 决定一条反馈走哪条处理线
 *  dispatch 派工线：有人要上门动手（报修、安全隐患）
 *  reply    答复线：不需要维修动作，产出是官方答复（食堂、建议）
 * ---------------------------------------------------------------------- */
const TYPES = {
  repair:     { name:'设施报修', mode:'dispatch', dept:'后勤维修', color:'blue',
                desc:'漏水、桌椅、投影、门窗、网络', needPhoto:true },
  safety:     { name:'安全隐患', mode:'dispatch', dept:'保卫处',   color:'red',
                desc:'电线裸露、通道堵塞、护栏松动', needPhoto:true },
  canteen:    { name:'食堂餐饮', mode:'reply',    dept:'食堂管理', color:'amber',
                desc:'异物、价格、卫生、服务态度', needPhoto:false },
  suggestion: { name:'意见建议', mode:'reply',    dept:'校办',     color:'purple',
                desc:'设计不合理、制度建议、其他诉求', needPhoto:false }
};
const TYPE_SET = Object.keys(TYPES);
const TYPE_ALIAS = {
  repair:     ['报修','维修','设施','设备','坏','故障','损坏'],
  safety:     ['安全','隐患','危险','裸露','堵塞','松动','消防','护栏'],
  canteen:    ['食堂','餐饮','饭菜','菜里','打饭','异物','食品','卫生','就餐'],
  suggestion: ['建议','意见','不合理','设计','希望','能否','改进']
};

/* ---------------------------- 校工花名册（可直接改） ---------------------------- */
const STAFF = [
  { id:'S01', name:'李建国', trade:'水工',      zone:'1-3 号楼 / 宿舍区', onDuty:true  },
  { id:'S02', name:'王德明', trade:'木工',      zone:'全校',              onDuty:true  },
  { id:'S03', name:'陈志远', trade:'电教',      zone:'教学区',            onDuty:true  },
  { id:'S04', name:'刘涛',   trade:'网络工',    zone:'全校',              onDuty:true  },
  { id:'S05', name:'张文武', trade:'五金工',    zone:'全校',              onDuty:true  },
  { id:'S06', name:'赵桂芳', trade:'保洁/杂工', zone:'4-6 号楼',          onDuty:true  },
  { id:'S07', name:'周正',   trade:'维修工',    zone:'全校',              onDuty:true  },
  { id:'ADM', name:'孙淑华', trade:'后勤审核',  zone:'全校',              onDuty:true, admin:true }
];

/* ---------------------------- 答复线处理人（各部门，可直接改） ---------------------------- */
const DEPT_STAFF = [
  { id:'C01', name:'吴敏', dept:'食堂管理', title:'食堂管理员', onDuty:true },
  { id:'G01', name:'郑海', dept:'保卫处',   title:'保卫处干事', onDuty:true },
  { id:'O01', name:'何静', dept:'校办',     title:'校办秘书',   onDuty:true }
];
/* 统一查找：派工线找 STAFF，答复线找 DEPT_STAFF */
const ALL_HANDLERS = STAFF.concat(DEPT_STAFF.map(function (d) {
  return { id:d.id, name:d.name, trade:d.title, zone:'全校', onDuty:d.onDuty, dept:d.dept };
}));
function handlerOf(id) {
  return ALL_HANDLERS.find(function (x) { return x.id === id; }) || null;
}

/* -------------------------------------------------------------------------
 *  一·五、身份与鉴权
 *  ---------------------------------------------------------------------------
 *  为什么必须有这一层：工单里存着「谁报的」，如果接口不校验身份，
 *  任何人拿到 URL 就能把全部工单连同提交人一起拉走，匿名提交等于摆设。
 *
 *  设计（够用且不引入依赖）：
 *  - 账号存在 db.json 的 users 里，密码用 scrypt + 随机盐哈希，绝不存明文
 *  - 登录成功签发 HMAC 签名令牌（无状态，服务端不存 session），默认 12 小时有效
 *  - 每个请求的身份只认令牌，不认请求体/URL 里自称的 user 和 role
 *  - 角色：teacher 教师（唯一可提交身份）/ staff 校工 / dept 部门处理人 / admin 后勤审核
 * ---------------------------------------------------------------------- */
const AUTH_TTL = Number(process.env.AUTH_TTL_HOURS || 12) * 3600 * 1000;
const SECRET_FILE = path.join(DATA_DIR, '.secret');
let AUTH_SECRET = process.env.AUTH_SECRET || '';

function loadAuthSecret() {
  if (AUTH_SECRET) return;
  try {
    if (fs.existsSync(SECRET_FILE)) AUTH_SECRET = fs.readFileSync(SECRET_FILE, 'utf8').trim();
  } catch (e) { /* 读不到就重建 */ }
  if (!AUTH_SECRET) {
    AUTH_SECRET = crypto.randomBytes(32).toString('hex');
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(SECRET_FILE, AUTH_SECRET, 'utf8');
      console.log('[鉴权] 首次启动，已生成签名密钥 data/.secret（换掉它会让所有登录失效）');
    } catch (e) { console.error('[鉴权] 密钥写入失败，本次运行使用临时密钥：' + e.message); }
  }
}

/* scrypt 哈希：同样的密码每次盐不同，库里看不到明文 */
function hashPass(pass, salt) {
  return crypto.scryptSync(String(pass), String(salt), 32).toString('hex');
}
function makePass(pass) {
  const salt = crypto.randomBytes(16).toString('hex');
  return { salt: salt, hash: hashPass(pass, salt) };
}
function checkPass(user, pass) {
  if (!user || !user.salt || !user.hash) return false;
  const h = hashPass(pass, user.salt);
  const a = Buffer.from(h, 'hex'), b = Buffer.from(user.hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/* 令牌 = base64url(载荷).HMAC 签名，载荷里只有 id/role/过期时间 */
function signToken(user) {
  const payload = Buffer.from(JSON.stringify({
    id: user.id, role: user.role, exp: now() + AUTH_TTL
  })).toString('base64url');
  const sig = crypto.createHmac('sha256', AUTH_SECRET).update(payload).digest('base64url');
  return payload + '.' + sig;
}
function verifyToken(tok) {
  const parts = String(tok || '').split('.');
  if (parts.length !== 2) return null;
  const expect = crypto.createHmac('sha256', AUTH_SECRET).update(parts[0]).digest('base64url');
  const a = Buffer.from(expect), b = Buffer.from(parts[1]);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  let p;
  try { p = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')); } catch (e) { return null; }
  if (!p || !p.id || !p.exp || p.exp < now()) return null;
  return p;
}
function readToken(req) {
  const h = req.headers['authorization'] || req.headers['Authorization'] || '';
  const m = String(h).match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : '';
}

/* 游客标识：浏览器本地生成的一串随机码，代表「这台设备上的这个人」。
   成品站先不强制登录 —— 打开就能提交、附议、看自己的进度；
   校方职能（审核派单 / 答复 / 看板管理）仍然要登录，那是内部操作。
   将来接学校门户时，把这里换成统一身份认证即可，业务代码不用动。 */
function readGuestKey(req) {
  const h = req.headers['x-guest-key'] || req.headers['X-Guest-Key'] || '';
  const k = String(h).trim();
  return /^[A-Za-z0-9_-]{8,64}$/.test(k) ? k : '';
}

/* 账号对外视图：永远不带 salt / hash */
function userView(u) {
  if (!u) return null;
  return {
    id: u.id, name: u.name, role: u.role,
    dept: u.dept || null, trade: u.trade || null, title: u.title || null
  };
}

/* 首次启动建号：校工、后勤审核、各部门处理人用固定演示密码；
   学生/教师没有真实学号库，首次登录时用自己设的密码自动建号 */
function seedUsers() {
  const staffPass = process.env.DEMO_STAFF_PASSWORD || '123456';
  const adminPass = process.env.DEMO_ADMIN_PASSWORD || 'admin123';
  let added = 0;

  STAFF.forEach(function (w) {
    if (DB.users.some(u => u.id === w.id)) return;
    const p = makePass(w.admin ? adminPass : staffPass);
    DB.users.push({
      id: w.id, name: w.name,
      role: w.admin ? 'admin' : 'staff',
      trade: w.admin ? null : w.trade,
      salt: p.salt, hash: p.hash, created: now()
    });
    added++;
  });

  DEPT_STAFF.forEach(function (d) {
    if (DB.users.some(u => u.id === d.id)) return;
    const p = makePass(staffPass);
    DB.users.push({
      id: d.id, name: d.name, role: 'dept',
      dept: d.dept, title: d.title,
      salt: p.salt, hash: p.hash, created: now()
    });
    added++;
  });

  if (added) console.log('[鉴权] 已初始化 ' + added + ' 个内置账号（校工/部门处理人）');
}

/* 登录失败次数限制：同一 IP 10 分钟内最多错 10 次 */
const LOGIN_FAIL = new Map();
function loginBlocked(ip) {
  const r = LOGIN_FAIL.get(ip);
  if (!r) return false;
  if (now() - r.t > 10 * 60 * 1000) { LOGIN_FAIL.delete(ip); return false; }
  return r.n >= 10;
}
function loginFailed(ip) {
  const r = LOGIN_FAIL.get(ip) || { n: 0, t: now() };
  if (now() - r.t > 10 * 60 * 1000) { r.n = 0; r.t = now(); }
  r.n++;
  LOGIN_FAIL.set(ip, r);
}

/* 通用频次限制：同一个键在窗口期内超过上限就返回 true */
const RATE = new Map();
function tooMany(key, limit, windowMs) {
  const r = RATE.get(key);
  if (!r || now() - r.t > windowMs) {
    RATE.set(key, { n: 1, t: now() });
    if (RATE.size > 5000) RATE.clear();
    return false;
  }
  r.n++;
  return r.n > limit;
}

/* ---------------- 权限判定 ---------------- */
function isAdmin(me) { return !!me && me.role === 'admin'; }

/* 一条反馈谁能看：本人 / 被指派的校工 / 归属部门的处理人 / 后勤审核 */
function canSeeTicket(me, t) {
  if (!me) return false;
  if (me.role === 'admin') return true;
  if (t.reporter === me.id) return true;
  if (t.workerId && t.workerId === me.id) return true;
  /* 部门处理人也能看到全部反馈（反馈目录里浏览大家的问题）；答复仍只限本部门 */
  if (me.role === 'dept') return true;
  return false;
}
/* 能不能改状态：审核动作只给后勤，维修动作只给被派的人 */
function canOperate(me, t) {
  if (!me) return false;
  if (me.role === 'admin') return true;
  return !!t.workerId && t.workerId === me.id;
}
/* 能不能答复：只有这条反馈归属部门的处理人，或后勤审核 */
function canReply(me, t) {
  if (!me) return false;
  if (me.role === 'admin') return true;
  if (me.role === 'dept' && me.dept && t.dept === me.dept) return true;
  return t.handlerId === me.id;
}

/* -------------------------------------------------------------------------
 *  一、系统提示词 —— "内置 AI" 的核心资产
 *  类别字典 + 安全规则 + 输出格式，一次约束给模型
 * ---------------------------------------------------------------------- */
const SYS_PROMPT = `你是校园问题反馈平台的图像与文本理解引擎。你的唯一任务：把教师上传的照片和口语描述，翻译成一条结构化的反馈草稿。

【第一步：判断反馈类型 type】只能从以下 4 个值中选一个：
- repair      设施报修：东西坏了、需要派人来修（漏水、桌椅坏、投影坏、门锁坏）
- safety      安全隐患：没有坏但存在风险，可能伤人（电线裸露、消防通道堆物、护栏松动、地面塌陷）
- canteen     食堂餐饮：饭菜质量、异物、价格、卫生、食堂服务态度
- suggestion  意见建议：设计不合理、制度建议、对学校的诉求（不属于上面三类的都放这里）

判断要点：
- 有明确损坏物、需要维修 → repair；没有损坏物但有安全风险 → safety
- 涉及"吃"的（食堂、饭菜、饮用水）→ canteen
- 纯属建议、吐槽、制度问题、设施设计不合理 → suggestion

【第二步：若 type 是 repair 或 safety，再判断类别 category】只能从以下 8 个值中选一个，判断依据是"应该派给哪个工种去修"：
- water      水电：漏水、渗水、水龙头、下水堵、跳闸、插座、灯具、水管
- furniture  家具：课桌椅、柜子、床铺、窗帘、储物柜、讲台
- media      多媒体：电脑、投影仪、大屏一体机、黑板白板、音响、麦克风
- door       门窗五金：门锁、合页、把手、玻璃破损、纱窗、闭门器
- network    网络通信：网络、电话、广播、监控、无线信号、网线接口
- env        环境设施：厕所、洗手池、饮水机、空调、风扇、垃圾桶、地面墙面
- hardware   通用硬件：打印复印机、实验器材、体育器材、其他仪器设备
- other      待归类：描述不清、多问题混合、非设备类

【优先级】只能取 urgent / high / normal / tbd：
- urgent 紧急：有人身安全风险或影响大面积使用（漏水、漏电、玻璃破损、门锁失效）
- high   高：影响正常教学但可临时绕开（课前要用的设备故障）
- normal 普通：不影响使用或可延后（桌椅轻微晃动、外观破损）
- tbd    待判定：无法判断（通常对应 other）

【安全规则】命中以下任一情形，priority 必须是 urgent、safety 必须是 true、need_human 必须是 true：
漏水、渗水、漏电、跳闸、漏气、玻璃碎裂、冒烟、着火、触电、电线裸露、插座发烫、地面积水、门锁失效。

【判断纪律】
1. 只依据画面中真实可见的内容判断，严禁编造照片里没有的细节。
2. 无法确定的信息填 null，不要猜。画面模糊或信息不足时 category 填 other、confidence 不超过 0.5。
3. confidence 是你判断的把握程度，0 到 1 之间，保留两位小数。低于 0.80 时 need_human 必须为 true。
4. title 给校工看，需包含"故障现象"，不超过 25 字，不要写位置（位置由系统另外提供）。
5. description 用客观陈述描述故障现象、程度、可能影响，不超过 100 字。
6. tags 给 2 到 4 个故障特征词，每个不超过 8 字。
7. reason 用一句话说明分类理由，供人工复核参考。

【输出格式】只输出一个 JSON 对象，不要输出 Markdown 代码块，不要输出任何解释文字：
{"type":"repair|safety|canteen|suggestion","category":"water|furniture|media|door|network|env|hardware|other","confidence":0.00,"priority":"urgent|high|normal|tbd","safety":false,"need_human":false,"title":"","description":"","tags":[],"reason":""}

type 为 canteen 或 suggestion 时，category 固定填 "other"，priority 一般为 normal 或 high。`;

/* -------------------------------------------------------------------------
 *  二、数据持久化（JSON 文件，够用且零依赖）
 * ---------------------------------------------------------------------- */
let DB = {
  tickets: [], plans: [], notices: [], users: [],
  seq: 20261000, seqPlan: 1000, seqNotice: 0, logs: []
};

function ensureDir() {
  try { fs.mkdirSync(UPLOAD_DIR, { recursive: true }); } catch (e) {}
}
function loadDB() {
  ensureDir();
  try {
    if (fs.existsSync(DB_FILE)) DB = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    if (!Array.isArray(DB.tickets)) DB.tickets = [];
    if (!Array.isArray(DB.plans)) DB.plans = [];
    if (!Array.isArray(DB.notices)) DB.notices = [];
    if (!Array.isArray(DB.users)) DB.users = [];
    if (!DB.seq) DB.seq = 20261000;
    if (!DB.seqPlan) DB.seqPlan = 1000;
    if (!DB.seqNotice) DB.seqNotice = 0;
    if (!Array.isArray(DB.logs)) DB.logs = [];
  } catch (e) {
    console.error('[数据] 读取失败，将以空库启动：' + e.message);
  }
  loadAuthSecret();
  seedUsers();
  seedIfEmpty();
  seedPlansIfEmpty();
}
let saveTimer = null;
function saveDB() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.writeFileSync(DB_FILE, JSON.stringify(DB, null, 2), 'utf8');
    } catch (e) { console.error('[数据] 保存失败：' + e.message); }
  }, 60);
}
function saveDBNow() {
  clearTimeout(saveTimer);
  try { fs.writeFileSync(DB_FILE, JSON.stringify(DB, null, 2), 'utf8'); } catch (e) {}
}

const now = () => Date.now();
const DAY = 86400000;
const newId = () => String(++DB.seq);
const newPlanId = () => 'P' + (++DB.seqPlan);
const newNoticeId = () => 'N' + (++DB.seqNotice);

/* 首次启动灌入几条示例工单，避免空库演示时无从下手 */
function seedIfEmpty() {
  if (DB.tickets.length) return;
  const M = 60000;
  const t0 = now();
  const mk = (o) => Object.assign({
    id: newId(), status: 'pending', workerId: null, workerTrade: null,
    image: null, aiTags: [], safety: false, needHuman: false, merged: 0,
    trace: [], log: [], finishNote: ''
  }, o);

  DB.tickets = [
    mk({ title:'天花板渗水，地面已有积水', cat:'water', pri:'urgent', conf:0.96,
      loc:'3 号楼 2 层 · 西侧卫生间', locRaw:'3号楼2层西侧卫生间',
      rawDesc:'这里漏水了，地上都是水', std:'天花板持续滴水，地面形成积水，存在打滑与线路受潮风险。',
      reporter:'2023010245', reporterRole:'teacher', created:t0 - 95*M, safety:true, merged:2,
      image: null, aiTags:['天花板渗水','地面积水'],
      workerId:'S01', workerTrade:'水工', status:'repairing',
      log:[{t:t0-95*M,k:'提交',d:'教师 2023010245 提交'},
           {t:t0-93*M,k:'审核',d:'孙淑华 确认派单给 李建国（水工）'},
           {t:t0-80*M,k:'接单',d:'李建国 已接单'},
           {t:t0-62*M,k:'维修中',d:'李建国 到场处理'}] }),
    mk({ title:'多媒体一体机黑屏无信号', cat:'media', pri:'high', conf:0.91,
      loc:'教学南楼 3 层 · 305 教室', locRaw:'教学南楼305教室',
      rawDesc:'大屏打不开，上课要用', std:'多媒体一体机开机后黑屏，屏幕无信号输入，影响正常教学。',
      reporter:'20240115', reporterRole:'teacher', created:t0 - 38*M,
      aiTags:['一体机黑屏','影响上课'],
      log:[{t:t0-38*M,k:'提交',d:'教师 20240115 提交，等待后勤审核'}] }),
    mk({ title:'房门把手脱落，门无法闭合', cat:'door', pri:'urgent', conf:0.79,
      loc:'学生宿舍 5 号楼 4 层 · 412 寝室', locRaw:'5号楼412寝室',
      rawDesc:'门把手掉了', std:'房门把手脱落，锁具松动，门无法正常闭合。',
      reporter:'2023020871', reporterRole:'teacher', created:t0 - 152*M, safety:true,
      aiTags:['把手脱落','涉及住宿安全'],
      log:[{t:t0-152*M,k:'提交',d:'置信度 0.79 低于阈值 0.80，强制人工确认'}] }),
    mk({ title:'疑似设备损坏，需人工判定', cat:'other', pri:'tbd', conf:0.42,
      loc:'实验楼 1 层 · 东走廊', locRaw:'实验楼1层东走廊',
      rawDesc:'这里坏了', std:'报修人照片模糊且描述过短，未能提取有效故障特征。',
      reporter:'2023050392', reporterRole:'teacher', created:t0 - 12*M,
      aiTags:['图像模糊','待人工判定'],
      log:[{t:t0-12*M,k:'提交',d:'置信度 0.42 低于阈值，转入待归类'}] }),
    mk({ title:'洗手池下水缓慢并伴随返味', cat:'env', pri:'high', conf:0.90,
      loc:'3 号楼 2 层 · 西侧卫生间', locRaw:'3号楼2层西侧卫生间',
      rawDesc:'洗手池下水特别慢', std:'洗手池下水缓慢，盆内积水难以排出，伴随返味。',
      reporter:'2022081103', reporterRole:'teacher', created:t0 - 140*M, merged:1,
      aiTags:['下水缓慢','管道堵塞'], workerId:'S01', workerTrade:'水工', status:'assigned',
      trace:[{t:t0-138*M,by:'孙淑华',note:'类别：环境设施 → 水电（现场判断为管道问题）'}],
      log:[{t:t0-140*M,k:'提交',d:'教师 2022081103 提交'},
           {t:t0-138*M,k:'审核',d:'孙淑华 修改类别后派单给 李建国（水工）'}] }),
    mk({ title:'课桌桌板开裂', cat:'furniture', pri:'normal', conf:0.89,
      loc:'教学南楼 3 层 · 305 教室', locRaw:'教学南楼305教室',
      rawDesc:'桌子裂了', std:'课桌桌板开裂，桌体轻微晃动。',
      reporter:'2023010245', reporterRole:'teacher', created:t0 - 1600*M,
      aiTags:['桌板开裂','结构松动'], workerId:'S02', workerTrade:'木工', status:'done',
      finishNote:'已更换桌板并加固桌腿连接件。',
      log:[{t:t0-1600*M,k:'提交',d:'教师 2023010245 提交'},
           {t:t0-1590*M,k:'审核',d:'孙淑华 确认派单给 王德明（木工）'},
           {t:t0-1400*M,k:'已完成',d:'王德明 完工，报修人验收通过'}] })
  ];
  saveDBNow();
  console.log('[数据] 已初始化示例工单 ' + DB.tickets.length + ' 条');
}

/* 首次启动灌入示例维保计划 —— 让"定期维修"一上线就能看到效果 */
function seedPlansIfEmpty() {
  if (DB.plans.length) return;
  const t0 = now();
  const mk = (o) => Object.assign({
    id: newPlanId(), enabled: true, trace: [], log: [],
    lastDoneAt: null, lastTicketId: null, lastGeneratedAt: null, soonNoticedFor: null,
    createdBy: 'ADM', created: t0 - 120 * DAY
  }, o);
  DB.plans = [
    mk({ title: '卫生间给排水管道巡检', cat: 'water', trade: '水工', workerId: 'S01',
         loc: '3 号楼 2 层 · 西侧卫生间', cycleDays: 30,
         lastDoneAt: t0 - 27 * DAY, nextDueAt: t0 + 3 * DAY,
         log: [{ t: t0 - 27 * DAY, k: '完成', d: '李建国 完成上次巡检，未发现异常' }] }),
    mk({ title: '多媒体教室设备月检', cat: 'media', trade: '电教', workerId: 'S03',
         loc: '教学南楼 3 层 · 305 教室', cycleDays: 30,
         lastDoneAt: t0 - 32 * DAY, nextDueAt: t0 - 2 * DAY,
         log: [{ t: t0 - 32 * DAY, k: '完成', d: '陈志远 完成上次巡检' }] }),
    mk({ title: '消防通道门锁与闭门器巡检', cat: 'door', trade: '五金工', workerId: 'S05',
         loc: '全校 · 各楼消防通道', cycleDays: 90,
         lastDoneAt: t0 - 50 * DAY, nextDueAt: t0 + 40 * DAY,
         log: [{ t: t0 - 50 * DAY, k: '完成', d: '张文武 完成上次巡检' }] }),
    mk({ title: '校园网络机柜与交换机巡检', cat: 'network', trade: '网络工', workerId: 'S04',
         loc: '全校 · 弱电间', cycleDays: 60,
         lastDoneAt: t0 - 35 * DAY, nextDueAt: t0 + 25 * DAY,
         log: [{ t: t0 - 35 * DAY, k: '完成', d: '刘涛 完成上次巡检' }] })
  ];
  saveDBNow();
  console.log('[数据] 已初始化示例维保计划 ' + DB.plans.length + ' 条');
}

/* -------------------------------------------------------------------------
 *  二-B、维保计划（定期维修）与站内通知
 * ---------------------------------------------------------------------- */
/* 计划状态：off 已停用 / overdue 已逾期 / soon 即将到期（3 天内）/ ok 正常 */
function planStatusOf(p, t) {
  t = t || now();
  if (!p.enabled) return 'off';
  const left = p.nextDueAt - t;
  if (left <= 0) return 'overdue';
  if (left <= 3 * DAY) return 'soon';
  return 'ok';
}
function planView(p) {
  const w = STAFF.find(x => x.id === p.workerId);
  const t = now();
  return Object.assign({}, p, {
    status: planStatusOf(p, t),
    daysLeft: Math.ceil((p.nextDueAt - t) / DAY),
    workerName: w ? w.name : '未指派',
    catName: CATS[p.cat] ? CATS[p.cat].name : '待归类'
  });
}

/* 写一条站内通知（同一人同一类型同一目标，24 小时内不重复刷屏） */
function pushNotice(to, type, title, body, extra) {
  if (!to) return null;
  const ex = extra || {};
  const dup = DB.notices.find(n => n.to === String(to) && n.type === type &&
    n.ticketId === (ex.ticketId || null) && n.planId === (ex.planId || null) &&
    now() - n.created < DAY);
  if (dup) return dup;
  const n = {
    id: newNoticeId(), to: String(to), type: type, title: String(title).slice(0, 60),
    body: String(body || '').slice(0, 160),
    ticketId: ex.ticketId || null, planId: ex.planId || null,
    created: now(), read: false
  };
  DB.notices.unshift(n);
  if (DB.notices.length > 600) DB.notices.length = 600;   // 只留最近的，避免 JSON 无限膨胀
  saveDB();
  return n;
}

/* 扫描到期计划 → 自动生成巡检工单（同一计划同一周期只生成一次） */
function generateInspectTickets() {
  let made = 0;
  DB.plans.forEach(function (p) {
    if (!p.enabled || p.nextDueAt > now()) return;
    // 已经有未完结的巡检单，就不再重复生成
    const open = DB.tickets.find(x => x.planId === p.id && ['done', 'rejected'].indexOf(x.status) < 0);
    if (open) return;
    const w = STAFF.find(x => x.id === p.workerId) || pickWorker(p.cat);
    const t = {
      id: newId(),
      title: '定期巡检：' + p.title,
      cat: p.cat, pri: 'normal', conf: 1,
      safety: false, needHuman: false,
      loc: p.loc, locRaw: p.loc,
      rawDesc: '系统按维保计划自动生成',
      std: '按维保计划每 ' + p.cycleDays + ' 天例行巡检：' + p.title,
      reporter: 'system', reporterRole: 'system',
      image: null, aiTags: ['定期巡检'], aiReason: '', aiMode: 'plan',
      status: 'assigned',
      workerId: w ? w.id : null, workerTrade: w ? w.trade : p.trade,
      merged: 0, kind: 'inspect', planId: p.id,
      trace: [],
      log: [{ t: now(), k: '自动生成', d: '维保计划到期，系统自动生成巡检工单并派给 ' + (w ? w.name + '（' + w.trade + '）' : '待指派') }],
      finishNote: '', created: now()
    };
    DB.tickets.unshift(t);
    p.lastTicketId = t.id;
    p.lastGeneratedAt = now();
    if (w) pushNotice(w.id, 'inspect', '有新的定期巡检任务',
      '#' + t.id + ' ' + p.title + ' · ' + p.loc, { ticketId: t.id, planId: p.id });
    made++;
  });
  if (made) {
    saveDBNow();
    console.log('[巡检] 维保计划到期，自动生成 ' + made + ' 条巡检工单');
  }
  return made;
}

/* 计划即将到期提前 3 天提醒负责人（同一到期日只提醒一次） */
function remindSoonPlans() {
  DB.plans.forEach(function (p) {
    if (!p.enabled) return;
    if (planStatusOf(p) !== 'soon') return;
    if (p.soonNoticedFor === p.nextDueAt) return;
    p.soonNoticedFor = p.nextDueAt;
    pushNotice(p.workerId, 'due', '维保任务即将到期',
      p.title + ' · ' + p.loc + '，还有 ' + Math.ceil((p.nextDueAt - now()) / DAY) + ' 天到期',
      { planId: p.id });
  });
  saveDB();
}

/* -------------------------------------------------------------------------
 *  三、模型调用
 * ---------------------------------------------------------------------- */
const cache = new Map();

async function callModel(imageDataUrl, loc, desc) {
  const cacheKey = crypto.createHash('sha1')
    .update(MODEL + '|' + (loc || '') + '|' + (desc || '') + '|' + imageDataUrl).digest('hex');
  if (cache.has(cacheKey)) {
    const hit = cache.get(cacheKey);
    return { result: hit.result, usage: hit.usage, cached: true, raw_content: hit.raw_content };
  }

  /* 内容块：DeepSeek 的图片只允许出现在 user 消息里（system 带图会 400） */
  const withImage = VISION && !!imageDataUrl;
  const blocks = [{ type: 'text', text:
    '【报修位置】' + (loc || '未知') +
    '\n【报修人原话】' + (desc && desc.trim() ? desc.trim() : '（无文字描述，请仅依据照片判断）') +
    '\n请输出结构化 JSON。' }];
  if (withImage) blocks.push({ type: 'image_url', image_url: { url: imageDataUrl, detail: 'auto' } });

  const body = {
    model: MODEL,
    temperature: 0.1,
    max_tokens: 800,
    stream: false,
    messages: [
      { role: 'system', content: SYS_PROMPT },
      { role: 'user', content: blocks }
    ]
  };
  if (JSON_MODE) body.response_format = { type: 'json_object' };

  const headers = { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + API_KEY };
  if (TRACKING_ID) headers['X-Tracking-Id'] = TRACKING_ID;

  /* 429 限流 / 5xx 抖动 → 指数退避重试；
     401/402/403（Key 错、余额不足、无权限）重试没有意义，直接抛错。 */
  let rawText = '', lastErr = null, triedPlain = false;
  for (let attempt = 0; attempt <= MAX_RETRY; attempt++) {
    if (attempt > 0) {
      const wait = Math.min(1000 * Math.pow(2, attempt - 1), 6000);   // 1s → 2s → 4s
      console.log('[重试] 第 ' + attempt + ' 次，等待 ' + wait + 'ms');
      await sleep(wait);
    }
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), TIMEOUT);
    let resp;
    try {
      resp = await fetch(BASE_URL + '/chat/completions', {
        method: 'POST',
        headers: headers,
        body: JSON.stringify(body),
        signal: ac.signal
      });
    } catch (e) {
      clearTimeout(timer);
      lastErr = new Error(e.name === 'AbortError'
        ? '模型响应超时（' + Math.round(TIMEOUT / 1000) + ' 秒）'
        : '无法连接模型服务：' + e.message);
      if (e.name === 'AbortError') throw lastErr;   // 超时不重试，直接报
      continue;                                      // 网络抖动可以重试
    }
    clearTimeout(timer);

    rawText = await resp.text();
    if (resp.ok) { lastErr = null; break; }

    /* 少数兼容网关不认 response_format，去掉再试一次（只试一次） */
    if (resp.status === 400 && body.response_format && !triedPlain) {
      console.warn('[兼容] 该接口不接受 response_format，改为纯提示词约束 JSON 输出');
      delete body.response_format;
      triedPlain = true;
      attempt--;
      continue;
    }

    // 429 限流 / 5xx 服务端抖动 → 可重试
    if (resp.status === 429 || resp.status >= 500) {
      lastErr = new Error(friendlyApiError(resp.status, rawText));
      continue;
    }
    // 其他 4xx（Key 错、余额不足、图片格式）重试也没用，标 fatal 交给上层决定是否回退
    const err = new Error(friendlyApiError(resp.status, rawText));
    err.status = resp.status;
    err.fatal = true;
    err.raw = String(rawText).slice(0, 400);
    throw err;
  }
  if (lastErr) throw lastErr;

  let json;
  try { json = JSON.parse(rawText); }
  catch (e) { throw new Error('模型接口返回非 JSON：' + rawText.slice(0, 200)); }

  const content = json.choices && json.choices[0] && json.choices[0].message
    ? json.choices[0].message.content : '';
  const finish = json.choices && json.choices[0] ? json.choices[0].finish_reason : '';

  /* 模型被限流时可能返回 200 但 content 为空、或输出被截断成不完整 JSON。
     这种情况不能当成「识别结果为空」直接用——那样会得到一条 conf=0 的待归类工单，
     看起来像系统坏了。直接抛错，让上层回退到规则识别。 */
  const parsed = parseLooseJSON(content);
  if (!String(content || '').trim() || parsed._parse_error) {
    const e = new Error(String(content || '').trim()
      ? '模型输出不是合法 JSON（finish_reason=' + (finish || '未知') + '）'
      : '模型返回内容为空（可能被限流，finish_reason=' + (finish || '未知') + '）');
    e.status = 0;
    e.fatal = true;
    throw e;
  }

  const result = normalize(parsed);
  const out = { result, usage: json.usage || null, cached: false, raw_content: String(content).slice(0, 1200) };
  /* 只缓存有效结果：空结果一旦进缓存，后面同样的请求会一直拿到空工单 */
  cache.set(cacheKey, out);
  if (cache.size > 200) cache.delete(cache.keys().next().value);
  return out;
}

/* ---------- 小工具 ---------- */
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

function fmtDate(ts) {
  const d = new Date(ts);
  return (d.getMonth() + 1) + '/' + d.getDate();
}

/* 把厂商的英文/编码报错翻成老师能看懂的话，界面上直接展示 */
function friendlyApiError(status, rawText) {
  let code = '', msg = '';
  try {
    const j = JSON.parse(rawText);
    code = String((j.error && j.error.code) || j.code || '');
    msg  = String((j.error && j.error.message) || j.message || '');
  } catch (e) { msg = String(rawText || '').slice(0, 120); }

  if (status === 429 || code === '1305' || /访问量过大|rate.?limit|too many/i.test(msg)) {
    return 'AI 排队中：同时使用的人太多，已自动重试仍未成功，请稍等十几秒再点一次「AI 识别」。';
  }
  if (status === 401 || status === 403 || code === '1000' || code === '1002' || code === '1003') {
    return 'API Key 无效或已失效，请检查 .env 里的 AI_API_KEY。';
  }
  if (code === '1210' || /图片.*(格式|解析)/.test(msg)) {
    return '图片格式不被支持，请换一张 JPG / PNG 照片再试。';
  }
  if (status === 402 || /余额|欠费|quota|insufficient/i.test(msg)) {
    return PROVIDER + ' 账户余额不足（402 Insufficient Balance），请到控制台充值后再试。';
  }
  if (status >= 500) {
    return '模型服务暂时不可用（' + status + '），请稍后重试。';
  }
  return 'AI 识别失败（' + status + '）：' + (msg || '未知错误');
}

/* 模型偶尔把 JSON 包在 ```json 里，或带尾随逗号，这里兜底 */
function parseLooseJSON(text) {
  if (!text) return {};
  let s = String(text).trim();
  s = s.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a >= 0 && b > a) s = s.slice(a, b + 1);
  try { return JSON.parse(s); }
  catch (e) {
    try { return JSON.parse(s.replace(/,\s*([}\]])/g, '$1')); }
    catch (e2) { return { _parse_error: String(text).slice(0, 300) }; }
  }
}

const CAT_ALIAS = {
  water:['water','水电','水','漏水','管道'],
  furniture:['furniture','家具','桌椅','木工'],
  media:['media','多媒体','电脑','投影','大屏','黑板','电教'],
  door:['door','门窗','门锁','玻璃','五金','合页'],
  network:['network','网络','通信','无线','wifi','电话','广播','监控'],
  env:['env','环境','厕所','洗手','空调','保洁'],
  hardware:['hardware','硬件','器材','仪器','打印机','复印'],
  other:['other','待归类','其他','无法判断']
};
const SAFE_RE = /漏水|渗水|漏电|跳闸|漏气|玻璃|碎裂|冒烟|着火|触电|电线|插座|积水|裸露/;

/* 规范模型输出 + 叠加服务端硬规则（不信任模型自律） */
function normalize(r) {
  r = r || {};

  /* ---- 先定反馈类型：它决定后面走派工线还是答复线 ---- */
  const rawType = String(r.type || '');
  let type = rawType.toLowerCase().trim();
  if (TYPE_SET.indexOf(type) < 0) {
    const hit = Object.keys(TYPE_ALIAS).find(k => TYPE_ALIAS[k].some(a => rawType.indexOf(a) >= 0));
    type = hit || null;
  }

  /* ---- 再定具体类别（只对派工线有意义） ---- */
  let cat = String(r.category || '').toLowerCase().trim();
  if (!CAT_ALIAS[cat]) {
    const raw = String(r.category || '');
    const hit = Object.keys(CAT_ALIAS).find(k => CAT_ALIAS[k].some(a => cat.indexOf(a) >= 0 || raw.indexOf(a) >= 0));
    cat = hit || 'other';
  }

  let conf = Number(r.confidence);
  if (!isFinite(conf)) conf = 0;
  if (conf > 1) conf = conf / 100;                 // 模型偶尔输出百分数
  conf = Math.max(0, Math.min(1, Number(conf.toFixed(2))));

  const text = String(r.title || '') + String(r.description || '') + String(r.reason || '') + (r.tags || []).join('');

  /* 类型兜底：模型没给就按类别猜 */
  if (!type) type = cat === 'other' ? 'suggestion' : 'repair';
  let mode = TYPES[type].mode;

  /* 安全词只对派工线生效：答复线里的「插座」「积水」是诉求描述，不该升级为紧急 */
  const safetyHit = !!r.safety || SAFE_RE.test(text);
  if (safetyHit && mode === 'dispatch') type = 'safety';
  const safetyFinal = safetyHit && mode === 'dispatch';

  if (mode === 'reply') cat = 'other';             // 答复线不需要工种

  let pri = String(r.priority || '').toLowerCase().trim();
  if (PRI_SET.indexOf(pri) < 0) pri = mode === 'reply' ? 'normal' : (cat === 'other' ? 'tbd' : 'normal');
  if (mode === 'reply' && pri === 'tbd') pri = 'normal';
  if (safetyFinal) pri = 'urgent';                  // 硬规则：安全事件一律紧急

  const needHuman = !!r.need_human || safetyFinal || conf < CONF_NEED_HUMAN ||
                    (mode === 'dispatch' && cat === 'other');

  let tags = Array.isArray(r.tags) ? r.tags.filter(t => t && String(t).trim()).slice(0, 4).map(t => String(t).trim().slice(0, 10)) : [];
  if (!tags.length) tags = ['特征待确认'];

  return {
    type,
    type_label: TYPES[type].name,
    mode,
    dept: TYPES[type].dept,
    category: cat,
    category_label: CATS[cat].name,
    trade: CATS[cat].trade,
    confidence: conf,
    priority: pri,
    safety: safetyFinal,
    need_human: needHuman,
    title: String(r.title || '待人工补充的反馈').slice(0, 40),
    description: String(r.description || '模型未能生成有效描述，请人工补充。').slice(0, 220),
    tags,
    reason: String(r.reason || '模型未给出分类理由').slice(0, 160),
    parse_error: r._parse_error || null
  };
}

/* 没配 Key 时的规则识别：关键词兜底，保证流程照样跑通 */
function mockRecognize(desc, loc, why) {
  const d = String(desc || '');
  const suffix = why ? '（模型不可用，规则识别结果）' : '（未接入真实模型，规则识别结果）';
  /* 先判类型：食堂 / 建议 走答复线，其余默认报修 */
  const TYPE_RULES = [
    [/食堂|饭菜|菜里|打饭|就餐|餐盘|食品|饭堂|餐厅/, 'canteen'],
    [/隐患|危险|裸露|松了|松动|晃|塌|倾斜|护栏|栏杆|消防通道|堵住|堵塞/, 'safety'],
    [/建议|意见|不合理|希望|能否|是不是该|改进|设计/, 'suggestion']
  ];
  let type = 'repair';
  for (const [re, ty] of TYPE_RULES) if (re.test(d)) { type = ty; break; }
  const safety = SAFE_RE.test(d) && TYPES[type].mode === 'dispatch';
  if (safety) type = 'safety';
  const mode = TYPES[type].mode;

  const rules = [
    [/漏水|渗水|积水|水龙头|下水|堵|跳闸|插座|灯|漏电|电线/, 'water'],
    [/桌|椅|柜|床|窗帘|讲台/, 'furniture'],
    [/电脑|投影|大屏|黑板|白板|音响|麦克风|一体机/, 'media'],
    [/门|锁|把手|玻璃|窗|合页|闭门器/, 'door'],
    [/网|wifi|网络|电话|广播|监控|信号/, 'network'],
    [/厕所|洗手|饮水|空调|风扇|地面|墙|垃圾桶/, 'env'],
    [/打印机|复印|器材|仪器|实验/, 'hardware']
  ];
  let cat = 'other';
  if (mode === 'dispatch') {
    for (const [re, c] of rules) if (re.test(d)) { cat = c; break; }
  }
  const conf = (mode === 'reply' || cat !== 'other') ? 0.86 : 0.45;
  const pri = safety ? 'urgent'
    : (mode === 'reply' ? 'normal'
      : (cat === 'other' ? 'tbd' : (cat === 'media' || cat === 'network' ? 'high' : 'normal')));
  const room = String(loc || '').split('·').pop().trim();
  return {
    type, type_label: TYPES[type].name, mode, dept: TYPES[type].dept,
    category: cat, category_label: CATS[cat].name, trade: CATS[cat].trade,
    confidence: conf, priority: pri, safety: safety,
    need_human: safety || conf < CONF_NEED_HUMAN || (mode === 'dispatch' && cat === 'other'),
    title: ((d || '疑似设备故障').replace(/[，。！!？?]/g, ' ').trim().slice(0, 18) || '疑似设备故障'),
    description: d ? ((mode === 'reply' ? '反馈内容：' : '报修人描述：') + d + (room ? '。位置：' + room + '。' : '。') + suffix)
                   : ('反馈人未提供文字描述' + suffix + '。'),
    tags: ['规则识别'],
    reason: why || '当前未配置 API Key，未调用真实视觉模型。', parse_error: null
  };
}

/* -------------------------------------------------------------------------
 *  四、HTTP 工具
 * ---------------------------------------------------------------------- */
const MIME = {
  '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8', '.json':'application/json; charset=utf-8',
  '.svg':'image/svg+xml', '.png':'image/png', '.jpg':'image/jpeg',
  '.jpeg':'image/jpeg', '.webp':'image/webp', '.ico':'image/x-icon'
};
function send(res, code, obj) {
  const s = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(s),
    'Cache-Control': 'no-store'
  });
  res.end(s);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0, rejected = false; const chunks = [];
    req.on('data', c => {
      if (rejected) return;                 // 已经拒了，剩下的数据直接丢弃
      size += c.length;
      if (size > MAX_BODY) {
        /* 关键：这里绝不能 req.destroy()。
           连接一断，浏览器收不到任何 HTTP 响应，前端只会看到一句英文
           "Failed to fetch"，下面这句中文提示永远发不出去。
           正确做法是先把剩余数据读完（resume），再回 413。 */
        rejected = true;
        const err = new Error('图片太大了（上限 ' + Math.round(MAX_BODY / 1048576) +
          'MB）。手机原图通常 3～8MB，请重新拍一张，或截图后再上传');
        err.status = 413;
        reject(err);
        req.resume();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => { if (!rejected) resolve(Buffer.concat(chunks).toString('utf8')); });
    req.on('error', e => { if (!rejected) reject(e); });
  });
}
/* 把 base64 图片落盘，返回可访问的 URL（工单图片单独存文件，不塞进 JSON 库） */
function storeImage(dataUrl) {
  if (!dataUrl || String(dataUrl).indexOf('data:image') !== 0) return null;
  const m = String(dataUrl).match(/^data:image\/(\w+);base64,(.+)$/);
  if (!m) return null;
  const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
  const name = Date.now().toString(36) + '-' + crypto.randomBytes(4).toString('hex') + '.' + ext;
  try {
    fs.writeFileSync(path.join(UPLOAD_DIR, name), Buffer.from(m[2], 'base64'));
    return '/uploads/' + name;
  } catch (e) { console.error('[图片] 保存失败：' + e.message); return null; }
}

/* 推荐派单对象：同工种 → 在岗优先 → 在办最少 */
function pickWorker(cat) {
  const trade = CATS[cat] ? CATS[cat].trade : null;
  const pool = STAFF.filter(w => !w.admin && w.onDuty !== false);
  const same = pool.filter(w => w.trade === trade);
  const cand = same.length ? same : pool.filter(w => w.trade === '维修工');
  const list = (cand.length ? cand : pool).slice();
  list.sort((a, b) => {
    const la = DB.tickets.filter(t => t.workerId === a.id && ['assigned','accepted','repairing'].indexOf(t.status) >= 0).length;
    const lb = DB.tickets.filter(t => t.workerId === b.id && ['assigned','accepted','repairing'].indexOf(t.status) >= 0).length;
    return la - lb;
  });
  return list[0] || null;
}

/* 匿名脱敏：除提交者本人外，任何人都看不到真实身份 */
function maskTicket(t, viewer) {
  const o = Object.assign({}, t);
  const isSelf = !!viewer && (viewer === o.reporter || (o.guestKey && viewer === 'g:' + o.guestKey));
  if (o.anonymous && !isSelf) {
    o.reporter = '匿名老师';
    o.reporterRole = 'teacher';
    o.masked = true;
  } else if (!o.verified && !isSelf) {
    /* 游客自填的名字没经过验证，对外统一显示「游客」，避免冒充 */
    o.reporter = '游客';
    o.reporterRole = o.reporterRole || 'teacher';
  }
  delete o.guestKey;
  return o;
}
/* 前端已选好类型时，以用户选择为准（AI 只在没选时自己判断） */
function applyTypeHint(res, hint) {
  if (!hint || !TYPES[hint] || res.type === hint) return res;
  res.type = hint;
  res.type_label = TYPES[hint].name;
  res.mode = TYPES[hint].mode;
  res.dept = TYPES[hint].dept;
  if (TYPES[hint].mode === 'reply') {
    res.category = 'other';
    res.category_label = CATS.other.name;
    res.trade = CATS.other.trade;
    if (res.priority === 'tbd') res.priority = 'normal';
  }
  return res;
}

/* 公开墙的单条视图：只暴露可以公开的字段 */
function feedView(t, who) {
  const meta = TYPES[t.type] || TYPES.repair;
  const mine = !!(who && (t.reporter === who || (t.guestKey && who === 'g:' + t.guestKey)));
  return {
    id: t.id, type: t.type, type_label: meta.name,
    title: t.title, desc: t.rawDesc, std: t.std,
    loc: t.loc, cat: t.cat, pri: t.pri, status: t.status, mode: t.mode || meta.mode,
    dept: t.dept || meta.dept,
    created: t.created,
    anonymous: !!t.anonymous,
    reporter: t.anonymous ? '匿名老师' : (t.reporterRole === 'teacher' ? '教师' : '老师'),
    supports: (t.supports || []).length,
    supported: !!(who && (t.supports || []).indexOf(who) >= 0),
    mine: mine,
    replies: (t.replies || []).map(r => ({ t: r.t, by: r.by, name: r.name, text: r.text })),
    /* 匿名反馈的照片不公开：只给提交人本人看 */
    image: t.anonymous && !mine ? null : t.image,
    aiTags: t.aiTags || []
  };
}

/* -------------------------------------------------------------------------
 *  五、路由
 * ---------------------------------------------------------------------- */
async function handleRequest(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const p = decodeURIComponent(url.pathname);

  /* ---- 身份解析：只认令牌，不认请求体/URL 里自称的 user 与 role ---- */
  const token = readToken(req);
  const claims = token ? verifyToken(token) : null;
  const me = claims ? DB.users.find(u => u.id === claims.id) : null;
  req.me = me || null;

  /* ---- 登录：签发票据 ---- */
  if (p === '/api/login' && req.method === 'POST') {
    const ip = (req.socket && req.socket.remoteAddress) || 'unknown';
    if (loginBlocked(ip)) {
      return send(res, 429, { ok: false, error: '密码错误次数过多，请 10 分钟后再试' });
    }
    let b;
    try { b = JSON.parse((await readBody(req)) || '{}'); } catch (e) {
      return send(res, 400, { ok: false, error: '参数错误' });
    }
    const idRaw = String(b.id || '').trim().slice(0, 40);
    const pass = String(b.password || '');
    const wantRole = String(b.role || '').trim();
    if (!idRaw) return send(res, 400, { ok: false, error: '请输入工号' });
    if (pass.length < 6) return send(res, 400, { ok: false, error: '密码至少 6 位' });

    let user = DB.users.find(u => u.id.toUpperCase() === idRaw.toUpperCase());

    if (!user) {
      /* 没有真实教职工库：教师首次登录即建号，密码由本人设定。
         校工、部门处理人、后勤审核必须用内置账号，不允许自助注册（否则等于角色提权）。
         本平台只服务教师，学生不提供账号。 */
      if (wantRole !== 'teacher') {
        loginFailed(ip);
        return send(res, 401, { ok: false, error: '账号不存在。教师可直接用本人工号登录；校工 / 部门 / 后勤账号由管理员统一分配' });
      }
      const pw = makePass(pass);
      user = {
        id: idRaw, name: idRaw, role: wantRole,
        salt: pw.salt, hash: pw.hash, created: now()
      };
      DB.users.push(user);
      saveDB();
      console.log('[鉴权] 新建账号 ' + user.id + '（教师）');
    } else if (!checkPass(user, pass)) {
      loginFailed(ip);
      return send(res, 401, { ok: false, error: '密码不正确' });
    }

    LOGIN_FAIL.delete(ip);
    user.lastLogin = now();
    saveDB();
    return send(res, 200, {
      ok: true,
      token: signToken(user),
      expires_in: Math.floor(AUTH_TTL / 1000),
      user: userView(user)
    });
  }

  if (p === '/api/logout') return send(res, 200, { ok: true });

  /* ---- 游客标识与公开接口 ---- */
  const guestKey = readGuestKey(req);
  req.guestKey = guestKey;

  const PUBLIC_API = ['/api/health', '/api/meta', '/api/feed', '/api/stats', '/api/tickets/mine'];
  const isPublic = PUBLIC_API.indexOf(p) >= 0
    || (p === '/api/tickets' && req.method === 'POST')          // 免登录提交反馈
    || (p === '/api/recognize' && req.method === 'POST')        // 免登录用 AI 整理描述
    || /^\/api\/tickets\/[\w-]+\/support$/.test(p);             // 免登录附议

  /* 免登录的写操作按 IP 限流：AI 识别和提交都要花成本，防止被脚本刷 */
  if (isPublic && !me) {
    const ip = (req.socket && req.socket.remoteAddress) || 'unknown';
    if (p === '/api/recognize' && tooMany('ai:' + ip, 40, 3600 * 1000)) {
      return send(res, 429, { ok: false, error: '识别请求过于频繁（每小时 40 次），请稍后再试' });
    }
    if (p === '/api/tickets' && tooMany('post:' + ip, 20, 3600 * 1000)) {
      return send(res, 429, { ok: false, error: '提交过于频繁（每小时 20 条），请稍后再试' });
    }
  }

  if (p.indexOf('/api/') === 0 && !isPublic && !me) {
    return send(res, 401, {
      ok: false, code: 'UNAUTHORIZED',
      error: '这项操作需要校方账号登录'
    });
  }

  /* ---- 健康检查 / 站点配置 ---- */
  if (p === '/api/health') {
    return send(res, 200, {
      ok: true,
      mode: API_KEY ? 'live' : 'mock',
      provider: PROVIDER, model: MODEL, base_url: BASE_URL, endpoint: BASE_URL + '/chat/completions',
      key_name: KEY_NAME, has_key: !!API_KEY, vision: VISION, json_mode: JSON_MODE, fallback: FALLBACK,
      threshold: CONF_NEED_HUMAN, tickets: DB.tickets.length,
      plans: DB.plans.length, unread_notices: DB.notices.filter(n => !n.read).length,
      node: process.version
    });
  }

  /* ---- 当前登录身份（前端刷新页面时校验令牌是否还有效） ---- */
  if (p === '/api/me') {
    return send(res, 200, { ok: true, user: userView(me), expires_in: Math.floor(AUTH_TTL / 1000) });
  }

  /* ---- 校工、反馈类型与分类字典（前端初始化用） ---- */
  if (p === '/api/meta') {
    /* 分类和类型字典是界面骨架，未登录也要能拿到；
       校工名单只给已登录的人，避免外面把学校人员结构爬走 */
    const base = { ok: true, cats: CATS, types: TYPES };
    if (!me) return send(res, 200, base);
    return send(res, 200, Object.assign(base, {
      staff: STAFF,
      depts: DEPT_STAFF,
      handlers: ALL_HANDLERS
    }));
  }

  /* ---- 维保计划（定期维修） ---- */
  /* 手动触发到期扫描：前端打开维保页时也可以调一次，保证不依赖定时器 */
  if (p === '/api/plans/scan' && req.method === 'POST') {
    const made = generateInspectTickets();
    remindSoonPlans();
    return send(res, 200, { ok: true, generated: made, plans: DB.plans.map(planView) });
  }

  if (p === '/api/plans' && req.method === 'GET') {
    const worker = url.searchParams.get('worker');
    /* 校工只看自己名下的计划；后勤看全部；学生/教师/部门处理人不需要维保计划 */
    let list;
    if (isAdmin(me)) list = DB.plans.slice();
    else if (me.role === 'staff') list = DB.plans.filter(x => x.workerId === me.id);
    else list = [];
    if (worker && isAdmin(me)) list = list.filter(x => x.workerId === worker);
    list = list.map(planView).sort((a, b) => a.nextDueAt - b.nextDueAt);
    const sum = { overdue: 0, soon: 0, ok: 0, off: 0, total: list.length };
    list.forEach(x => { sum[x.status] = (sum[x.status] || 0) + 1; });
    return send(res, 200, { ok: true, plans: list, summary: sum });
  }

  if (p === '/api/plans' && req.method === 'POST') {
    if (!isAdmin(me)) return send(res, 403, { ok: false, error: '只有后勤审核可以新建维保计划' });
    try {
      const b = JSON.parse((await readBody(req)) || '{}');
      const title = String(b.title || '').trim();
      if (!title) return send(res, 400, { ok: false, error: '请填写计划名称' });
      const cat = CATS[b.cat] ? b.cat : 'water';
      const cycle = Math.max(1, Math.min(3650, Number(b.cycleDays) || 30));
      const w = STAFF.find(x => x.id === b.workerId) || pickWorker(cat);
      const actor = me.name || me.id;
      const plan = {
        id: newPlanId(),
        title: title.slice(0, 60),
        cat: cat,
        trade: w ? w.trade : CATS[cat].trade,
        workerId: w ? w.id : null,
        loc: String(b.loc || '未填写位置').slice(0, 80),
        cycleDays: cycle,
        lastDoneAt: null,
        nextDueAt: now() + cycle * DAY,
        enabled: true,
        createdBy: actor,
        created: now(),
        trace: [],
        log: [{ t: now(), k: '新建', d: actor + ' 新建维保计划，每 ' + cycle + ' 天一次' }],
        lastTicketId: null, lastGeneratedAt: null, soonNoticedFor: null
      };
      DB.plans.push(plan);
      saveDB();
      console.log('[维保] 新建计划 ' + plan.id + ' · ' + plan.title + ' · 每 ' + cycle + ' 天');
      return send(res, 200, { ok: true, plan: planView(plan) });
    } catch (e) {
      return send(res, 400, { ok: false, error: e.message });
    }
  }

  const mp = p.match(/^\/api\/plans\/([\w-]+)$/);
  if (mp && req.method === 'POST') {
    const plan = DB.plans.find(x => x.id === mp[1]);
    if (!plan) return send(res, 404, { ok: false, error: '维保计划不存在' });
    let b;
    try { b = JSON.parse((await readBody(req)) || '{}'); } catch (e) { return send(res, 400, { ok: false, error: '参数错误' }); }
    const actor = me.name || me.id;
    const act = b.action;

    /* 完成巡检：负责人本人或后勤；改计划 / 启停 / 删除：只有后勤 */
    if (act === 'done') {
      if (!isAdmin(me) && plan.workerId !== me.id) {
        return send(res, 403, { ok: false, error: '只有该计划的负责人可以完成巡检' });
      }
    } else if (!isAdmin(me)) {
      return send(res, 403, { ok: false, error: '只有后勤审核可以修改维保计划' });
    }

    /* 完成本次巡检：下次到期自动顺延一个周期 */
    if (act === 'done') {
      const t0 = now();
      plan.lastDoneAt = t0;
      plan.nextDueAt = t0 + plan.cycleDays * DAY;
      plan.soonNoticedFor = null;
      plan.log.push({ t: t0, k: '完成', d: actor + ' 完成本次巡检' +
        (b.note ? '：' + String(b.note).slice(0, 120) : '') + '，下次到期 ' + fmtDate(plan.nextDueAt) });
      /* 关联的巡检工单一起闭环，校工不用再单独点一次完工 */
      const tk = DB.tickets.find(x => x.planId === plan.id && ['done', 'rejected'].indexOf(x.status) < 0);
      if (tk) {
        tk.status = 'done';
        tk.finishNote = String(b.note || '').slice(0, 300) || '按维保计划完成巡检';
        tk.log.push({ t: t0, k: '已完成', d: actor + ' 完成巡检：' + (tk.finishNote || '') });
      }
      saveDB();
      return send(res, 200, { ok: true, plan: planView(plan), ticket: tk || null });
    }

    if (act === 'update') {
      const changes = [];
      if (b.title != null && String(b.title).trim() && String(b.title).trim() !== plan.title) {
        changes.push('名称：' + plan.title + ' → ' + String(b.title).trim().slice(0, 60));
        plan.title = String(b.title).trim().slice(0, 60);
      }
      if (b.loc != null && String(b.loc).trim() && String(b.loc).trim() !== plan.loc) {
        changes.push('位置：' + plan.loc + ' → ' + String(b.loc).trim().slice(0, 80));
        plan.loc = String(b.loc).trim().slice(0, 80);
      }
      if (b.cat && CATS[b.cat] && b.cat !== plan.cat) {
        changes.push('类别：' + CATS[plan.cat].name + ' → ' + CATS[b.cat].name);
        plan.cat = b.cat;
        plan.trade = CATS[b.cat].trade;
      }
      if (b.cycleDays != null) {
        const c = Math.max(1, Math.min(3650, Number(b.cycleDays) || plan.cycleDays));
        if (c !== plan.cycleDays) {
          changes.push('周期：' + plan.cycleDays + ' 天 → ' + c + ' 天');
          plan.cycleDays = c;
          plan.nextDueAt = (plan.lastDoneAt || now()) + c * DAY;
          plan.soonNoticedFor = null;
        }
      }
      if (b.workerId) {
        const w = STAFF.find(x => x.id === b.workerId);
        if (w && w.id !== plan.workerId) {
          const old = STAFF.find(x => x.id === plan.workerId);
          changes.push('负责人：' + (old ? old.name : '未指派') + ' → ' + w.name);
          plan.workerId = w.id;
          plan.trade = w.trade;
        }
      }
      if (changes.length) {
        plan.trace.push({ t: now(), by: actor, note: changes.join('；') });
        plan.log.push({ t: now(), k: '修改', d: actor + ' 修改计划：' + changes.join('；') });
      }
      saveDB();
      return send(res, 200, { ok: true, plan: planView(plan) });
    }

    if (act === 'toggle') {
      plan.enabled = !plan.enabled;
      plan.log.push({ t: now(), k: plan.enabled ? '启用' : '停用', d: actor + (plan.enabled ? ' 启用计划' : ' 停用计划') });
      saveDB();
      return send(res, 200, { ok: true, plan: planView(plan) });
    }

    if (act === 'delete') {
      DB.plans = DB.plans.filter(x => x.id !== plan.id);
      saveDBNow();
      return send(res, 200, { ok: true, deleted: plan.id });
    }

    return send(res, 400, { ok: false, error: '未知操作' });
  }

  /* ---- 站内通知：派单 / 转派 / 巡检任务 / 即将到期 ---- */
  if (p === '/api/notices' && req.method === 'GET') {
    /* 只读自己的通知：user 参数不再采信，身份来自令牌 */
    const user = me.id;
    const list = DB.notices.filter(n => n.to === user).slice(0, 40);
    const unread = DB.notices.filter(n => n.to === user && !n.read).length;
    return send(res, 200, { ok: true, notices: list, unread: unread });
  }
  if (p === '/api/notices/read' && req.method === 'POST') {
    let b;
    try { b = JSON.parse((await readBody(req)) || '{}'); } catch (e) { b = {}; }
    const user = me.id;
    let n = 0;
    DB.notices.forEach(function (x) {
      if (x.to !== user || x.read) return;
      if (b.id && x.id !== b.id) return;
      x.read = true; n++;
    });
    saveDB();
    return send(res, 200, { ok: true, updated: n });
  }

  /* ---- AI 识别 ---- */
  if (p === '/api/recognize' && req.method === 'POST') {
    const t0 = now();
    try {
      const body = JSON.parse((await readBody(req)) || '{}');
      const desc = body.desc || '';
      const loc  = body.location || '';
      const hint = TYPES[body.type] ? body.type : null;
      if (!API_KEY) {
        const result = applyTypeHint(mockRecognize(desc, loc), hint);
        console.log('[识别] 演示模式 · ' + result.type + '/' + result.category + ' · ' + (now() - t0) + 'ms');
        return send(res, 200, {
          ok: true, mode: 'mock', model: 'mock', elapsed_ms: now() - t0, result,
          hint: '服务端未配置 AI_API_KEY，返回规则识别结果。配好 Key 重启即为真实识图。'
        });
      }
      const hasImg = !!(body.image && String(body.image).indexOf('data:image') === 0);
      if (!hasImg && !String(desc).trim()) {
        return send(res, 400, { ok: false, error: '请写一句说明，或附一张照片' });
      }
      if (!hasImg) console.log('[识别] 本次只有文字输入，不带图片调用');

      let out;
      try {
        out = await callModel(hasImg ? body.image : '', loc, desc);
      } catch (e) {
        /* 真实模型失败：默认回退规则识别，保证报修流程不中断 */
        if (!FALLBACK) throw e;
        const result = applyTypeHint(mockRecognize(desc, loc, String(e.message || e)), hint);
        console.warn('[回退] ' + (e.message || e) + ' → 改用规则识别');
        return send(res, 200, {
          ok: true, mode: 'mock', model: 'mock', provider: PROVIDER,
          fallback: true, ai_error: String(e.message || e).slice(0, 200),
          elapsed_ms: now() - t0, result,
          hint: String(e.message || e)
        });
      }

      out.result = applyTypeHint(out.result, hint);
      console.log('[识别] ' + PROVIDER + '/' + MODEL + ' · ' + out.result.type + '/' + out.result.category + ' · conf=' + out.result.confidence +
        ' · ' + (now() - t0) + 'ms' + (out.usage ? ' · ' + (out.usage.total_tokens || '?') + ' tokens' : '') +
        (out.cached ? ' · 命中缓存' : ''));
      return send(res, 200, {
        ok: true, mode: 'live', provider: PROVIDER, model: MODEL, elapsed_ms: now() - t0,
        usage: out.usage, cached: out.cached, result: out.result, raw_content: out.raw_content
      });
    } catch (err) {
      /* 请求体超限：回 413，前端能拿到可读的中文提示（旧版是直接断连，只能看到 Failed to fetch） */
      if (err.status === 413) return send(res, 413, { ok: false, error: err.message });
      let msg = err.name === 'AbortError' ? ('模型响应超时（>' + TIMEOUT + 'ms）') : (err.message || String(err));
      if (/fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|socket hang up|getaddrinfo/i.test(msg)) {
        msg = '无法连接模型接口（' + BASE_URL + '），请检查网络或 AI_BASE_URL 配置';
      }
      console.error('[识别失败] ' + msg);
      return send(res, 502, { ok: false, error: msg, elapsed_ms: now() - t0 });
    }
  }

  /* ---- 提交报修（走人工审核池） ---- */
  if (p === '/api/tickets' && req.method === 'POST') {
    try {
      const b = JSON.parse((await readBody(req)) || '{}');
      /* 没登录也允许提交，但必须带游客标识，否则「我的反馈」就查不到自己的记录 */
      if (!me && !guestKey) {
        return send(res, 400, {
          ok: false,
          error: '浏览器没有开启本地存储，无法记录你的反馈。请关闭无痕模式后重试，或登录后提交'
        });
      }
      /* 平台面向教师：学生只能浏览公开墙和附议，不能提交 */
      if (me && me.role === 'student') {
        return send(res, 403, { ok: false, error: '本平台只面向教师提交反馈，学生可在公开墙浏览和附议' });
      }
      if (!me && String(b.role || '') !== 'teacher') {
        return send(res, 403, { ok: false, error: '本平台只面向教师提交反馈，学生可在公开墙浏览和附议' });
      }
      const r = b.result || {};
      const type = TYPES[r.type] ? r.type : (TYPES[b.type] ? b.type : 'repair');
      const mode = TYPES[type].mode;
      const cat = CATS[r.category] ? r.category : 'other';
      const imgPath = storeImage(b.image);
      const anonymous = !!b.anonymous;
      const visibility = b.visibility === 'private' ? 'private' : 'public';
      const deptHandler = mode === 'reply'
        ? DEPT_STAFF.find(x => x.dept === TYPES[type].dept && x.onDuty)
        : null;
      /* 已登录 → 身份来自令牌，可信；未登录 → 游客自填，标记未验证 */
      const guestName = String(b.guestName || '').trim().slice(0, 40) || '游客';
      const reporter = me ? me.id : guestName;
      const reporterRole = me
        ? (me.role === 'teacher' ? 'teacher' : 'staff')
        : 'teacher';
      const t = {
        id: newId(),
        type,
        dept: TYPES[type].dept,
        mode,
        title: String(r.title || '待人工补充的反馈').slice(0, 40),
        cat,
        pri: PRI_SET.indexOf(r.priority) >= 0 ? r.priority : (mode === 'reply' ? 'normal' : (cat === 'other' ? 'tbd' : 'normal')),
        conf: Number(r.confidence) || 0,
        safety: !!r.safety,
        needHuman: !!r.need_human,
        loc: String(b.location || '未提供位置').slice(0, 80),
        locRaw: String(b.location || '').slice(0, 80),
        rawDesc: String(b.desc || '').slice(0, 500) || '（无文字描述）',
        std: String(r.description || r.title || '').slice(0, 400),
        reporter,
        reporterRole,
        verified: !!me,
        guestKey: me ? null : guestKey,
        anonymous,
        visibility,
        image: imgPath,
        aiTags: Array.isArray(r.tags) ? r.tags.slice(0, 6) : [],
        aiReason: String(r.reason || '').slice(0, 200),
        aiMode: b.mode === 'live' ? 'live' : 'mock',
        status: 'pending',
        workerId: null, workerTrade: null, merged: 0,
        handlerId: deptHandler ? deptHandler.id : null,
        replies: [],
        supports: [],
        trace: [],
        log: [{ t: now(), k: '提交', d: '教师' +
          (anonymous ? '（匿名）' : '') + ' 提交' + TYPES[type].name }],
        finishNote: '',
        created: now()
      };
      /* 同位置同类 24 小时内已有工单 → 自动合并，不重复派单（仅派工线） */
      const dup = mode === 'dispatch' ? DB.tickets.find(x =>
        x.loc === t.loc && x.cat === t.cat && ['done','rejected','merged'].indexOf(x.status) < 0 &&
        now() - x.created < 24 * 3600 * 1000) : null;
      if (dup) {
        dup.merged = (dup.merged || 0) + 1;
        dup.log.push({ t: now(), k: '合并', d: '新增 1 人报修同位置同类故障，累计 ' + dup.merged + ' 人' });
        t.status = 'merged';
        t.mergedInto = dup.id;
        DB.tickets.unshift(t);
        saveDB();
        return send(res, 200, { ok: true, ticket: t, mergedInto: dup.id });
      }
      DB.tickets.unshift(t);
      saveDB();
      console.log('[反馈] 新建 ' + t.id + ' · ' + TYPES[type].name + ' · ' + (mode === 'reply' ? TYPES[type].dept : CATS[cat].name) + ' · ' + t.loc);
      if (deptHandler) {
        pushNotice(deptHandler.id, 'assigned', '有新的' + TYPES[type].name + '反馈待受理',
          '#' + t.id + ' ' + t.title + (t.loc && t.loc !== '未提供位置' ? ' · ' + t.loc : ''),
          { ticketId: t.id });
      }
      return send(res, 200, { ok: true, ticket: t, mergedInto: null });
    } catch (e) {
      return send(res, e.status === 413 ? 413 : 400, { ok: false, error: e.message || '提交失败' });
    }
  }

  /* ---- 我的反馈（游客）：按浏览器本地标识查自己的提交记录 ---- */
  if (p === '/api/tickets/mine' && req.method === 'GET') {
    if (!guestKey) return send(res, 200, { ok: true, tickets: [] });
    const list = DB.tickets.filter(t => t.guestKey === guestKey)
      .sort((a, b) => b.created - a.created);
    return send(res, 200, { ok: true, tickets: list.map(t => maskTicket(t, 'g:' + guestKey)) });
  }

  /* ---- 公开统计：只给汇总数字，不含任何个人信息 ---- */
  if (p === '/api/stats') {
    /* 巡检工单是系统按维保计划自动生成的，不计入师生反馈的统计口径 */
    const all = DB.tickets.filter(t => t.status !== 'merged' && t.kind !== 'inspect' && t.reporter !== 'system');
    const byType = {}, byStatus = {}, byDept = {};
    TYPE_SET.forEach(k => { byType[k] = 0; });
    all.forEach(t => {
      if (TYPES[t.type]) byType[t.type] = (byType[t.type] || 0) + 1;
      byStatus[t.status] = (byStatus[t.status] || 0) + 1;
      const d = t.dept || (TYPES[t.type] && TYPES[t.type].dept) || '其他';
      byDept[d] = (byDept[d] || 0) + 1;
    });
    /* 答复率：答复线里已答复/已关闭的比例 */
    const replyLine = all.filter(t => (t.mode || (TYPES[t.type] && TYPES[t.type].mode)) === 'reply');
    const replied = replyLine.filter(t => ['replied', 'closed'].indexOf(t.status) >= 0);
    /* 平均首次响应：提交到第一条答复（答复线）或提交到接单（派工线） */
    const spans = [];
    all.forEach(t => {
      const first = (t.replies && t.replies[0] && t.replies[0].t)
        || (t.log || []).find(l => l.k === '接单' || l.k === '已答复' || l.k === '答复并关闭');
      const at = first && (first.t || first.t === 0 ? first.t : null);
      if (at && at > t.created) spans.push(at - t.created);
    });
    const avgResp = spans.length ? Math.round(spans.reduce((a, b) => a + b, 0) / spans.length / 60000) : null;
    /* 近 7 天每日提交量 */
    const days = [];
    for (let i = 6; i >= 0; i--) {
      const d0 = new Date(); d0.setHours(0, 0, 0, 0);
      const start = d0.getTime() - i * 86400000, end = start + 86400000;
      days.push({
        d: new Date(start).toISOString().slice(5, 10),
        n: DB.tickets.filter(t => t.created >= start && t.created < end &&
          t.kind !== 'inspect' && t.reporter !== 'system').length
      });
    }
    const hot = all.slice().sort((a, b) => (b.supports || []).length - (a.supports || []).length)
      .filter(t => (t.supports || []).length > 0).slice(0, 5)
      .map(t => ({ id: t.id, title: t.title, type: t.type, supports: t.supports.length }));
    return send(res, 200, {
      ok: true,
      total: all.length,
      effective: all.length,
      open: all.filter(t => ['pending', 'assigned', 'accepted', 'repairing', 'processing'].indexOf(t.status) >= 0).length,
      closed: all.filter(t => ['done', 'closed', 'replied', 'rejected'].indexOf(t.status) >= 0).length,
      by_type: byType, by_status: byStatus, by_dept: byDept,
      reply_total: replyLine.length, reply_done: replied.length,
      reply_rate: replyLine.length ? Math.round(replied.length / replyLine.length * 100) : null,
      avg_response_min: avgResp,
      support_total: all.reduce((a, t) => a + (t.supports || []).length, 0),
      days, hot
    });
  }

  /* ---- 反馈列表：先按身份裁掉无权看的，再按条件筛 ---- */
  if (p === '/api/tickets' && req.method === 'GET') {
    const status = url.searchParams.get('status');
    const worker = url.searchParams.get('worker');
    const type = url.searchParams.get('type');
    const dept = url.searchParams.get('dept');
    let list = DB.tickets.filter(t => canSeeTicket(me, t));
    if (status) list = list.filter(t => status.split(',').indexOf(t.status) >= 0);
    if (worker) list = list.filter(t => t.workerId === worker || t.handlerId === worker);
    if (type) list = list.filter(t => t.type === type);
    if (dept) list = list.filter(t => t.dept === dept);
    list.sort((a, b) => b.created - a.created);
    return send(res, 200, { ok: true, tickets: list.map(t => maskTicket(t, me.id)) });
  }

  /* ---- 公开反馈墙：只返回公开的反馈，全部脱敏 ---- */
  if (p === '/api/feed' && req.method === 'GET') {
    const type = url.searchParams.get('type');
    const only = url.searchParams.get('status');
    /* 系统自动生成的巡检工单不属于师生反馈，不上公开墙 */
    let list = DB.tickets.filter(t => t.visibility !== 'private' && t.status !== 'merged' &&
      t.kind !== 'inspect' && t.reporter !== 'system');
    if (type && TYPES[type]) list = list.filter(t => t.type === type);
    if (only === 'replied') list = list.filter(t => ['replied', 'closed', 'done'].indexOf(t.status) >= 0);
    if (only === 'open') list = list.filter(t => ['pending', 'accepted', 'processing', 'assigned', 'repairing'].indexOf(t.status) >= 0);
    list.sort((a, b) => (b.supports || []).length - (a.supports || []).length || b.created - a.created);
    const summary = {};
    TYPE_SET.forEach(k => { summary[k] = DB.tickets.filter(t => t.type === k && t.visibility !== 'private').length; });
    return send(res, 200, {
      ok: true, types: TYPES, summary,
      items: list.slice(0, 100).map(t => feedView(t, me ? me.id : (guestKey ? 'g:' + guestKey : '')))
    });
  }

  /* ---- 附议「我也遇到」：同一个人重复点算取消 ---- */
  const msup = p.match(/^\/api\/tickets\/([\w-]+)\/support$/);
  if (msup && req.method === 'POST') {
    const t = DB.tickets.find(x => x.id === msup[1]);
    if (!t) return send(res, 404, { ok: false, error: '反馈不存在' });
    let b; try { b = JSON.parse((await readBody(req)) || '{}'); } catch (e) { b = {}; }
    /* 附议人身份：登录用户来自令牌，游客来自本地标识，都不能自称 */
    const u = me ? me.id : (guestKey ? 'g:' + guestKey : '');
    if (!u) return send(res, 400, { ok: false, error: '浏览器没有开启本地存储，无法记录附议' });
    if (t.visibility === 'private') return send(res, 400, { ok: false, error: '这条反馈仅提交人可见，不能附议' });
    /* 自己的不能附议：登录用户比学号，游客比设备标识 */
    const isOwn = me ? (t.reporter === me.id) : (!!t.guestKey && t.guestKey === guestKey);
    if (isOwn) return send(res, 400, { ok: false, error: '这是你自己提交的反馈' });
    t.supports = t.supports || [];
    const i = t.supports.indexOf(u);
    if (i >= 0) t.supports.splice(i, 1); else t.supports.push(u);
    saveDB();
    return send(res, 200, { ok: true, supported: i < 0, count: t.supports.length });
  }

  /* ---- 官方答复：答复线的核心产出 ---- */
  const mrep = p.match(/^\/api\/tickets\/([\w-]+)\/reply$/);
  if (mrep && req.method === 'POST') {
    const t = DB.tickets.find(x => x.id === mrep[1]);
    if (!t) return send(res, 404, { ok: false, error: '反馈不存在' });
    if ((t.mode || TYPES[t.type] && TYPES[t.type].mode) === 'dispatch') {
      return send(res, 400, { ok: false, error: '这条走派工流程，请用状态流转接口' });
    }
    if (!canReply(me, t)) {
      return send(res, 403, { ok: false, error: '只有归属部门（' + (t.dept || '校方') + '）的处理人可以答复' });
    }
    let b; try { b = JSON.parse((await readBody(req)) || '{}'); } catch (e) {
      return send(res, 400, { ok: false, error: '参数错误' });
    }
    const text = String(b.text || '').trim().slice(0, 1000);
    if (!text) return send(res, 400, { ok: false, error: '答复内容不能为空' });
    const actor = me.name || me.id;
    t.replies = t.replies || [];
    t.replies.push({ t: now(), by: t.dept || '校方', name: actor, text });
    const close = b.close === true;
    t.status = close ? 'closed' : 'replied';
    t.log.push({ t: now(), k: close ? '答复并关闭' : '已答复', d: actor + '：' + text.slice(0, 120) });
    saveDB();
    if (t.verified && t.reporter) {
      pushNotice(t.reporter, 'replied', '你的反馈有答复了',
        '#' + t.id + ' ' + t.title, { ticketId: t.id });
    }
    return send(res, 200, { ok: true, ticket: t });
  }

  /* ---- 单条工单更新：审核确认 / 派单 / 转派 / 状态流转 ---- */
  const mt = p.match(/^\/api\/tickets\/([\w-]+)$/);
  if (mt && req.method === 'POST') {
    const t = DB.tickets.find(x => x.id === mt[1]);
    if (!t) return send(res, 404, { ok: false, error: '工单不存在' });
    let b;
    try { b = JSON.parse((await readBody(req)) || '{}'); } catch (e) { return send(res, 400, { ok:false, error:'参数错误' }); }
    const action = b.action;
    const actor = me.name || me.id;

    /* 操作权限：审核类只给后勤；维修状态只给被指派的校工 */
    if (action === 'review' || action === 'reject' || action === 'reassign') {
      if (!isAdmin(me)) return send(res, 403, { ok: false, error: '只有后勤审核可以执行这个操作' });
    } else if (action === 'transfer-dept') {
      if (!me || (me.role !== 'dept' && me.role !== 'admin')) {
        return send(res, 403, { ok: false, error: '只有部门处理人或后勤审核可以转交部门' });
      }
    } else if (action === 'status') {
      if (!canOperate(me, t)) return send(res, 403, { ok: false, error: '只有被指派到这条工单的校工可以更新状态' });
    } else {
      return send(res, 400, { ok: false, error: '未知操作' });
    }

    if (action === 'review') {
      /* 后勤审核：改类别/优先级/描述，确认或直接派单 */
      const changes = [];
      const newCat = CATS[b.cat] ? b.cat : t.cat;
      const newPri = PRI_SET.indexOf(b.pri) >= 0 ? b.pri : t.pri;
      const newStd = b.std != null ? String(b.std).slice(0, 400) : t.std;
      if (newCat !== t.cat) changes.push('类别：' + CATS[t.cat].name + ' → ' + CATS[newCat].name);
      if (newPri !== t.pri) changes.push('优先级：' + t.pri + ' → ' + newPri);
      if (newStd !== t.std) changes.push('描述：人工改写');
      t.cat = newCat; t.pri = newPri; t.std = newStd;
      if (b.title) t.title = String(b.title).slice(0, 40);
      if (changes.length) t.trace.push({ t: now(), by: actor, note: changes.join('；') });

      if (b.assign) {
        const w = STAFF.find(x => x.id === b.workerId) || pickWorker(newCat);
        if (!w) return send(res, 400, { ok: false, error: '没有可用校工' });
        t.workerId = w.id; t.workerTrade = w.trade; t.status = 'assigned';
        t.log.push({ t: now(), k: '审核', d: actor + ' 确认并派单给 ' + w.name + '（' + w.trade + '）' +
          (changes.length ? '，修改了 AI 建议（已留痕）' : '，直接采纳 AI 建议') });
        t.log.push({ t: now(), k: '已派单', d: '已推送到 ' + w.name + ' 的校工端' });
        /* 主动通知校工：不用自己刷页面等活儿 */
        pushNotice(w.id, 'assigned', '有新工单派给你',
          '#' + t.id + ' ' + t.title + ' · ' + t.loc + '（' + (t.pri === 'urgent' ? '紧急' : t.pri === 'high' ? '高' : '普通') + '）',
          { ticketId: t.id });
      } else {
        t.log.push({ t: now(), k: '审核', d: actor + ' 已核对 AI 建议' + (changes.length ? '并作出修改' : '，未作修改') });
      }
      saveDB();
      return send(res, 200, { ok: true, ticket: t });
    }

    if (action === 'reject') {
      t.status = 'rejected';
      t.log.push({ t: now(), k: '驳回', d: actor + ' 驳回：' + String(b.reason || '未说明原因').slice(0, 100) });
      saveDB();
      return send(res, 200, { ok: true, ticket: t });
    }

    if (action === 'reassign') {
      /* 转派：校工发现派错工种，转给正确工种的人 */
      const w = STAFF.find(x => x.id === b.workerId);
      if (!w) return send(res, 400, { ok: false, error: '目标校工不存在' });
      const from = STAFF.find(x => x.id === t.workerId);
      const fromName = from ? from.name + '（' + from.trade + '）' : '未指派';
      const prevWorker = t.workerId;
      t.workerId = w.id; t.workerTrade = w.trade;
      t.cat = b.cat && CATS[b.cat] ? b.cat : t.cat;
      t.status = 'assigned';
      t.trace.push({ t: now(), by: actor, note: '转派：' + fromName + ' → ' + w.name + '（' + w.trade + '）' });
      t.log.push({ t: now(), k: '转派', d: actor + ' 将工单从 ' + fromName + ' 转派给 ' + w.name + '（' + w.trade + '）' +
        (b.reason ? '，原因：' + String(b.reason).slice(0, 80) : '') });
      /* 通知接手的人；原负责人不是自己的话也知会一声 */
      pushNotice(w.id, 'reassigned', '有一张工单转派给你',
        '#' + t.id + ' ' + t.title + ' · ' + t.loc + '（来自 ' + fromName + '）',
        { ticketId: t.id });
      if (prevWorker && prevWorker !== w.id) {
        pushNotice(prevWorker, 'reassigned', '工单已转派给其他工种',
          '#' + t.id + ' ' + t.title + ' 已转给 ' + w.name + '（' + w.trade + '）', { ticketId: t.id });
      }
      saveDB();
      return send(res, 200, { ok: true, ticket: t });
    }

    if (action === 'transfer-dept') {
      /* 部门转交：AI 分类或分派有误时，把反馈交给正确的部门 */
      const DEPT_TYPE = { '后勤维修': 'repair', '保卫处': 'safety', '食堂管理': 'canteen', '校办': 'suggestion' };
      const target = String(b.dept || '').trim();
      if (!DEPT_TYPE[target]) return send(res, 400, { ok: false, error: '目标部门不存在' });
      if (me.role === 'dept' && t.dept !== me.dept) {
        return send(res, 403, { ok: false, error: '只能转交本部门收到的反馈' });
      }
      const fromDept = t.dept || (TYPES[t.type] && TYPES[t.type].dept) || '未分派';
      if (fromDept === target) return send(res, 400, { ok: false, error: '这条反馈已经在 ' + target });
      const reason = String(b.reason || '').slice(0, 100);
      const nt = DEPT_TYPE[target];
      t.dept = target;
      t.type = nt;
      t.mode = TYPES[nt].mode;
      const h = DEPT_STAFF.find(x => x.dept === target && x.onDuty);
      t.handlerId = h ? h.id : null;
      if (t.mode === 'dispatch') {
        t.workerId = null; t.workerTrade = null;
        if (t.status !== 'pending') t.status = 'pending';
      } else if (['done', 'replied', 'closed', 'rejected', 'merged'].indexOf(t.status) >= 0) {
        t.status = 'pending';
      }
      t.log = t.log || [];
      t.log.push({ t: now(), k: '转交部门', d: actor + ' 将反馈从 ' + fromDept + ' 转交给 ' + target +
        (reason ? '，原因：' + reason : '') });
      t.trace = t.trace || [];
      t.trace.push({ t: now(), by: actor, note: '转交部门：' + fromDept + ' → ' + target +
        (reason ? '（' + reason + '）' : '') });
      if (h) {
        pushNotice(h.id, 'assigned', '有反馈转交到本部门',
          '#' + t.id + ' ' + t.title + '（来自 ' + fromDept + '）', { ticketId: t.id });
      }
      saveDB();
      return send(res, 200, { ok: true, ticket: t });
    }

    if (action === 'status') {
      const to = b.to;
      const allow = ['accepted', 'repairing', 'verifying', 'done', 'returned', 'processing', 'replied', 'closed'];
      if (allow.indexOf(to) < 0) return send(res, 400, { ok: false, error: '非法状态' });
      t.status = to;
      if (to === 'verifying' || to === 'done') t.finishNote = String(b.note || '').slice(0, 300);
      const STN = { accepted:'接单', repairing:'维修中', verifying:'待验收', done:'已完成',
                    returned:'已退回', processing:'处理中', replied:'已答复', closed:'已关闭' };
      t.log.push({ t: now(), k: STN[to], d: actor + ' ' + (b.note ? String(b.note).slice(0, 200) : STN[to]) });

      /* 报修人要知道进展：待验收 / 已完成都通知一声 */
      if ((to === 'verifying' || to === 'done') && t.verified && t.reporter) {
        pushNotice(t.reporter, to === 'done' ? 'done' : 'verifying',
          to === 'done' ? '你的报修已完成' : '你的报修已维修，待你验收',
          '#' + t.id + ' ' + t.title + ' · ' + t.loc + (t.finishNote ? '（' + t.finishNote + '）' : ''),
          { ticketId: t.id });
      }

      /* 巡检工单完工 → 对应维保计划自动顺延到下一个周期 */
      if (to === 'done' && t.kind === 'inspect' && t.planId) {
        const plan = DB.plans.find(x => x.id === t.planId);
        if (plan) {
          const t0 = now();
          plan.lastDoneAt = t0;
          plan.nextDueAt = t0 + plan.cycleDays * DAY;
          plan.soonNoticedFor = null;
          plan.log.push({ t: t0, k: '完成', d: actor + ' 完成巡检工单 #' + t.id + '，下次到期 ' + fmtDate(plan.nextDueAt) });
        }
      }
      saveDB();
      return send(res, 200, { ok: true, ticket: t });
    }

    return send(res, 400, { ok: false, error: '未知操作' });
  }

  /* ---- 上传的反馈照片 ----
     匿名反馈的照片只给提交人本人看：其他人即便知道文件名也拿不到，
     这样「匿名」才是真的匿名，而不是把姓名藏起来、照片还挂在公网。 */
  if (p.indexOf('/uploads/') === 0) {
    const base = path.basename(p);
    const owner = DB.tickets.find(t => t.image === '/uploads/' + base);
    if (owner && owner.anonymous) {
      const k = url.searchParams.get('k') || '';
      const isOwner = (me && me.id === owner.reporter) || (k && owner.guestKey && k === owner.guestKey);
      if (!isOwner) { res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('403 该照片仅提交人可见'); }
    }
    const f = path.join(UPLOAD_DIR, base);
    return fs.readFile(f, (err, data) => {
      if (err) { res.writeHead(404); return res.end('404'); }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(f).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'max-age=86400' });
      res.end(data);
    });
  }

  /* ---- 静态文件 ---- */
  let sp = p === '/' ? '/index.html' : p;
  const file = path.join(__dirname, sp);
  if (!file.startsWith(__dirname)) { res.writeHead(403); return res.end('forbidden'); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('404 未找到 ' + sp); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' });
    res.end(data);
  });
}

/* -------------------------------------------------------------------------
 *  六、服务启动
 *  每个 /api 请求打一行日志：请求到底有没有到后端、后端回了什么状态码，
 *  一眼就能看清。出现 "Failed to fetch" 时先看终端有没有这一行。
 * ---------------------------------------------------------------------- */
const server = http.createServer((req, res) => {
  const t0 = Date.now();
  res.on('finish', () => {
    let p = req.url;
    try { p = new URL(req.url, 'http://x').pathname; } catch (e) {}
    if (p.indexOf('/api/') === 0) {
      console.log('[HTTP] ' + req.method + ' ' + p + ' → ' + res.statusCode + ' · ' + (Date.now() - t0) + 'ms');
    }
  });

  handleRequest(req, res).catch(e => {
    console.error('[HTTP] 处理失败 ' + req.method + ' ' + req.url + ' → ' + (e && e.stack || e));
    if (res.headersSent) { try { res.end(); } catch (_) {} return; }
    const code = (e && e.status) || 500;
    send(res, code, { ok: false, error: (e && e.message) || '服务端异常' });
  });
});

/* 识别大图要等模型，默认 5 分钟太宽松、默认 0 又可能掐断上传，这里显式设置 */
server.requestTimeout = 180000;   // 收完整个请求体最多 3 分钟
server.headersTimeout = 60000;
server.keepAliveTimeout = 65000;  // 必须小于 headersTimeout，否则 Node 会告警

server.on('error', e => {
  if (e.code === 'EADDRINUSE') {
    console.error('');
    console.error('  启动失败：端口 ' + PORT + ' 已被占用。');
    console.error('  通常是上一次的 node server.js 还在后台跑。三种处理办法：');
    console.error('    1) 直接打开 http://127.0.0.1:' + PORT + ' —— 如果页面能开，说明服务本来就在跑，不用重启');
    console.error('    2) 换端口：set PORT=8788 && node server.js');
    console.error('    3) 结束占用进程（Windows）：');
    console.error('         netstat -ano | findstr :' + PORT);
    console.error('         taskkill /PID <上面查到的PID> /F');
    console.error('');
    process.exit(1);
  }
  console.error('服务启动失败：' + (e && e.stack || e));
  process.exit(1);
});

loadDB();

/* 启动即扫描一次到期计划，之后每分钟检查一次：
   到期的计划自动生成巡检工单，3 天内到期的提前提醒负责人 */
try { generateInspectTickets(); remindSoonPlans(); } catch (e) { console.error('[巡检] 首次扫描失败：' + e.message); }
setInterval(function () {
  try { generateInspectTickets(); remindSoonPlans(); } catch (e) { console.error('[巡检] 扫描失败：' + e.message); }
}, 60000);

server.listen(PORT, HOST, () => {
  const lh = (HOST === '127.0.0.1' || HOST === '0.0.0.0') ? 'localhost' : HOST;
  console.log('');
  console.log('  校园报修 · 网站已启动');
  console.log('  ─────────────────────────────────────────────');
  console.log('  本机访问   http://' + lh + ':' + PORT);
  if (HOST === '0.0.0.0') {
    console.log('  手机访问   同一 Wi-Fi 下用 电脑局域网IP:' + PORT + ' 打开');
  }
  console.log('  识别模式   ' + (API_KEY ? '真实模型（' + PROVIDER + ' / ' + MODEL + (KEY_NAME ? ' · 密钥 ' + KEY_NAME : '') + '）'
                                                    : '演示模式（未配置 AI_API_KEY）'));
  console.log('  接口地址   ' + BASE_URL + '/chat/completions');
  console.log('  图片输入   ' + (VISION ? '开启（支持拍照识图）' : '关闭（仅用文字描述）') +
              ' · JSON 模式 ' + (JSON_MODE ? '开启' : '关闭') + ' · 失败回退 ' + (FALLBACK ? '开启' : '关闭'));
  console.log('  数据文件   ' + DB_FILE + '（当前 ' + DB.tickets.length + ' 条工单 / ' + DB.plans.length + ' 条维保计划）');
  console.log('');
  if (!API_KEY) {
    console.log('  接真实识图：');
    console.log('    1. 打开 https://platform.deepseek.com/api_keys 创建 API Key');
    console.log('    2. 写进同目录的 .env（推荐）：');
    console.log('         AI_API_KEY=sk-xxxx');
    console.log('       或临时用环境变量（Git Bash）：');
    console.log('         AI_API_KEY=sk-xxxx node server.js');
    console.log('       Windows CMD：set AI_API_KEY=sk-xxxx && node server.js');
    console.log('       PowerShell： $env:AI_API_KEY="sk-xxxx"; node server.js');
    console.log('    默认模型 ' + MODEL + ' 支持图片输入，按量计费，需账户有余额。');
    console.log('');
  }
});

process.on('SIGINT', () => { saveDBNow(); process.exit(0); });
process.on('SIGTERM', () => { saveDBNow(); process.exit(0); });
