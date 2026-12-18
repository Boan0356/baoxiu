# -*- coding: utf-8 -*-
"""四类反馈全链路测试（带登录）：识别 → 提交 → 匿名脱敏 → 公开墙 → 附议 → 答复"""
import json
import urllib.request
import urllib.error
import sys

B = 'http://127.0.0.1:8787'
op = urllib.request.build_opener(urllib.request.ProxyHandler({}))
ok, bad = [], []


def call(path, body=None, tok=None, method=None):
    h = {'Content-Type': 'application/json'}
    if tok:
        h['Authorization'] = 'Bearer ' + tok
    m = method or ('POST' if body is not None else 'GET')
    d = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(B + path, data=d, headers=h, method=m)
    try:
        return json.loads(op.open(req, timeout=30).read().decode())
    except urllib.error.HTTPError as e:
        try:
            return json.loads(e.read().decode())
        except Exception:
            return {'ok': False, 'error': 'HTTP %d' % e.code}


def login(i, p, role='teacher'):
    j = call('/api/login', {'id': i, 'password': p, 'role': role})
    return j.get('token')


def chk(name, cond, extra=''):
    (ok if cond else bad).append(name)
    print(('  OK   ' if cond else ' FAIL  ') + name + (('  ' + str(extra)) if extra else ''))


S1 = login('20240003', 'abc123')
S2 = login('20240001', 'abc123')          # 食堂单的提交人（匿名）
S3 = login('20240002', 'abc123')
ADM = login('ADM', 'admin123', 'admin')
C01 = login('C01', '123456', 'dept')
O01 = login('O01', '123456', 'dept')
S01 = login('S01', '123456', 'staff')

print('--- 0. 登录 ---')
chk('学生令牌', bool(S1))
chk('后勤令牌', bool(ADM))
chk('食堂处理人令牌', bool(C01))

print('--- 1. 四类识别（用户已选类型） ---')
cases = [
    ('repair', '厕所水管漏水，地上都是水'),
    ('safety', '走廊电线裸露在外面，很危险'),
    ('canteen', '食堂的菜里吃到头发，而且价格涨了'),
    ('suggestion', '图书馆三楼自习区没有插座，设计不合理'),
]
for hint, txt in cases:
    x = call('/api/recognize', {'desc': txt, 'location': '教学楼', 'type': hint}, S1)['result']
    chk('识别 ' + hint,
        x['type'] == hint and (x['mode'] == 'reply' or x['category'] != 'other'),
        'mode=%s dept=%s pri=%s' % (x['mode'], x['dept'], x['priority']))

print('--- 2. 不给提示时自动判断 ---')
x = call('/api/recognize', {'desc': '食堂的饭里有虫', 'location': '食堂2层'}, S1)['result']
chk('自动判食堂', x['type'] == 'canteen', x['type_label'])
x = call('/api/recognize', {'desc': '三楼走廊栏杆松了，晃得厉害', 'location': '3号楼'}, S1)['result']
chk('自动判安全隐患', x['type'] == 'safety', x['type_label'])
x = call('/api/recognize', {'desc': '建议延长图书馆开放时间'}, S1)['result']
chk('自动判建议', x['type'] == 'suggestion', x['type_label'])

print('--- 3. 提交四类反馈 ---')
ids = {}
specs = [
    ('repair', '教室投影打不开', False, 'public', S1),
    ('safety', '消防通道被杂物堵住', False, 'public', S1),
    ('canteen', '菜里有头发', True, 'public', S2),
    ('suggestion', '希望延长图书馆开放时间', True, 'private', S3),
]
for hint, txt, anon, vis, tok in specs:
    res = call('/api/recognize', {'desc': txt, 'type': hint}, tok)['result']
    r = call('/api/tickets', {
        'desc': txt, 'location': 'x',
        'type': hint, 'anonymous': anon, 'visibility': vis, 'result': res}, tok)
    t = r.get('ticket') or {}
    ids[hint] = t.get('id')
    chk('提交 ' + hint, r.get('ok') and t.get('type') == hint,
        '#' + str(t.get('id')) + ' dept=' + str(t.get('dept')) + ' handler=' + str(t.get('handlerId')))

print('--- 4. 答复线自动派给部门 ---')
allt = {x['id']: x for x in call('/api/tickets', tok=ADM)['tickets']}
chk('食堂单指派给食堂管理员', allt[ids['canteen']]['handlerId'] == 'C01')
chk('建议单指派给校办', allt[ids['suggestion']]['handlerId'] == 'O01')
chk('报修单不指派部门', allt[ids['repair']]['handlerId'] is None)

print('--- 5. 答复闭环 ---')
r = call('/api/tickets/' + ids['canteen'] + '/reply',
         {'text': '已核实，对相关窗口进行整改，欢迎继续监督'}, C01)
chk('答复成功', r.get('ok') and r['ticket']['status'] == 'replied' and len(r['ticket']['replies']) == 1)
chk('答复署名来自账号', r['ticket']['replies'][0]['name'] == '吴敏', r['ticket']['replies'][0]['name'])
r = call('/api/tickets/' + ids['suggestion'] + '/reply',
         {'text': '已排入下学期改造计划', 'close': True}, O01)
chk('答复并关闭', r.get('ok') and r['ticket']['status'] == 'closed')
r = call('/api/tickets/' + ids['repair'] + '/reply', {'text': '随便答'}, ADM)
chk('派工线拒绝答复接口', not r.get('ok'), r.get('error'))

print('--- 6. 匿名脱敏 ---')
lst = call('/api/tickets', tok=S01)['tickets']
chk('处理方列表里没有匿名单', all(x['id'] != ids['canteen'] for x in lst))
lst2 = call('/api/tickets', tok=ADM)['tickets']
c = [x for x in lst2 if x['id'] == ids['canteen']][0]
chk('后勤看到的匿名单已脱敏', c['reporter'] == '匿名老师', c['reporter'])
own = call('/api/tickets', tok=S2)['tickets']
chk('本人能看到自己', len(own) >= 1 and own[0]['reporter'] == '20240001')

print('--- 7. 公开墙 ---')
f = call('/api/feed')
chk('私密反馈不进公开墙', all(x['id'] != ids['suggestion'] for x in f['items']),
    '共 %d 条' % len(f['items']))
chk('公开墙全部脱敏', all(x['reporter'] in ('匿名老师', '老师', '教师', '游客') for x in f['items']))
chk('公开墙带答复内容', any(x['replies'] for x in f['items']))
ft = call('/api/feed?type=canteen')
chk('按类型筛选', all(x['type'] == 'canteen' for x in ft['items']))
me = [x for x in call('/api/feed', tok=S2)['items'] if x['id'] == ids['canteen']]
chk('公开墙标记「我提交的」', bool(me) and me[0]['mine'] is True)

print('--- 8. 附议 ---')
r = call('/api/tickets/' + ids['canteen'] + '/support', {}, S3)
chk('附议 +1', r.get('ok') and r.get('supported') and r.get('count') == 1)
r = call('/api/tickets/' + ids['canteen'] + '/support', {}, S3)
chk('再点取消', r.get('ok') and not r.get('supported') and r.get('count') == 0)
r = call('/api/tickets/' + ids['canteen'] + '/support', {}, S2)
chk('不能附议自己的', not r.get('ok'), r.get('error'))

print('--- 9. 派工线不回归 ---')
res = call('/api/recognize', {'desc': '教室日光灯不亮了', 'location': '教学楼 201', 'type': 'repair'}, S1)['result']
nt = call('/api/tickets', {'desc': '教室日光灯不亮了', 'location': '教学楼 201', 'role': 'teacher',
                           'type': 'repair', 'visibility': 'public', 'result': res}, S1).get('ticket') or {}
chk('新报修停在待审核', nt.get('status') == 'pending', nt.get('status'))
r = call('/api/tickets/' + str(nt.get('id')), {'action': 'review', 'assign': True, 'workerId': 'S01'}, ADM)
chk('报修仍可审核派单', r.get('ok') and r['ticket']['status'] == 'assigned', r.get('error'))
r = call('/api/tickets/' + str(nt.get('id')), {'action': 'status', 'to': 'accepted'}, S01)
chk('校工仍可接单', r.get('ok'), r.get('error'))
r = call('/api/tickets/' + str(nt.get('id')), {'action': 'status', 'to': 'done'}, S01)
chk('校工仍可完工', r.get('ok'), r.get('error'))

print()
print('通过 %d 项，失败 %d 项' % (len(ok), len(bad)))
if bad:
    print('失败：', bad)
    sys.exit(1)
