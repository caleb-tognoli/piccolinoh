"""Render the site's home-screen icons from the reference image.

usage: icons.py reference.png out_dir

Writes icon-192.png and icon-512.png (the full image), icon-maskable-512.png (the image shrunk
into the middle so Android's circle/squircle mask keeps the gloves, over a blurred enlargement of
itself so the edges stay green and grassy) and apple-touch-icon.png (180px, iPhone home screen).
"""
import os, sys
from PIL import Image, ImageDraw, ImageFilter

src, out_dir = sys.argv[1:3]
img = Image.open(src).convert("RGB")
side = min(img.size)
img = img.crop(((img.width - side) // 2, (img.height - side) // 2,
                (img.width + side) // 2, (img.height + side) // 2))

def save(im, size, name):
    im.resize((size, size), Image.LANCZOS).save(os.path.join(out_dir, name), optimize=True)

save(img, 192, "icon-192.png")
save(img, 512, "icon-512.png")
save(img, 180, "apple-touch-icon.png")

# Maskable: the safe zone is a circle of 40% radius. The arm tips sit about 42% out from the
# centre, so shrinking to 82% brings them to ~34%, with room to spare.
S, inner = 1024, int(1024 * 0.82)
# Background: each row's colour averaged from the image's side edges (sky above, grass below),
# so nothing of the figure ghosts around it.
strip = max(1, side // 12)
edges = Image.new("RGB", (strip * 2, side))
edges.paste(img.crop((0, 0, strip, side)), (0, 0))
edges.paste(img.crop((side - strip, 0, side, side)), (strip, 0))
bg = edges.resize((1, S), Image.BOX).resize((S, S), Image.NEAREST)
bg = bg.filter(ImageFilter.GaussianBlur(S * 0.02))
fg = img.resize((inner, inner), Image.LANCZOS)
feather = int(inner * 0.06)
mask = Image.new("L", (inner, inner), 0)
ImageDraw.Draw(mask).rectangle((feather, feather, inner - feather, inner - feather), fill=255)
mask = mask.filter(ImageFilter.GaussianBlur(feather / 2))
pos = (S - inner) // 2
bg.paste(fg, (pos, pos), mask)
save(bg, 512, "icon-maskable-512.png")
