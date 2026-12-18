# -*- coding: utf-8 -*-
"""鉴权与越权回归测试：验证「不能靠自称身份拿到别人的数据」"""
import json, urllib.request, urllib.error, sys

B = 'http://127.0.0.1:8787'
op = urllib.request.build_opener(urllib.request.ProxyHandler({}))
ok, bad = [], []


def call(p, body=None, tok=None, m='POST'):
    h = {'Content-Type': 'application/json'}
    if tok:
        h['Authorization'] = 'Bearer ' + tok
    d = json.dumps(body).encode() if body is not None else None
    r = urllib.request.Request(B + p, data=d, headers=h, method=m)
    try:
        return json.loads(op.open(r, timeout=25).read().decode()), 200
    except urllib.error.HTTPError as e:
        try:
            return json.loads(e.read().decode()), e.code
        except Exception:
            return {}, e.code


def chk(name, cond, extra=''):
    (ok if cond else bad).append(name)
    print(('  OK   ' if cond else ' FAIL  ') + name + (('  ' + str(extra)) if extra else ''))


def login(i, p, role='teacher'):
    j, c = call('/api/login', {'id': i, 'password': p, 'role': role})
    return j.get('token'), j.get('user') or {}


print('--- 1. 未登录一律拒绝 ---')
for p, m in [('/api/tickets', 'GET'), ('/api/notices', 'GET'), ('/api/plans', 'GET')]:
    j, c = call(p, m=m)
    chk('未登录 ' + p, c == 401, str(c))
j, c = call('/api/feed', m='GET')
chk('公开墙无需登录', c == 200 and 'items' in j)

print('--- 2. 伪造令牌无效 ---')
j, c = call('/api/tickets', tok='eyJpZCI6IkFETSJ9.fake', m='GET')
chk('伪造签名被拒', c == 401, str(c))

print('--- 3. 教师只看得到自己的 ---')
s1, u1 = login('20240001', 'abc123')
s2, u2 = login('20240002', 'abc123')
r1, _ = call('/api/tickets', {'desc': '教室灯坏了', 'location': 'A101', 'type': 'repair',
                              'result': {'type': 'repair', 'category': 'water', 'priority': 'normal',
                                         'title': '灯坏了', 'description': 'x', 'confidence': 0.9}}, s1)
t1 = r1.get('ticket') or {}
j, _ = call('/api/tickets', tok=s1, m='GET')
lst1 = j.get('tickets') or []
chk('教师1 看到自己的', any(x['id'] == t1.get('id') for x in lst1), len(lst1))
chk('教师1 看不到别人', all(x.get('reporter') == u1.get('id') for x in lst1))
j, _ = call('/api/tickets', tok=s2, m='GET')
lst2 = j.get('tickets') or []
chk('教师2 看不到教师1 的', all(x['id'] != t1.get('id') for x in lst2))
j, _ = call('/api/tickets?user=20240001', tok=s2, m='GET')
chk('URL 里写别人的工号无效', all(x['id'] != t1.get('id') for x in (j.get('tickets') or [])))

print('--- 4. 提交人不可伪造 ---')
r2, _ = call('/api/tickets', {'desc': '冒充别人', 'location': 'B1', 'type': 'suggestion',
                              'user': '20240002', 'role': 'teacher',
                              'result': {'type': 'suggestion', 'category': 'other', 'priority': 'normal',
                                         'title': 'x', 'description': 'x', 'confidence': 0.9}}, s1)
chk('提交人来自令牌而非请求体', (r2.get('ticket') or {}).get('reporter') == u1.get('id'),
    (r2.get('ticket') or {}).get('reporter'))

print('--- 5. 校工只看自己被派的 ---')
wk, uw = login('S01', '123456')
j, _ = call('/api/tickets', tok=wk, m='GET')
for x in (j.get('tickets') or []):
    chk('校工可见工单均与己相关 #' + str(x['id']), x.get('workerId') == uw.get('id') or x.get('reporter') == uw.get('id'),
        'workerId=' + str(x.get('workerId')))
    break
chk('校工看不到全部', len(j.get('tickets') or []) < len(lst1) + 3, len(j.get('tickets') or []))

print('--- 6. 答复权限 ---')
# 建一条食堂反馈，应自动派给 C01
rc, _ = call('/api/tickets', {'desc': '菜里有头发', 'location': '食堂2层', 'type': 'canteen',
                              'result': {'type': 'canteen', 'category': 'other', 'priority': 'normal',
                                         'title': '菜里有异物', 'description': 'x', 'confidence': 0.9}}, s1)
ct = rc.get('ticket') or {}
chk('食堂单归属食堂管理', ct.get('dept') == '食堂管理', ct.get('dept'))
dp, ud = login('C01', '123456')
j, c = call('/api/tickets/' + str(ct.get('id')) + '/reply', {'text': '已整改'}, dp)
chk('食堂处理人可以答复', c == 200 and j.get('ok'), str(c))
op_token, _ = login('O01', '123456')
j, c = call('/api/tickets/' + str(ct.get('id')) + '/reply', {'text': '越权答复'}, op_token)
chk('校办不能答复食堂的单', c == 403, str(c))
j, c = call('/api/tickets/' + str(ct.get('id')) + '/reply', {'text': '越权答复'}, s2)
chk('教师不能答复', c == 403, str(c))
j, c = call('/api/tickets/' + str(ct.get('id')) + '/reply', {'text': '后勤可以'}, login('ADM', 'admin123')[0])
chk('后勤可以答复', c == 200, str(c))

print('--- 7. 派工操作权限 ---')
ad, _ = login('ADM', 'admin123')
j, c = call('/api/tickets/' + str(t1.get('id')), {'action': 'review', 'assign': True, 'workerId': 'S02'}, ad)
chk('后勤可以审核派单', c == 200, str(c))
j, c = call('/api/tickets/' + str(t1.get('id')), {'action': 'review', 'assign': True}, s1)
chk('教师不能审核派单', c == 403, str(c))
j, c = call('/api/tickets/' + str(t1.get('id')), {'action': 'status', 'to': 'accepted'}, wk)
chk('非被派校工不能改状态', c == 403, str(c))
wk2, _ = login('S02', '123456')
j, c = call('/api/tickets/' + str(t1.get('id')), {'action': 'status', 'to': 'accepted'}, wk2)
chk('被派校工可以接单', c == 200, str(c))

print('--- 8. 附议身份 ---')
j, c = call('/api/tickets/' + str(ct.get('id')) + '/support', {'user': '20240001'}, s2)
chk('附议记在令牌身份上', c == 200, str(c))
j, _ = call('/api/feed', m='GET')
it = [x for x in (j.get('items') or []) if x['id'] == ct.get('id')]
chk('公开墙附议数 +1', bool(it) and it[0]['supports'] >= 1, it[0]['supports'] if it else 'not found')
chk('公开墙不露提交人', all(x['reporter'] in ('匿名老师', '老师', '教师', '游客') for x in (j.get('items') or [])))

print('--- 9. 通知只能读自己的 ---')
j, c = call('/api/notices?user=ADM', tok=s1, m='GET')
chk('不能读别人通知', c == 200 and all(n.get('to') == u1.get('id') for n in (j.get('notices') or [])))

print('--- 10. 维保计划隔离 ---')
j, _ = call('/api/plans', tok=s1, m='GET')
chk('学生看不到维保计划', (j.get('plans') or []) == [], len(j.get('plans') or []))
j, _ = call('/api/plans', tok=wk, m='GET')
chk('校工只看到自己的', all(x.get('workerId') == uw.get('id') for x in (j.get('plans') or [])))
j, c = call('/api/plans', {'title': '越权新建', 'cycleDays': 30}, wk)
chk('校工不能新建计划', c == 403, str(c))

print()
print('通过 %d 项，失败 %d 项' % (len(ok), len(bad)))
if bad:
    print('失败：', bad)
    sys.exit(1)
