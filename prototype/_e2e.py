# -*- coding: utf-8 -*-
"""端到端接口测试：绕过系统代理直连本地服务"""
import json, urllib.request, base64, sys, time

BASE = 'http://127.0.0.1:8787'
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))  # 不用代理

def call(path, body=None, method=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data, {'Content-Type': 'application/json'},
                                 method=method or ('POST' if data else 'GET'))
    try:
        return json.load(opener.open(req, timeout=30))
    except urllib.error.HTTPError as e:
        return json.loads(e.read().decode())

ok = 0; fail = []
def check(name, cond, detail=''):
    global ok
    if cond: ok += 1; print('  [OK]   ' + name + ('  ' + detail if detail else ''))
    else: fail.append(name); print('  [FAIL] ' + name + '  ' + detail)

print('=== 1. 基础接口 ===')
h = call('/api/health')
check('health', h.get('ok') and h.get('mode') in ('mock', 'live'),
      'mode=%s provider=%s model=%s fallback=%s' % (h.get('mode'), h.get('provider'), h.get('model'), h.get('fallback')))
m = call('/api/meta')
check('meta 校工名册', len(m.get('staff', [])) >= 7, '%d 人' % len(m.get('staff', [])))
check('meta 分类字典', len(m.get('cats', {})) == 8, '%d 类' % len(m.get('cats', {})))

print('\n=== 2. AI 识别（规则模式，验证硬规则兜底）===')
r = call('/api/recognize', {'desc': '厕所天花板漏水了，地上都是水', 'location': '3 号楼 2 层西侧卫生间'})
res = r.get('result', {})
check('漏水 → 水电 + 紧急', res.get('category') == 'water' and res.get('priority') == 'urgent',
      'cat=%s pri=%s safety=%s' % (res.get('category'), res.get('priority'), res.get('safety')))
r2 = call('/api/recognize', {'desc': '大屏打不开，上课要用', 'location': '教学南楼 305 教室'})
res2 = r2.get('result', {})
check('大屏 → 多媒体', res2.get('category') == 'media', 'cat=%s pri=%s' % (res2.get('category'), res2.get('priority')))
r3 = call('/api/recognize', {'desc': '这里坏了', 'location': '实验楼走廊'})
res3 = r3.get('result', {})
check('描述不清 → 待归类 + 转人工', res3.get('category') == 'other' and res3.get('need_human'),
      'cat=%s need_human=%s' % (res3.get('category'), res3.get('need_human')))

print('\n=== 3. 提交工单 ===')
JPG = bytes.fromhex('ffd8ffe000104a46494600010100000100010000ffdb004300' + 'ff' * 64 +
                    'c00011080001000101011100ffc4001f000001050101010101010000000000000000000102030405060708090a0b'
                    'ffda0008010100003f00d2cf20ffd9')
img = 'data:image/jpeg;base64,' + base64.b64encode(JPG).decode()
t1 = call('/api/tickets', {'user': '2023010245', 'role': 'student', 'location': '实验楼 1 层东走廊',
                           'desc': '走廊灯不亮，晚上很黑', 'image': img,
                           'result': {'category': 'water', 'confidence': 0.88, 'priority': 'high', 'safety': False,
                                      'need_human': False, 'title': '走廊灯具不亮',
                                      'description': '走廊顶灯不亮，夜间通行照明不足。', 'tags': ['灯具', '不亮'],
                                      'reason': '测试'}, 'mode': 'mock'})
tk = t1.get('ticket', {})
check('新建工单', tk.get('status') == 'pending', 'id=%s' % tk.get('id'))
check('图片落盘', bool(tk.get('image')), str(tk.get('image')))
tid = tk.get('id')

t2 = call('/api/tickets', {'user': '20240115', 'role': 'teacher', 'location': '实验楼 1 层东走廊',
                           'desc': '灯还是不亮', 'image': '',
                           'result': {'category': 'water', 'confidence': 0.9, 'priority': 'high', 'safety': False,
                                      'need_human': False, 'title': '走廊灯具不亮', 'description': '仍不亮。',
                                      'tags': ['灯具'], 'reason': 't'}, 'mode': 'mock'})
check('同位置同类自动合并', bool(t2.get('mergedInto')), '合并到 %s' % t2.get('mergedInto'))

print('\n=== 4. 审核派单（后勤）===')
rv = call('/api/tickets/' + tid, {'action': 'review', 'actor': '孙淑华',
                                  'cat': 'water', 'pri': 'urgent', 'std': '走廊顶灯整体不亮，需检查线路。',
                                  'title': '走廊顶灯不亮', 'assign': True, 'workerId': 'S01'})
t = rv.get('ticket', {})
check('审核 + 派单', t.get('status') == 'assigned' and t.get('workerId') == 'S01',
      '状态=%s 处理人=%s' % (t.get('status'), t.get('workerId')))
check('修改留痕', len(t.get('trace', [])) > 0, str(t.get('trace', [{}])[0].get('note', ''))[:40])

print('\n=== 5. 校工流转 ===')
for to, name in [('accepted', '接单'), ('repairing', '开始维修')]:
    rr = call('/api/tickets/' + tid, {'action': 'status', 'to': to, 'actor': '李建国'})
    check(name, rr.get('ticket', {}).get('status') == to, rr.get('ticket', {}).get('status', ''))

print('\n=== 6. 转派（派错工种 → 转给正确的人）===')
rs = call('/api/tickets/' + tid, {'action': 'reassign', 'actor': '李建国', 'workerId': 'S03',
                                  'reason': '不属于本工种，应由其他师傅处理', 'cat': 'media'})
t = rs.get('ticket', {})
check('转派成功', t.get('workerId') == 'S03' and t.get('status') == 'assigned',
      '新处理人=%s(%s) 状态=%s' % (t.get('workerId'), t.get('workerTrade'), t.get('status')))
_tn = [x.get('note') for x in t.get('trace', []) if x.get('note', '').startswith('转派')]
check('转派留痕', len(_tn) > 0, (_tn[0][:50] if _tn else ''))

print('\n=== 7. 新受理人完工 ===')
rf = call('/api/tickets/' + tid, {'action': 'status', 'to': 'verifying', 'actor': '陈志远',
                                  'note': '已更换 LED 驱动电源，测试正常'})
check('提交完工', rf.get('ticket', {}).get('status') == 'verifying', rf.get('ticket', {}).get('finishNote', ''))

print('\n=== 8. 驳回 ===')
pend = [x for x in call('/api/tickets').get('tickets', []) if x.get('status') == 'pending']
if pend:
    rj = call('/api/tickets/' + pend[0]['id'], {'action': 'reject', 'actor': '孙淑华', 'reason': '信息不足'})
    check('驳回工单', rj.get('ticket', {}).get('status') == 'rejected', pend[0]['id'])

print('\n=== 9. 筛选与统计 ===')
lst = call('/api/tickets?status=done')
check('按状态筛选', isinstance(lst.get('tickets'), list), '%d 条已完成' % len(lst.get('tickets', [])))
wl = call('/api/tickets?worker=S03')
check('按校工筛选', len(wl.get('tickets', [])) >= 1, '%d 条属于 S03' % len(wl.get('tickets', [])))

print('\n=== 10. 异常处理 ===')
bad = call('/api/tickets/999999', {'action': 'status', 'to': 'accepted'})
check('不存在的工单返回错误', not bad.get('ok'), bad.get('error', ''))
bad2 = call('/api/tickets/' + tid, {'action': 'status', 'to': 'unknown_state'})
check('非法状态被拒绝', not bad2.get('ok'), bad2.get('error', ''))
bad3 = call('/api/tickets/' + tid, {'action': 'reassign', 'workerId': 'NOPE'})
check('非法校工被拒绝', not bad3.get('ok'), bad3.get('error', ''))

print('\n' + ('全部通过：%d 项' % ok if not fail else '失败 %d 项：%s' % (len(fail), ', '.join(fail))))
sys.exit(0 if not fail else 1)
