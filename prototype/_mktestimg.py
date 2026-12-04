#!/usr/bin/env python3
"""零依赖生成测试用 PNG 图片（手写 PNG 编码器，只用标准库 zlib/struct）。
用来验证 AI 识别链路，不依赖 Pillow。
"""
import zlib, struct, math, os


def png_write(path, w, h, get_pixel):
    """get_pixel(x, y) -> (r, g, b)"""
    raw = bytearray()
    for y in range(h):
        raw.append(0)                      # filter type 0 (None)
        for x in range(w):
            raw.extend(get_pixel(x, y))
    comp = zlib.compress(bytes(raw), 9)

    def chunk(tag, data):
        c = struct.pack('>I', len(data)) + tag + data
        c += struct.pack('>I', zlib.crc32(tag + data) & 0xffffffff)
        return c

    ihdr = struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)   # 8bit, color type 2 (RGB)
    with open(path, 'wb') as f:
        f.write(b'\x89PNG\r\n\x1a\n')
        f.write(chunk(b'IHDR', ihdr))
        f.write(chunk(b'IDAT', comp))
        f.write(chunk(b'IEND', b''))


def make_leaking_pipe(path, w=640, h=480):
    """画一个天花板漏水的管道：灰色瓷砖墙 + 横向金属管 + 下滴的水 + 地面积水"""
    def px(x, y):
        # 背景：浅色瓷砖墙，带砖缝
        base = 232
        if y % 80 == 0 or x % 80 == 0:
            base = 205
        # 天花板暗影（上 60px）
        if y < 60:
            base = 180 + (y // 6)
        r = g = b = base

        # 横向金属管道：y 在 90~150，贯穿画面
        if 90 <= y <= 150:
            # 圆柱高光渐变
            t = (y - 90) / 60.0
            shade = int(150 + 95 * math.sin(t * math.pi))
            r, g, b = shade, shade + 4, shade + 10
            # 管道两端的法兰盘
            if x in range(120, 145) or x in range(430, 455):
                r, g, b = 110, 112, 118
            # 锈斑
            if 200 < x < 260 and 100 < y < 140:
                r, g, b = 140, 100, 70

        # 管道中段裂口（暗色缺口）
        if 290 <= x <= 340 and 120 <= y <= 152:
            r, g, b = 60, 62, 66

        # 从裂口往下滴的水柱（半透明蓝）
        if 300 <= x <= 330 and 152 < y <= 300:
            wobble = 3 * math.sin(y / 14.0)
            if abs(x - 315 - wobble) < 13:
                r, g, b = 150, 200, 235

        # 地面（y > 380）
        if y > 380:
            r, g, b = 190, 186, 178
            # 地面积水：水洼
            dx, dy = (x - 320) / 190.0, (y - 425) / 45.0
            if dx * dx + dy * dy < 1.0:
                r, g, b = 145, 195, 232
                if dx * dx + dy * dy < 0.45:
                    r, g, b = 125, 180, 225

        # 水滴四溅的小白点
        for (sx, sy) in ((275, 350), (360, 362), (250, 372), (385, 340)):
            if abs(x - sx) < 5 and abs(y - sy) < 8:
                r, g, b = 210, 235, 250
        return (r, g, b)

    png_write(path, w, h, px)


def make_broken_desk(path, w=640, h=480):
    """画一张裂开的课桌桌面 + 歪斜的桌腿"""
    def px(x, y):
        r, g, b = 240, 238, 234                      # 教室白墙
        # 桌面（透视梯形，简化为大矩形）
        if 150 <= y <= 300 and 90 <= x <= 560:
            # 木纹
            grain = int(6 * math.sin(x / 9.0) * math.sin(y / 7.0))
            r, g, b = 196 + grain, 160 + grain, 110 + grain
            # 桌沿高光
            if y < 162:
                r, g, b = 214, 182, 136
            # 裂缝：一条锯齿状深色线，从左上裂到右下
            cx = 150 + (y - 150) * 1.55 + 12 * math.sin((y - 150) / 11.0)
            if abs(x - cx) < 4:
                r, g, b = 70, 52, 34
            # 裂缝两侧的起翘阴影
            if 4 <= abs(x - cx) < 9:
                r, g, b = 150, 120, 82
        # 桌腿（两条竖条）
        if 330 < y <= 430 and (150 <= x <= 172 or 470 <= x <= 492):
            r, g, b = 120, 118, 114
        # 地面
        if y > 430:
            r, g, b = 200, 198, 194
        return (r, g, b)

    png_write(path, w, h, px)


if __name__ == '__main__':
    out = os.path.join(os.path.dirname(os.path.abspath(__file__)), '_testimgs')
    os.makedirs(out, exist_ok=True)
    p1 = os.path.join(out, 'leaking_pipe.png')
    p2 = os.path.join(out, 'broken_desk.png')
    make_leaking_pipe(p1)
    make_broken_desk(p2)
    for p in (p1, p2):
        print('%s  %.1f KB' % (p, os.path.getsize(p) / 1024))
