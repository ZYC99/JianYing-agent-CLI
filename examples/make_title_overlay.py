#!/usr/bin/env python3
"""生成 1080x1920 透明标题贴图（PNG），用 image 叠加代替 text 节点以绕开 -100707 static-layout。
依赖 Pillow；系统字体使用 macOS 的 Hiragino Sans GB（可按需替换）。
用法：python3 make_title_overlay.py [title] [subtitle] [out.png]
"""
import sys
from PIL import Image, ImageDraw, ImageFont, ImageFilter

W, H = 1080, 1920
title = sys.argv[1] if len(sys.argv) > 1 else '城市漫游'
sub = sys.argv[2] if len(sys.argv) > 2 else 'TRAVEL NOTES  ·  2026'
out = sys.argv[3] if len(sys.argv) > 3 else 'title-overlay.png'
font_path = '/System/Library/Fonts/Hiragino Sans GB.ttc'
f_title = ImageFont.truetype(font_path, 120)
f_sub = ImageFont.truetype(font_path, 42)

img = Image.new('RGBA', (W, H), (0, 0, 0, 0))
tmp = Image.new('RGBA', (W, H), (0, 0, 0, 0)); d = ImageDraw.Draw(tmp)
tb = d.textbbox((0, 0), title, font=f_title); tw, th = tb[2] - tb[0], tb[3] - tb[1]
sb = d.textbbox((0, 0), sub, font=f_sub); sw, sh = sb[2] - sb[0], sb[3] - sb[1]
x = (W - tw) // 2 - tb[0]; y = 1330 - tb[1]
sx = (W - sw) // 2 - sb[0]; sy = 1330 + th + 50 - sb[1]
shadow = Image.new('RGBA', (W, H), (0, 0, 0, 0)); ds = ImageDraw.Draw(shadow)
ds.text((x + 6, y + 8), title, font=f_title, fill=(0, 0, 0, 200))
ds.text((sx + 4, sy + 5), sub, font=f_sub, fill=(0, 0, 0, 190))
img = Image.alpha_composite(img, shadow.filter(ImageFilter.GaussianBlur(10)))
d = ImageDraw.Draw(img)
d.text((x, y), title, font=f_title, fill=(255, 214, 92, 255))
d.text((sx, sy), sub, font=f_sub, fill=(255, 255, 255, 235))
line_w = 220; lx = (W - line_w) // 2; ly = 1330 + th + 28
d.rounded_rectangle([lx, ly, lx + line_w, ly + 6], radius=3, fill=(255, 214, 92, 235))
img.save(out)
print('saved', out, img.size, img.mode)
