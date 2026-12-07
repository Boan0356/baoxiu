#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
DeepSeek 接入自检脚本（零依赖，只用标准库）

用法：
    python _test_deepseek.py            # 检查余额 + 纯文本识别 + 带图识别
    python _test_deepseek.py --balance  # 只查余额

它会读同目录 .env 里的 AI_API_KEY / AI_BASE_URL / AI_MODEL。
充值前后都能跑：余额为 0 时会看到 402，充完再跑就能看到真实识别结果。
"""
import base64
import json
import os
import sys
import time
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))   # 忽略系统代理


def load_env():
    cfg = {}
    path = os.path.join(HERE, '.env')
    if os.path.exists(path):
        for line in open(path, encoding='utf-8'):
            line = line.strip()
            if not line or line.startswith('#') or '=' not in line:
                continue
            k, v = line.split('=', 1)
            cfg[k.strip()] = v.strip().strip('"').strip("'")
    for k in ('AI_API_KEY', 'AI_BASE_URL', 'AI_MODEL', 'AI_PROVIDER',
              'AI_KEY_NAME', 'AI_TRACKING_ID', 'AI_VISION', 'AI_TIMEOUT_MS'):
        cfg[k] = os.environ.get(k, cfg.get(k, ''))
    cfg.setdefault('AI_BASE_URL', 'https://api.deepseek.com')
    cfg.setdefault('AI_MODEL', 'deepseek-flash')
    cfg.setdefault('AI_PROVIDER', 'DeepSeek')
    cfg['AI_BASE_URL'] = cfg['AI_BASE_URL'].rstrip('/')
    cfg['AI_TIMEOUT_MS'] = int(cfg.get('AI_TIMEOUT_MS') or 60000)
    return cfg


def call(url, cfg, body=None, timeout=30):
    data = json.dumps(body).encode() if body is not None else None
    headers = {'Content-Type': 'application/json',
               'Authorization': 'Bearer ' + cfg['AI_API_KEY']}
    if cfg.get('AI_TRACKING_ID'):
        headers['X-Tracking-Id'] = cfg['AI_TRACKING_ID']
    req = urllib.request.Request(url, data=data, headers=headers)
    t0 = time.time()
    try:
        r = OPENER.open(req, timeout=timeout)
        return r.status, r.read().decode(), time.time() - t0
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode(errors='replace'), time.time() - t0
    except Exception as e:
        return -1, '{}: {}'.format(type(e).__name__, e), time.time() - t0


def show(status, raw, cost):
    print('  HTTP {} · {:.2f}s'.format(status, cost))
    if status == 200:
        try:
            j = json.loads(raw)
            msg = j['choices'][0]['message']['content']
            print('  用量: ' + json.dumps(j.get('usage') or {}, ensure_ascii=False))
            print('  模型输出:\n' + '\n'.join('    ' + l for l in msg.strip().splitlines()[:20]))
            return True
        except Exception:
            print('  返回内容: ' + raw[:400])
            return False
    print('  错误原文: ' + raw.strip()[:400])
    if status == 402:
        print('  → 账户余额不足，去 https://platform.deepseek.com/top_up 充值后重试')
    elif status == 401:
        print('  → Key 无效，去 https://platform.deepseek.com/api_keys 重新创建')
    elif status == 400:
        print('  → 请求被拒，多为模型名或图片格式问题，看上面的 error.message')
    return False


def main():
    cfg = load_env()
    if not cfg['AI_API_KEY']:
        print('× .env 里没有 AI_API_KEY，先复制 .env.example 为 .env 并填写')
        return 2

    print('厂商   ' + cfg['AI_PROVIDER'] + ('（密钥 ' + cfg['AI_KEY_NAME'] + '）' if cfg.get('AI_KEY_NAME') else ''))
    print('模型   ' + cfg['AI_MODEL'])
    print('地址   ' + cfg['AI_BASE_URL'])
    print('Key    ' + cfg['AI_API_KEY'][:8] + '…' + cfg['AI_API_KEY'][-4:])
    print('')

    print('[1/3] 查余额  ' + cfg['AI_BASE_URL'] + '/user/balance')
    st, raw, cost = call(cfg['AI_BASE_URL'] + '/user/balance', cfg)
    print('  HTTP {} · {:.2f}s'.format(st, cost))
    try:
        j = json.loads(raw)
        print('  is_available = ' + str(j.get('is_available')))
        for b in j.get('balance_infos') or []:
            print('  余额 {} {}（赠送 {} / 充值 {}）'.format(
                b.get('currency'), b.get('total_balance'),
                b.get('granted_balance'), b.get('topped_up_balance')))
    except Exception:
        print('  返回: ' + raw[:300])

    if '--balance' in sys.argv:
        return 0

    print('\n[2/3] 纯文本识别')
    body = {
        'model': cfg['AI_MODEL'],
        'temperature': 0.1,
        'max_tokens': 400,
        'messages': [
            {'role': 'system', 'content': '你只输出 JSON，不要任何解释。'},
            {'role': 'user', 'content': '报修：301 教室天花板一直滴水，地上有积水。'
                                        '请输出 {"category":"","priority":"","title":"","description":""} 形式的 JSON。'}
        ],
        'response_format': {'type': 'json_object'},
    }
    st, raw, cost = call(cfg['AI_BASE_URL'] + '/chat/completions', cfg, body, cfg['AI_TIMEOUT_MS'])
    ok_text = show(st, raw, cost)

    print('\n[3/3] 带图片识别（贴到 user 消息的 image_url 块）')
    img = os.path.join(HERE, '_testimgs', 'leaking_pipe.png')
    if not os.path.exists(img):
        print('  跳过：找不到 ' + img)
        return 0 if ok_text else 1
    d = 'data:image/png;base64,' + base64.b64encode(open(img, 'rb').read()).decode()
    body = {
        'model': cfg['AI_MODEL'],
        'temperature': 0.1,
        'max_tokens': 800,
        'messages': [
            {'role': 'system', 'content': '你是报修分类引擎，只输出 JSON，不要任何解释。'},
            {'role': 'user', 'content': [
                {'type': 'text', 'text': '【报修位置】1 号楼 3 层 · 301 教室\n'
                                         '【报修人原话】天花板一直滴水\n'
                                         '请输出 JSON：{"category":"water|furniture|media|door|network|env|hardware|other",'
                                         '"confidence":0.0,"priority":"urgent|high|normal|tbd","safety":true,'
                                         '"title":"","description":"","tags":[],"reason":""}'},
                {'type': 'image_url', 'image_url': {'url': d}},
            ]}
        ],
        'response_format': {'type': 'json_object'},
    }
    st, raw, cost = call(cfg['AI_BASE_URL'] + '/chat/completions', cfg, body, cfg['AI_TIMEOUT_MS'])
    ok_img = show(st, raw, cost)

    print('')
    if ok_text and ok_img:
        print('✓ 两条链路都通了：文本 + 图片都能识别')
        print('  现在重启 node server.js，网站里的「AI 识别」就走真实模型了')
        return 0
    print('× 还没完全通，看上面的错误原文；网站仍可用（失败会自动回退规则识别）')
    return 1


if __name__ == '__main__':
    sys.exit(main())
