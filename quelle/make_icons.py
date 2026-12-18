import sys
from PIL import Image, ImageDraw, ImageFont
font_path, out = sys.argv[1], sys.argv[2]
def icon(size, pad_frac, rounded):
    im = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    if rounded: d.rounded_rectangle([0, 0, size-1, size-1], radius=int(size*0.22), fill='#0d7680')
    else: d.rectangle([0, 0, size, size], fill='#0d7680')
    s = size*(1-2*pad_frac)
    # Blatt
    x0, y0 = size/2 - s*0.30, size/2 - s*0.38
    x1, y1 = size/2 + s*0.30, size/2 + s*0.38
    d.rounded_rectangle([x0, y0, x1, y1], radius=int(s*0.05), fill='#ffffff')
    for i in range(3):
        yy = y0 + s*(0.16 + i*0.12)
        d.rounded_rectangle([x0+s*0.09, yy, x1-s*0.09 - (s*0.15 if i==2 else 0), yy+s*0.045], radius=int(s*0.02), fill='#9fc9cd')
    # Blitz
    cx, cy = size/2 + s*0.02, y0 + s*0.58
    k = s*0.16
    pts = [(cx+0.15*k, cy-1.05*k), (cx-0.55*k, cy+0.15*k), (cx-0.02*k, cy+0.15*k), (cx-0.2*k, cy+1.05*k), (cx+0.55*k, cy-0.2*k), (cx+0.02*k, cy-0.2*k)]
    d.polygon(pts, fill='#990f3d')
    return im
icon(192, 0.10, True).save(out+'/icon-192.png')
icon(512, 0.10, True).save(out+'/icon-512.png')
icon(512, 0.20, False).save(out+'/icon-maskable-512.png')
a = icon(180, 0.12, False).convert('RGB'); a.save(out+'/apple-touch-icon.png')
