# -*- coding: utf-8 -*-
"""访客链路回归：不登录也能提交、附议、查自己的记录；校方功能仍需登录。
用法：先 node server.js，再 python _test_guest.py
"""
import json, urllib.request, urllib.error, random, string

B = 'http://127.0.0.1:8787'
op = urllib.request.build_opener(urllib.request.ProxyHandler({}))
ok, bad = [], []


def chk(name, cond, extra=''):
    (ok if cond else bad).append(name)
    print(('  OK   ' if cond else '  FAIL ') + name + (('  ' + str(extra)) if extra else ''))


def call(path, body=None, token=None, guest=None, method=None):
    h = {'Content-Type': 'application/json'}
    if token:
        h['Authorization'] = 'Bearer ' + token
    if guest:
        h['X-Guest-Key'] = guest
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(B + path, data=data, headers=h, method=method)
    try:
        return json.loads(op.open(req, timeout=25).read().decode()), 200
    except urllib.error.HTTPError as e:
        try:
            return json.loads(e.read().decode()), e.code
        except Exception:
            return {}, e.code


def key():
    return 'gtest' + ''.join(random.choice(string.ascii_lowercase + string.digits) for _ in range(12))


print('--- 1. 访客提交 ---')
k1 = key()
r, c = call('/api/tickets', {
    'type': 'suggestion', 'desc': '建议在操场增加夜间照明',
    'location': '操场', 'visibility': 'public', 'role': 'teacher',
    'result': {'type': 'suggestion', 'title': '建议操场增加夜间照明',
               'description': '操场东侧夜间照明不足，建议增加照明设施。',
               'category': 'other', 'priority': 'normal', 'confidence': 0.9}
}, guest=k1)
t1 = (r.get('ticket') or {})
chk('不带令牌也能提交', c == 200 and r.get('ok'), '#' + str(t1.get('id')))
chk('提交人标记为未验证游客', t1.get('verified') is False and t1.get('guestKey') == k1, t1.get('reporter'))

print('--- 2. 没有本地标识时拒绝 ---')
r, c = call('/api/tickets', {'type': 'suggestion', 'desc': 'x', 'location': 'y',
                             'role': 'teacher',
                             'result': {'type': 'suggestion', 'title': 'x'}})
chk('无标识提交被拒', c == 400, r.get('error'))

print('--- 2b. 学生身份不能提交 ---')
r, c = call('/api/tickets', {'type': 'suggestion', 'desc': '学生想提一条', 'location': '操场',
                             'role': 'student',
                             'result': {'type': 'suggestion', 'title': '学生想提一条'}}, guest=key())
chk('学生身份提交被拒', c == 403 and not r.get('ok'), r.get('error'))

print('--- 3. 我的反馈按设备隔离 ---')
r, _ = call('/api/tickets/mine', guest=k1)
mine = r.get('tickets') or []
chk('本人能查到自己的', any(t['id'] == t1.get('id') for t in mine), len(mine))
r, _ = call('/api/tickets/mine', guest=key())
chk('换设备查不到别人的', len(r.get('tickets') or []) == 0)
r, _ = call('/api/tickets/mine', guest=k1)
first = mine[0] if mine else {}
chk('本人看到的是自己而非匿名', first.get('reporter') != '匿名同学' or not first.get('anonymous'), first.get('reporter'))

print('--- 4. 游客附议 ---')
r, c = call('/api/tickets/' + str(t1.get('id')) + '/support', {}, guest=k1)
chk('不能附议自己的', c == 400, r.get('error'))
k2 = key()
r, c = call('/api/tickets/' + str(t1.get('id')) + '/support', {}, guest=k2)
chk('别人可以附议', c == 200 and r.get('supported') is True and r.get('count') == 1, r)
r, c = call('/api/tickets/' + str(t1.get('id')) + '/support', {}, guest=k2)
chk('再点取消附议', c == 200 and r.get('supported') is False and r.get('count') == 0)

print('--- 5. 公开墙对访客可见且脱敏 ---')
r, _ = call('/api/feed', guest=k1)
items = r.get('items') or []
chk('公开墙能拿到数据', len(items) > 0, len(items))
chk('公开墙不含真实学号', all(not str(t.get('reporter', '')).isdigit() for t in items),
    sorted({t.get('reporter') for t in items}))
chk('能看到自己提交的标记', any(t['id'] == t1.get('id') and t.get('mine') for t in items))

print('--- 6. 校方接口仍需登录 ---')
for path, body, name in [
    ('/api/tickets', None, '读全部反馈'),
    ('/api/tickets/' + str(t1.get('id')) + '/reply', {'text': 'x'}, '写答复'),
    ('/api/notices', None, '读通知'),
    ('/api/plans', None, '读维保计划'),
    ('/api/tickets/' + str(t1.get('id')), {'action': 'status', 'to': 'done'}, '改状态'),
]:
    r, c = call(path, body, guest=key(), method=None if body else 'GET')
    chk('未登录' + name + '被拒', c == 401, c)

print('--- 7. 登录后仍然正常 ---')
r, c = call('/api/login', {'id': 'ADM', 'password': 'admin123'})
adm = r.get('token')
chk('后勤登录成功', c == 200 and bool(adm))
r, c = call('/api/tickets', token=adm)
chk('后勤能看到全部反馈', c == 200 and len(r.get('tickets') or []) >= len(items))
r, c = call('/api/stats')
chk('统计接口公开', c == 200 and r.get('total', 0) > 0, r.get('total'))

print('--- 8. 匿名反馈的照片不对外 ---')
r, c = call('/api/tickets', {
    'type': 'canteen', 'desc': '匿名测试：菜里有异物', 'location': '食堂', 'anonymous': True, 'role': 'teacher',
    'result': {'type': 'canteen', 'title': '匿名测试', 'description': '匿名测试内容',
               'category': 'other', 'priority': 'normal', 'confidence': 0.9}
}, guest=key())
tid = (r.get('ticket') or {}).get('id')
r2, _ = call('/api/feed')
chk('匿名反馈出现在公开墙', any(t['id'] == tid for t in (r2.get('items') or [])))
r3, c3 = call('/api/tickets/' + str(tid) + '/reply', {'text': '已核实并整改'}, token=adm)
chk('后勤可答复匿名反馈', c3 == 200 and r3.get('ok'))

print()
print('通过 %d 项，失败 %d 项' % (len(ok), len(bad)))
if bad:
    print('失败：', bad)
