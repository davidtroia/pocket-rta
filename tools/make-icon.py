#!/usr/bin/env python3
"""Replace the app icon from one square master PNG.

    python3 tools/make-icon.py path/to/icon-1024.png

Writes the App Store icon, the iOS AppIcon set (one 1024 px image, which Xcode scales), the iOS and web
sizes in assets/icon, and the rounded PNG used on the about screen and the website. App Store icons
must have no transparency, so any alpha is flattened onto the app's background colour.
"""
import os
import sys
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BG = (3, 5, 7)   # #030507, the app background
IOS_SIZES = [29, 40, 58, 76, 80, 120, 152, 167, 180, 1024]
WEB_SIZES = [192, 512]


def main(src):
    im = Image.open(src)
    w, h = im.size
    if w != h:
        sys.exit(f'The icon must be square; this one is {w}x{h}.')
    if w < 1024:
        sys.exit(f'The icon must be at least 1024x1024; this one is {w}x{h}.')
    had_alpha = im.mode in ('RGBA', 'LA') or (im.mode == 'P' and 'transparency' in im.info)
    rgba = im.convert('RGBA')
    if rgba.size != (1024, 1024):
        rgba = rgba.resize((1024, 1024), Image.LANCZOS)
    flat = Image.new('RGB', rgba.size, BG)
    flat.paste(rgba, mask=rgba.getchannel('A'))

    def save(img, rel):
        path = os.path.join(ROOT, rel)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        img.save(path, optimize=True)
        print('wrote', rel, img.size, img.mode)

    save(flat, 'ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png')
    save(flat, 'assets/icon/pocket-rta-icon-1024-appstore.png')
    for s in IOS_SIZES:
        save(flat.resize((s, s), Image.LANCZOS), f'assets/icon/ios/icon-{s}.png')
    for s in WEB_SIZES:
        save(flat.resize((s, s), Image.LANCZOS), f'assets/icon/web/icon-{s}.png')
    # Rounded copy (iOS-style corners, transparent outside) for pages that show the icon on their own.
    mask = Image.new('L', (4096, 4096), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, 4095, 4095), radius=int(4096 * 0.2237), fill=255)
    rounded = flat.convert('RGBA')
    rounded.putalpha(mask.resize((1024, 1024), Image.LANCZOS))
    save(rounded, 'assets/icon/pocket-rta-icon-rounded-1024.png')
    if had_alpha:
        print(f'note: the source had transparency; it was flattened onto #{BG[0]:02X}{BG[1]:02X}{BG[2]:02X}.')


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
