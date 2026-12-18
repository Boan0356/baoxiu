# -*- coding: utf-8 -*-
"""重建演示数据：清掉测试期产生的垃圾工单，生成一份内容真实的演示库。
用法：先停服务，再 python _seed_demo.py，然后 node server.js
原库会自动备份到 data/db.backup-<时间>.json
"""
import io, json, os, random, shutil, time

random.seed(20261211)
HERE = os.path.dirname(os.path.abspath(__file__))
DB = os.path.join(HERE, 'data', 'db.json')

if not os.path.isdir(os.path.dirname(DB)):
    os.makedirs(os.path.dirname(DB))

if os.path.exists(DB):
    db = json.load(io.open(DB, encoding='utf-8'))
    ts = time.strftime('%Y%m%d-%H%M%S')
    bak = os.path.join(HERE, 'data', 'db.backup-%s.json' % ts)
    shutil.copyfile(DB, bak)
    print('已备份原库 →', os.path.basename(bak))
    print('原工单 %d 条，即将替换' % len(db.get('tickets', [])))
else:
    # 全新克隆时 data/db.json 尚未生成（该目录不入库），直接建一份空库
    db = {}
    print('未发现 data/db.json（全新克隆），将直接生成演示库')

NOW = int(time.time() * 1000)
H = 3600 * 1000
D = 24 * H

CATS = {
    'water': '水工', 'furniture': '木工', 'media': '电教', 'door': '五金工',
    'network': '网络工', 'env': '保洁/杂工', 'hardware': '维修工', 'other': '维修工'
}
WORKERS = {'水工': 'S01', '木工': 'S02', '电教': 'S03', '网络工': 'S04',
           '五金工': 'S05', '保洁/杂工': 'S06', '维修工': 'S07'}
NAMES = {'S01': '李建国', 'S02': '王德明', 'S03': '陈志远', 'S04': '刘涛',
         'S05': '张文武', 'S06': '赵桂芳', 'S07': '周正'}
DEPT_HANDLER = {'食堂管理': 'C01', '保卫处': 'G01', '校办': 'O01'}
DEPT_NAME = {'食堂管理': '吴敏', '保卫处': '郑海', '校办': '何静'}

TYPE_META = {
    'repair':     {'name': '设施报修', 'mode': 'dispatch', 'dept': '后勤维修'},
    'safety':     {'name': '安全隐患', 'mode': 'dispatch', 'dept': '保卫处'},
    'canteen':    {'name': '食堂餐饮', 'mode': 'reply',    'dept': '食堂管理'},
    'suggestion': {'name': '意见建议', 'mode': 'reply',    'dept': '校办'},
}

STUDENTS = ['20230001', '20230002', '20230003', '20240001', '20240002', '20240003']

# (类型, 标题, 位置, 原话, 标准描述, 类别, 优先级, 状态, 几天前, 处理说明, 答复, 附议数)
DATA = [
    # ---------- 设施报修（派工线）----------
    ('repair', '教学楼 B 座三层男厕水龙头一直滴水', '教学楼 B 座 · 3 层男厕',
     '三楼男厕最里面那个水龙头关不严，一直在滴水，地上都湿了',
     '教学楼 B 座 3 层男厕最内侧水龙头无法完全关闭，持续滴水，地面已积水，存在滑倒风险。',
     'water', 'high', 'done', 18, '更换阀芯并做密封处理，已试水正常',
     '', 3),
    ('repair', '图书馆二层 12 号自习桌桌腿松动', '图书馆 · 2 层自习区',
     '12 号桌的右前腿一晃就响，写字的时候桌子跟着摇',
     '图书馆 2 层自习区 12 号桌右前桌腿固定件松动，使用时会晃动，影响书写。',
     'furniture', 'normal', 'done', 14, '加固桌腿连接件，已加装角铁固定',
     '', 1),
    ('repair', '实验楼 401 投影仪无法开机', '实验楼 · 401 教室',
     '投影仪按了电源没反应，指示灯也不亮，下节课要用',
     '实验楼 401 教室投影仪接通电源后无响应，指示灯不亮，疑似电源模块故障。',
     'media', 'high', 'repairing', 1, '', '', 2),
    ('repair', '宿舍 5 号楼 302 门锁卡住', '宿舍 5 号楼 · 302',
     '钥匙插进去能转一点，但推不开门，得用力撞一下才行',
     '宿舍 5 号楼 302 房门锁芯转动受阻，需外力才能开启，存在安全隐患。',
     'door', 'high', 'assigned', 0.4, '', '', 1),
    ('repair', '高一 (3) 班教室网络连不上', '教学楼 A 座 · 高一 (3) 班',
     '教室的无线网连上了但打不开网页，全班都是这样',
     '教学楼 A 座高一 (3) 班教室内无线网络可连接但无法访问外网，影响全班使用。',
     'network', 'normal', 'accepted', 0.7, '', '', 4),
    ('repair', '体育馆更衣室空调不制冷', '体育馆 · 1 层更衣室',
     '空调开着但是吹的是自然风，屋里还是很热',
     '体育馆 1 层更衣室空调运行但不制冷，出风温度与室温接近。',
     'env', 'normal', 'verifying', 3, '补充冷媒并清洗滤网，制冷已恢复，请验收', '', 1),
    ('repair', '文印室打印机连续卡纸', '行政楼 · 1 层文印室',
     '打印机打两三张就卡一次，纸抽出来都是皱的',
     '行政楼 1 层文印室打印机频繁卡纸，出纸褶皱，疑似进纸轮磨损。',
     'hardware', 'normal', 'pending', 0.15, '', '', 0),

    # ---------- 安全隐患（派工线，强制紧急）----------
    ('safety', '操场东北角护栏松动晃动明显', '操场 · 东北角',
     '操场东北角那段护栏用手一推就晃，螺丝好像掉了两个',
     '操场东北角护栏固定螺栓缺失，受外力时明显晃动，师生通行区域存在坠落风险。',
     'other', 'urgent', 'done', 9, '补齐膨胀螺栓并整体加固，已复检无晃动', '', 6),
    ('safety', '教学楼 A 座消防通道被杂物堆满', '教学楼 A 座 · 2 层东侧通道',
     '二楼东边消防通道堆了一堆旧桌椅，基本过不去人',
     '教学楼 A 座 2 层东侧消防通道被废弃桌椅占用，通行宽度不足，影响紧急疏散。',
     'other', 'urgent', 'done', 12, '杂物已全部清运，通道恢复畅通', '', 8),
    ('safety', '实验楼走廊有电线裸露在外', '实验楼 · 2 层走廊',
     '走廊顶上有一段线皮破了，铜丝露在外面，就在头顶',
     '实验楼 2 层走廊顶部线缆外皮破损，导体裸露，存在触电风险。',
     'other', 'urgent', 'repairing', 0.5, '', '', 5),
    ('safety', '食堂后门台阶破损容易绊倒', '食堂 · 后门',
     '后门那几级台阶边角碎了，晚上看不清容易绊倒',
     '食堂后门台阶边缘破损缺失，夜间照明不足时易造成绊倒伤害。',
     'other', 'high', 'pending', 0.2, '', '', 2),

    # ---------- 食堂餐饮（答复线）----------
    ('canteen', '二楼 7 号窗口菜里吃到头发', '食堂 · 2 层 7 号窗口',
     '今天中午打的土豆丝里有一根头发，已经跟窗口说了',
     '教师在食堂 2 层 7 号窗口购买的菜品中发现异物（头发），涉及食品加工卫生。',
     'other', 'high', 'replied', 5,
     '', '已调取当日监控并核查该窗口操作流程，确认是备餐时未按规定佩戴发帽。已对当班人员重新培训，本周起该窗口增加每日两次卫生抽查，欢迎继续监督。', 11),
    ('canteen', '早餐价格比上学期上涨', '食堂 · 1 层早餐窗口',
     '包子从 1.5 涨到 2 块，豆浆也涨了，分量没变',
     '教师反映食堂 1 层早餐窗口部分品类价格上调，分量未同步调整。',
     'other', 'normal', 'closed', 20,
     '', '经核实，因原材料成本上涨，自本学期起部分早餐品类调价 0.5 元，已在窗口公示价格表。同时增加 1 元基础套餐（粥 + 主食 + 小菜）供选择，已与提出反馈的老师当面沟通说明。', 7),
    ('canteen', '三楼餐具消毒柜有异味', '食堂 · 3 层',
     '拿餐具的时候闻到一股怪味，像是没烘干',
     '食堂 3 层餐具消毒柜取出的餐具存在异味，疑似烘干不彻底或滤网积垢。',
     'other', 'normal', 'replied', 8,
     '', '已对 3 层消毒柜做深度清洁并更换滤网，烘干温度上调至标准值。此后每日开餐前由值班经理检查并记录，本周抽查未再发现异味。', 4),
    ('canteen', '建议增加清淡少油的菜品', '食堂 · 全部楼层',
     '菜普遍偏油，想吃点清淡的，比如蒸菜、白灼的',
     '建议食堂增加清淡少油的菜品品类，满足不同饮食需求。',
     'other', 'normal', 'pending', 2, '', '', 9),

    # ---------- 意见建议（答复线）----------
    ('suggestion', '希望图书馆周末延长开放时间', '图书馆',
     '周末下午五点就闭馆了，高三想多待一会儿都没地方去',
     '建议图书馆周末延长开放时间至 21:00，方便教师备课与学生自习。',
     'other', 'normal', 'closed', 26,
     '', '经与图书馆协商，自下月起周六、周日开放时间延长至 20:30，其中 19:00 后集中在 1 层自习区，安排 1 名值班老师。试行一个月后根据实际使用人数再调整。', 15),
    ('suggestion', '建议教学楼每层增设直饮水机', '教学楼 A/B 座',
     '现在喝水要跑到一楼，课间来不及，能不能每层装一个',
     '建议在教学楼各楼层增设直饮水机，减少课间往返取水时间。',
     'other', 'normal', 'replied', 16,
     '', '已列入本学年设施改造计划：A 座 2、4 层与 B 座 3、5 层共 4 台直饮水机已完成采购，预计下月中旬安装调试。届时会提前在班级群通知停水时段。', 12),
    ('suggestion', '建议操场夜间照明提前半小时开启', '操场',
     '冬天五点半天就黑了，灯六点才开，跑步看不清',
     '建议根据季节调整操场照明开启时间，冬季提前至 17:30。',
     'other', 'normal', 'replied', 6,
     '', '已调整为光感控制：照度低于阈值自动开启，不再固定时间。本周已生效，如仍有照明不足的位置请继续反馈具体区域。', 5),
    ('suggestion', '建议错峰放学缓解门口拥堵', '学校正门',
     '放学的时候门口全是人，家长车也堵，走都走不动',
     '建议调整各年级放学时间形成错峰，缓解正门人流与车辆拥堵。',
     'other', 'normal', 'pending', 1, '', '', 3),
]

def iso(ms):
    return ms

tickets = []
seq = 20261200
for i, row in enumerate(DATA):
    (typ, title, loc, raw, std, cat, pri, status, days, finish, reply, sup) = row
    meta = TYPE_META[typ]
    created = NOW - int(days * D) - random.randint(0, 6) * H
    seq += random.randint(1, 3)
    tid = str(seq)
    trade = CATS.get(cat, '维修工')
    wid = WORKERS.get(trade) if meta['mode'] == 'dispatch' else None
    handler = DEPT_HANDLER.get(meta['dept']) if meta['mode'] == 'reply' else None
    anon = i in (1, 10, 15)          # 少数匿名，用来演示脱敏
    reporter = '2024%04d' % random.randint(1, 99) if not anon else '匿名老师'

    log = [{'t': created, 'k': '提交', 'd': ('教师' + ('（匿名）' if anon else '')) + ' 提交' + meta['name']}]
    if meta['mode'] == 'dispatch' and status not in ('pending',):
        log.append({'t': created + 40 * 60000, 'k': '审核派单',
                    'd': '孙淑华 确认类别并派给 ' + NAMES.get(wid, '')})
        log.append({'t': created + 90 * 60000, 'k': '接单', 'd': NAMES.get(wid, '') + ' 已接单'})
    if status in ('repairing', 'verifying', 'done'):
        log.append({'t': created + 4 * H, 'k': '维修中', 'd': NAMES.get(wid, '') + ' 开始处理'})
    if status in ('verifying', 'done'):
        log.append({'t': created + 20 * H, 'k': '待验收', 'd': NAMES.get(wid, '') + ' ' + (finish or '处理完成')})
    if status == 'done':
        log.append({'t': created + 26 * H, 'k': '已完成', 'd': '系统 验收通过'})
    if meta['mode'] == 'reply':
        log.append({'t': created + 30 * 60000, 'k': '受理', 'd': DEPT_NAME.get(meta['dept'], '') + ' 已受理'})
        if reply:
            log.append({'t': created + 18 * H, 'k': '已答复' if status == 'replied' else '答复并关闭',
                        'd': DEPT_NAME.get(meta['dept'], '') + '：' + reply[:40] + '…'})

    replies = []
    if reply:
        replies.append({'t': created + 18 * H, 'by': meta['dept'],
                        'name': DEPT_NAME.get(meta['dept'], '校方'), 'text': reply})

    tickets.append({
        'id': tid, 'type': typ, 'dept': meta['dept'], 'mode': meta['mode'],
        'title': title, 'cat': cat, 'pri': pri,
        'conf': round(random.uniform(0.86, 0.97), 2),
        'safety': typ == 'safety',
        'needHuman': typ == 'safety' or cat == 'other',
        'loc': loc, 'locRaw': loc, 'rawDesc': raw, 'std': std,
        'reporter': reporter, 'reporterRole': 'teacher',
        'verified': not anon, 'guestKey': None,
        'anonymous': anon, 'visibility': 'public',
        'image': None,
        'aiTags': {'repair': ['设施', '待维修'], 'safety': ['安全隐患', '紧急'],
                   'canteen': ['餐饮', '卫生'], 'suggestion': ['建议', '诉求']}[typ],
        'aiReason': '按描述判断为' + meta['name'] + '，归属' + meta['dept'],
        'aiMode': 'live',
        'status': status,
        'workerId': wid if status not in ('pending',) else None,
        'workerTrade': trade if status not in ('pending',) else None,
        'merged': 0,
        'handlerId': handler,
        'replies': replies,
        'supports': ['2024%04d' % (i * 7 + k + 1) for k in range(sup)],
        'trace': [],
        'log': log,
        'finishNote': finish,
        'created': created,
    })

db['tickets'] = tickets
db['notices'] = []
db['logs'] = []
db['seq'] = seq + 5
db['seqNotice'] = 0

io.open(DB, 'w', encoding='utf-8').write(json.dumps(db, ensure_ascii=False, indent=1))
print('已写入 %d 条演示反馈' % len(tickets))
from collections import Counter
print('类型分布', Counter(t['type'] for t in tickets))
print('状态分布', Counter(t['status'] for t in tickets))
