# -*- coding: utf-8 -*-
"""四类反馈全链路测试：识别 → 提交 → 匿名脱敏 → 公开墙 → 附议 → 答复"""
import json
import urllib.request
import urllib.error

B = 'http://127.0.0.1:8787'
op = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def get(path):
    return json.loads(op.open(B + path, timeout=15).read().decode())


def post(path, body):
    req = urllib.request.Request(
        B + path, data=json.dumps(body).encode(),
        headers={'Content-Type': 'application/json'})
    try:
        return json.loads(op.open(req, timeout=25).read().decode())
    except urllib.error.HTTPError as e:
        return json.loads(e.read().decode())


ok, bad = [], []


def chk(name, cond, extra=''):
    (ok if cond else bad).append(name)
    print(('  OK   ' if cond else ' FAIL  ') + name + (('  ' + str(extra)) if extra else ''))


print('--- 1. 四类识别（用户已选类型） ---')
cases = [
    ('repair', '厕所水管漏水，地上都是水'),
    ('safety', '走廊电线裸露在外面，很危险'),
    ('canteen', '食堂的菜里吃到头发，而且价格涨了'),
    ('suggestion', '图书馆三楼自习区没有插座，设计不合理'),
]
for hint, txt in cases:
    x = post('/api/recognize', {'desc': txt, 'location': '教学楼', 'type': hint})['result']
    chk('识别 ' + hint,
        x['type'] == hint and (x['mode'] == 'reply' or x['category'] != 'other'),
        'mode=%s dept=%s pri=%s' % (x['mode'], x['dept'], x['priority']))

print('--- 2. 不给提示时自动判断 ---')
x = post('/api/recognize', {'desc': '食堂的饭里有虫', 'location': '食堂2层'})['result']
chk('自动判食堂', x['type'] == 'canteen', x['type_label'])
x = post('/api/recognize', {'desc': '三楼走廊栏杆松了，晃得厉害', 'location': '3号楼'})['result']
chk('自动判安全隐患', x['type'] == 'safety', x['type_label'])
x = post('/api/recognize', {'desc': '建议延长图书馆开放时间'})['result']
chk('自动判建议', x['type'] == 'suggestion', x['type_label'])

print('--- 3. 提交四类反馈 ---')
ids = {}
specs = [
    ('repair', '教室投影打不开', False, 'public', '20230001'),
    ('safety', '消防通道被杂物堵住', False, 'public', '20230001'),
    ('canteen', '菜里有头发', True, 'public', '20240001'),
    ('suggestion', '希望延长图书馆开放时间', True, 'private', '20240002'),
]
for hint, txt, anon, vis, user in specs:
    res = post('/api/recognize', {'desc': txt, 'type': hint})['result']
    r = post('/api/tickets', {
        'desc': txt, 'location': 'x', 'user': user, 'role': 'student',
        'type': hint, 'anonymous': anon, 'visibility': vis, 'result': res})
    t = r['ticket']
    ids[hint] = t['id']
    chk('提交 ' + hint, r['ok'] and t['type'] == hint,
        '#' + t['id'] + ' dept=' + t['dept'] + ' handler=' + str(t.get('handlerId')))

print('--- 4. 答复线自动派给部门 ---')
allt = {x['id']: x for x in get('/api/tickets')['tickets']}
chk('食堂单指派给食堂管理员', allt[ids['canteen']]['handlerId'] == 'C01')
chk('建议单指派给校办', allt[ids['suggestion']]['handlerId'] == 'O01')
chk('报修单不指派部门', allt[ids['repair']]['handlerId'] is None)

print('--- 5. 答复闭环 ---')
r = post('/api/tickets/' + ids['canteen'] + '/reply',
         {'text': '已核实，对相关窗口进行整改，欢迎继续监督', 'actor': '吴敏'})
chk('答复成功', r['ok'] and r['ticket']['status'] == 'replied' and len(r['ticket']['replies']) == 1)
r = post('/api/tickets/' + ids['suggestion'] + '/reply',
         {'text': '已排入下学期改造计划', 'actor': '何静', 'close': True})
chk('答复并关闭', r['ok'] and r['ticket']['status'] == 'closed')
r = post('/api/tickets/' + ids['repair'] + '/reply', {'text': '随便答', 'actor': 'ADM'})
chk('派工线拒绝答复接口', not r.get('ok'), r.get('error'))

print('--- 6. 匿名脱敏 ---')
lst = get('/api/tickets?viewer=S01')['tickets']
c = [x for x in lst if x['id'] == ids['canteen']][0]
chk('处理方看不到匿名提交人', c['reporter'] == '匿名同学', c['reporter'])
own = get('/api/tickets?user=20240001')['tickets']
chk('本人能看到自己', len(own) >= 1 and own[0]['reporter'] == '20240001')

print('--- 7. 公开墙 ---')
f = get('/api/feed')
chk('私密反馈不进公开墙', all(x['id'] != ids['suggestion'] for x in f['items']),
    '共 %d 条' % len(f['items']))
chk('公开墙全部脱敏', all(x['reporter'] in ('匿名同学', '同学', '教师') for x in f['items']))
chk('公开墙带答复内容', any(x['replies'] for x in f['items']))
ft = get('/api/feed?type=canteen')
chk('按类型筛选', all(x['type'] == 'canteen' for x in ft['items']))

print('--- 8. 附议 ---')
r = post('/api/tickets/' + ids['canteen'] + '/support', {'user': '20240009'})
chk('附议 +1', r['ok'] and r['supported'] and r['count'] == 1)
r = post('/api/tickets/' + ids['canteen'] + '/support', {'user': '20240009'})
chk('再点取消', r['ok'] and not r['supported'] and r['count'] == 0)
r = post('/api/tickets/' + ids['canteen'] + '/support', {'user': '20240001'})
chk('不能附议自己的', not r.get('ok'), r.get('error'))

print('--- 9. 派工线不回归 ---')
pend = [x for x in get('/api/tickets?status=pending')['tickets']
        if x.get('mode', 'dispatch') == 'dispatch']
if pend:
    t = pend[0]
    r = post('/api/tickets/' + t['id'], {'action': 'review', 'assign': True,
                                         'workerId': 'S01', 'actor': '孙淑华'})
    chk('报修仍可审核派单', r['ok'] and r['ticket']['status'] == 'assigned')

print()
print('通过 %d 项，失败 %d 项' % (len(ok), len(bad)))
if bad:
    print('失败：', bad)
