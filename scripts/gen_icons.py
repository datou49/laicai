# -*- coding: utf-8 -*-
"""生成「来财」PWA 图标 PNG（纯标准库，无第三方依赖）。用法：python scripts/gen_icons.py"""
import math
import os
import struct
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "icons")


def clamp(v, a=0.0, b=1.0):
    return a if v < a else b if v > b else v


def cov(d):
    """距离（像素）-> 覆盖率，1px 羽化抗锯齿"""
    return clamp(0.5 - d, 0.0, 1.0)


def sd_round_rect(x, y, cx, cy, hw, hh, r):
    dx = abs(x - cx) - (hw - r)
    dy = abs(y - cy) - (hh - r)
    return math.hypot(max(dx, 0), max(dy, 0)) + min(max(dx, dy), 0) - r


def blend(px, color, alpha):
    if alpha <= 0:
        return px
    a = clamp(alpha)
    return tuple(px[i] * (1 - a) + color[i] * a for i in range(3))


def render(size, maskable=False):
    S = size / 512.0
    bg1 = (0xE0, 0x45, 0x4C)
    bg2 = (0xB8, 0x2A, 0x31)
    cream = (0xFB, 0xF3, 0xE2)
    gold = (0xC9, 0x96, 0x3C)
    red = (0xD9, 0x36, 0x3E)
    rows = []
    scale = 0.82 if maskable else 1.0
    for py in range(size):
        row = bytearray([0])  # filter type 0
        for px in range(size):
            x = (px + 0.5) / S
            y = (py + 0.5) / S
            # 背景
            if maskable:
                t = clamp((x + y) / 1024.0)
                bg = tuple(bg1[i] * (1 - t) + bg2[i] * t for i in range(3))
                c = bg
            else:
                d = sd_round_rect(x, y, 256, 256, 240, 240, 112)
                if d > 0.5:
                    row += bytes([0, 0, 0, 0])
                    continue
                t = clamp((x + y) / 1024.0)
                bg = tuple(bg1[i] * (1 - t) + bg2[i] * t for i in range(3))
                c = bg
            # 局部坐标（以中心为原点，按 scale 缩放）
            u = (x - 256) / scale + 256
            v = (y - 256) / scale + 256
            # 金币底
            dc = math.hypot(u - 256, v - 256) - 148
            c = blend(c, cream, cov(dc))
            # 金币描边环
            ring = abs(math.hypot(u - 256, v - 256) - 148) - 7
            c = blend(c, gold, cov(ring))
            # 三根柱子
            for (rx, ry, rw, rh, op) in [
                (178, 286, 34, 56, 0.55),
                (236, 250, 34, 92, 0.78),
                (294, 200, 34, 142, 1.0),
            ]:
                d = sd_round_rect(u, v, rx + rw / 2, ry + rh / 2, rw / 2, rh / 2, 8)
                cc = blend(c, red, op * cov(d))
                c = cc
            # 上升折线（线段胶囊）
            pts = [(184, 250), (250, 208), (290, 226), (336, 168)]
            for i in range(len(pts) - 1):
                ax, ay = pts[i]
                bx, by = pts[i + 1]
                vx, vy = bx - ax, by - ay
                L2 = vx * vx + vy * vy
                tt = clamp(((u - ax) * vx + (v - ay) * vy) / L2)
                d = math.hypot(u - (ax + tt * vx), v - (ay + tt * vy)) - 9
                c = blend(c, gold, cov(d))
            # 箭头
            for (ax, ay), (bx, by) in [((300, 164), (340, 162)), ((340, 162), (336, 202))]:
                vx, vy = bx - ax, by - ay
                L2 = vx * vx + vy * vy
                tt = clamp(((u - ax) * vx + (v - ay) * vy) / L2)
                d = math.hypot(u - (ax + tt * vx), v - (ay + tt * vy)) - 9
                c = blend(c, gold, cov(d))
            if maskable:
                row += bytes([int(clamp(c[0], 0, 255)), int(clamp(c[1], 0, 255)), int(clamp(c[2], 0, 255)), 255])
            else:
                d = sd_round_rect(x, y, 256, 256, 240, 240, 112)
                alpha = cov(d) * 255
                row += bytes([int(clamp(c[0], 0, 255)), int(clamp(c[1], 0, 255)), int(clamp(c[2], 0, 255)), int(alpha)])
        rows.append(bytes(row))
    raw = b"".join(rows)

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")


def main():
    os.makedirs(OUT, exist_ok=True)
    jobs = [
        ("icon-192.png", 192, False),
        ("icon-512.png", 512, False),
        ("icon-maskable-512.png", 512, True),
    ]
    for name, size, maskable in jobs:
        data = render(size, maskable)
        with open(os.path.join(OUT, name), "wb") as f:
            f.write(data)
        print("wrote", name, len(data))


if __name__ == "__main__":
    main()
