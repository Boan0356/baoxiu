# 校园报修 · 使用与配置说明

一个纯网页版的学校器材报修系统：学生/教师拍照 + 打字报修，AI 识别故障类型，
后勤审核确认后派给对应工种的校工，校工接单、维修、完工，派错了可以转派。

---

## 一、启动

只需要 Node.js 18 及以上版本，**不需要 npm install**。

```bash
node server.js
```

然后浏览器打开 <http://localhost:8787>。

默认只能本机访问。要让同一校园网内的手机打开：

```bash
# Windows CMD
set HOST=0.0.0.0 && node server.js

# PowerShell
$env:HOST="0.0.0.0"; node server.js

# Git Bash / macOS
HOST=0.0.0.0 node server.js
```

手机浏览器打开 `http://电脑局域网IP:8787`（电脑和手机要连同一个 WiFi）。
用 `ipconfig` 查电脑 IP，形如 `192.168.1.23`。

---

## 二、接入 AI 识图（默认 DeepSeek）

系统默认用 **DeepSeek 的 `deepseek-flash`**：同一个模型既能读文字也能读图片，
接口兼容 OpenAI 的 `chat/completions`，`base_url` 是 `https://api.deepseek.com`。
（`deepseek-v4-pro` 只支持纯文本，用它要把 `AI_VISION` 设成 0。）

### 1. 拿 Key 与充余额

1. 打开 <https://platform.deepseek.com/api_keys> 创建 Key（形如 `sk-xxxxxxxx`）
2. 充一点余额：<https://platform.deepseek.com/top_up>
   **余额为 0 时接口返回 `402 Insufficient Balance`**，识别会自动退回规则引擎并在界面上标注
3. 想确认 Key 状态，可以直接查两个只读接口：

```bash
curl --noproxy '*' https://api.deepseek.com/user/balance -H "Authorization: Bearer sk-xxx"
curl --noproxy '*' https://api.deepseek.com/models        -H "Authorization: Bearer sk-xxx"
```

### 2. 配置（推荐写进 .env，一次配好）

```bash
cp .env.example .env     # 然后把 AI_API_KEY 填上
node server.js
```

也可以临时用环境变量，命令行优先级高于 .env：

```bash
# Windows CMD
set AI_API_KEY=sk-xxxx && node server.js
# PowerShell
$env:AI_API_KEY="sk-xxxx"; node server.js
# Git Bash / macOS
AI_API_KEY=sk-xxxx node server.js
```

### 3. 怎么确认真的接上了

启动横幅会打印厂商、模型、接口地址、图片输入是否开启：

```
识别模式   真实模型（DeepSeek / deepseek-flash · 密钥 lbapi）
接口地址   https://api.deepseek.com/chat/completions
图片输入   开启（支持拍照识图） · JSON 模式 开启 · 失败回退 开启
```

浏览器打开 <http://127.0.0.1:8787/api/health> 也能看到同样信息
（`mode` 为 `live` 表示已配置 Key，`has_key`、`vision`、`json_mode`、`fallback` 是当前开关）。

识别成功时，报修页结果卡右上角会显示「DeepSeek · deepseek-flash」。

**一条命令自查**（充值前后都能跑，会打印余额、纯文本识别、带图识别三条结果）：

```bash
python _test_deepseek.py            # 全量自检
python _test_deepseek.py --balance   # 只查余额
```

### 4. 想换别家怎么办

只要厂商兼容 OpenAI 协议，改三行就行，代码不用动：

```bash
# DeepSeek（默认）
AI_BASE_URL=https://api.deepseek.com             AI_MODEL=deepseek-flash   AI_PROVIDER=DeepSeek
# 智谱 GLM-4.6V-Flash（免费，支持图片）
AI_BASE_URL=https://open.bigmodel.cn/api/paas/v4 AI_MODEL=glm-4.6v-flash   AI_PROVIDER=智谱GLM
# 阿里云百炼（新用户每模型 100 万 token，90 天有效）
AI_BASE_URL=https://dashscope.aliyuncs.com/compatible-mode/v1 AI_MODEL=qwen-vl-plus AI_PROVIDER=阿里云百炼
# 火山方舟豆包（AI_MODEL 填接入点 ID，不是模型名）
AI_BASE_URL=https://ark.cn-beijing.volces.com/api/v3 AI_MODEL=ep-2024xxxx  AI_PROVIDER=火山方舟
```

### 5. 模型挂了会怎样

两重兜底，报修流程不会断：

1. **没配 Key** → 直接走关键词规则识别
2. **配了 Key 但调用失败**（余额不足、Key 失效、超时、连不上）→ 自动回退规则识别，
   结果卡顶部用红条写明失败原因，右上角标注「模型失败 · 规则识别」

想让它失败时直接报错、不静默兜底，把 `AI_FALLBACK` 设成 0。

---

## 三、四种身份怎么登录

登录页选身份，输学号或工号即可。**当前演示环境没有真实学号库，任意 4 位以上数字
（或字母组合）都能登录**，系统按输入内容自动建账号。

| 身份 | 能做什么 | 建议输入 |
| --- | --- | --- |
| 学生 | 拍照报修、看自己的报修进度 | `2023010245` |
| 教师 | 同上 | `20240115` |
| 校工 | 接收工单、接单、完工、**转派给别的工种** | `S03`（电教）、`S01`（水工） |
| 后勤审核 | 核对 AI 建议、改分类、确认派单、驳回 | `ADM1` |

校工登录时如果工号不在花名册里，可以手动选工种，系统按选的工种给工单。

---

## 四、完整走一遍（建议按这个顺序演示）

1. **学生**登录 → 拍照或点示例照片 → 填位置 → 开始 AI 识别 → 提交
2. **登录页切换成「后勤审核」**（工号 `ADM1`）→ 审核派单 → 队列最上面就是刚提交的工单
   - 改类别、改紧急程度、改描述，右侧会实时显示「已修改 AI 的建议，会记入留痕」
   - 选师傅 → 「确认并派单」
3. **切换成「校工接单」**（工号填第 2 步派给的师傅，例如 `S01`）→ 我的工单里有这件
   - 接单 → 开始维修 → 完工（填维修说明）
   - 或者点「转派」，选另一个工种，这件就从自己列表消失、出现在对方列表里
4. **切换回「后勤审核」** → 全部工单 / 统计看板看全量数据和留痕记录

> 想演示「派错工种再转派」：故意把电教的活派给水工，然后用 `S01` 登录点转派给 `S03`。

---

## 五、数据和文件存在哪

```
data/
├── db.json          所有工单（重启不丢）
└── uploads/         报修人上传的照片
```

- 想清空重来：删掉 `data` 文件夹再启动，会重新灌入 6 条示例工单
- 想换校工名单：改 `server.js` 里的 `STAFF` 数组
- 想加故障类别：改 `server.js` 里的 `CATS` 对象（类别、对应工种、说明三样都要有）

---

## 六、内置的几条硬规则

这些写在服务端代码里，不依赖模型自觉：

1. **安全强制升级**：识别结果里出现漏水、漏电、玻璃碎裂、冒烟、积水等词，
   一律把优先级改成「紧急」并强制转人工，哪怕模型自己标的是「非安全」。
2. **低置信度转人工**：置信度低于 0.80 自动标记需人工复核。
3. **重复报修合并**：同一位置同类故障 24 小时内自动合并，累计报修人数，不重复派单。
4. **修改全程留痕**：后勤改了 AI 的类别/优先级/描述，和校工转派的记录，
   都写进工单的 `trace`，详情页能看到谁在什么时间改了什么。
5. **AI 只建议不决定**：报修人提交后工单一定停在「待审核」，必须经过后勤确认才会派单。

---

## 七、上线前还要补的

这个版本已经是完整可用的网站，但要真正在学校里跑起来，还需要：

- **真实的学号/工号库对接**：现在任意输入都能登录，接入学校统一认证后才算实名
- **HTTPS**：学校内网访问问题不大，一旦对外就必须上证书
- **数据库**：现在是 JSON 文件，几十到几百单没问题，量大了要换 SQLite / MySQL
- **消息推送**：现在不会发短信/微信通知，校工得自己登网站看。可以加企业微信应用消息或短信
- **照片合规**：如果照片可能拍到人脸，上线前要确定存储位置和保留期限

---

## 八、报错怎么查（`Failed to fetch` 之类）

页面已经把这类错误翻译成人话了，一般按提示操作即可。原理和排查路径见
`../docs/识别失败排查与修复方案.md`。三个最常用的自查动作：

| 现象 | 含义 | 怎么办 |
|---|---|---|
| 顶栏显示「后端断开」、识别按钮置灰 | 页面连不上后端 | 看终端里 `node server.js` 是否还开着；服务起来后 5 秒内自动恢复 |
| 地址栏是 `file://…` | 双击了 HTML 文件 | 必须用 `node server.js` 起服务，再打开 `http://127.0.0.1:8787` |
| 提示「图片太大了（上限 16MB）」 | 请求体超限（**413**，不是断线） | 重拍或截图后上传；正常手机照经前端压缩后约 200～800KB |

后端现在会为每个接口打一行日志，出问题时先看终端有没有这一行：

```
[HTTP] POST /api/recognize → 200 · 2770ms
[HTTP] POST /api/recognize → 413 · 180ms
```

- **有这一行** → 请求到了后端，问题在响应内容（看状态码）
- **没有这一行** → 请求根本没到（服务没起、端口/地址不对、被代理或安全软件拦了）

自检脚本：

```bash
python _e2e.py         # 后端 22 项接口回归
python _test_deepseek.py  # DeepSeek 余额 + 文本 + 图片三条链路
node _ui_test.js       # 前端 15 项（需先起服务，会用无头 Chrome）
```
