#!/usr/bin/env python3
"""Create delivery WebPs from the retained JPEG sources of Harbor and Halo.

Widths: 1280px covers the card and section crops at typical laptop widths and
capped phone DPR. Halo's poster is a full-bleed hero, so it gets 1600px, the
same top rung the frame ladder serves. Quality 84 retains bread-crust and stone
detail in visual review. The originals remain available for a larger future
layout; no source is replaced, and no page loads them.

    python3 scripts/optimize_example_images.py            # encode and rewrite the report
    python3 scripts/optimize_example_images.py commerce   # one example only
"""
from pathlib import Path
import hashlib
import json
import sys

from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parents[1]
REPORT = ROOT / 'docs/image-optimization.json'
QUALITY = 84
# (example, image name, maximum width)
IMAGES = (
    ('local', 'loaf', 1280),
    ('local', 'board', 1280),
    ('commerce', 'poster', 1600),
    ('commerce', 'pillar', 1280),
    ('commerce', 'grain', 1280),
    ('commerce', 'table', 1280),
)


def encode(example, name, max_width):
    source = ROOT / 'docs/examples' / example / 'images' / f'{name}.jpg'
    target = source.with_suffix('.webp')
    with Image.open(source) as original:
        image = ImageOps.exif_transpose(original).convert('RGB')
        width = min(max_width, image.width)
        height = round(image.height * width / image.width)
        image = image.resize((width, height), Image.Resampling.LANCZOS)
        image.save(target, 'WEBP', quality=QUALITY, method=6)
    return dict(source=str(source.relative_to(ROOT)), output=str(target.relative_to(ROOT)),
                sourceSha256=hashlib.sha256(source.read_bytes()).hexdigest(),
                sourceBytes=source.stat().st_size, outputBytes=target.stat().st_size,
                width=width, height=height, quality=QUALITY)


def main():
    only = set(sys.argv[1:])
    unknown = only - {example for example, _, _ in IMAGES}
    if unknown:
        sys.exit(f'error: unknown example(s): {", ".join(sorted(unknown))}')
    # Entries for examples not encoded on this run are kept as recorded, so a
    # partial run never drops or silently re-encodes another example's images.
    report = {item['source']: item for item in json.loads(REPORT.read_text())} if REPORT.exists() else {}
    for example, name, max_width in IMAGES:
        if only and example not in only:
            continue
        entry = encode(example, name, max_width)
        report[entry['source']] = entry
        print(f"{entry['output']}: {entry['sourceBytes']:,} -> {entry['outputBytes']:,} bytes "
              f"({entry['width']}x{entry['height']})")
    order = [f'docs/examples/{example}/images/{name}.jpg' for example, name, _ in IMAGES]
    REPORT.write_text(json.dumps([report[key] for key in order if key in report], indent=2) + '\n')


if __name__ == '__main__':
    main()
