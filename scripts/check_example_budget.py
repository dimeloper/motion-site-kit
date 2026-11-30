#!/usr/bin/env python3
"""Check the self-contained GLBs, images and first-party JS that live examples ship.

2 MiB per model allows modest headroom above the current ~1.1 MiB largest
compressed model; 128 KiB of first-party JS allows >3x the current largest
example. A delivered image may weigh 640 KiB, just above the largest today
(Harbor's board.webp, 585 KiB), and a hero poster 256 KiB, against a largest
of 163 KiB (Harbor's loaf.webp): the poster is the LCP image, so it gets the
tighter ceiling. Masters recorded in docs/image-optimization.json are exempt
from the ceilings because no page may load them, which is checked here too.
These are separate ceilings, not increases to the frame budget.
External CDN modules and actual page transfer still need browser measurement.
"""
import json
import re
from pathlib import Path
import struct
import sys

ROOT = Path(__file__).resolve().parents[1]
MODEL_LIMIT = 2 * 1024 * 1024
JS_LIMIT = 128 * 1024
IMAGE_LIMIT = 640 * 1024
POSTER_LIMIT = 256 * 1024
POSTER = re.compile(r'<img\b[^>]*\bclass="hero__poster"[^>]*\bsrc="images/([^"]+)"')


def referenced_text(root):
    """Everything that can point at an example asset: pages, styles, scripts, the kit."""
    docs = root / 'docs'
    files = [p for pattern in ('**/*.js', '**/*.html', '**/*.css') for p in docs.glob(pattern)
             if 'node_modules' not in p.parts and '/vgpu/' not in str(p)]
    return '\n'.join(p.read_text(errors='ignore') for p in files)


def masters(root):
    """Retained sources the delivery WebPs are encoded from, as paths under docs/examples."""
    optimisation = root / 'docs/image-optimization.json'
    if not optimisation.exists():
        return set()
    return {Path(item['source']).relative_to('docs/examples').as_posix()
            for item in json.loads(optimisation.read_text())}


def check(root=ROOT):
    failures = []
    everything = referenced_text(root)
    retained = masters(root)
    for name in ('local', 'saas', 'commerce'):
        folder = root / 'docs/examples' / name
        models = list((folder / 'models').glob('*.glb'))
        scripts = list((folder / 'src').glob('*.js')) + list(folder.glob('*.js'))
        # A GLB nothing loads is dead weight in every clone. Vortex builds its
        # band in code and ships no model at all, which is fine.
        source = '\n'.join(path.read_text() for path in scripts)
        for path in models:
            if path.name not in source:
                failures.append(f'{name}/{path.name}: not referenced by the example; delete it')
        page = folder / 'index.html'
        poster = POSTER.search(page.read_text()) if page.is_file() else None
        images = sorted(p for p in (folder / 'images').glob('*') if p.is_file())
        # An example with images but no recognisable poster would skip the
        # tighter ceiling without saying so; fail instead.
        if images and not poster:
            failures.append(f'{name}: cannot find <img class="hero__poster" src="images/..."> in index.html, '
                            'so the poster ceiling cannot be checked')
        if poster and not (folder / 'images' / poster.group(1)).is_file():
            failures.append(f'{name}: poster images/{poster.group(1)} does not exist')
        for image in images:
            label = f'{name}/images/{image.name}'
            used = f'images/{image.name}' in everything
            if label in retained:
                # A master is kept for re-encoding. A page that loads it has
                # bypassed the delivery copy and its ceiling.
                if used:
                    failures.append(f'{label}: a page loads this master; point it at the encoded WebP')
                continue
            if not used:
                failures.append(f'{label}: not referenced by any page, style or script; delete it')
                continue
            is_poster = bool(poster) and poster.group(1) == image.name
            limit = POSTER_LIMIT if is_poster else IMAGE_LIMIT
            size = image.stat().st_size
            kind = 'poster' if is_poster else 'image'
            if size > limit:
                failures.append(f'{label}: {kind} is {size:,} bytes, above {limit:,}; '
                                'encode it with scripts/optimize_example_images.py')
            print(f'{label}: {size:,} / {limit:,} bytes ({kind})')
        for referenced in sorted(set(re.findall(r'models/([\w.-]+\.glb)', source))):
            if not (folder / 'models' / referenced).is_file():
                failures.append(f'{name}: references models/{referenced}, which does not exist')
        for path in models:
            data = path.read_bytes()
            if len(data) > MODEL_LIMIT:
                failures.append(f'{name}/{path.name}: model exceeds {MODEL_LIMIT} bytes; compress textures/geometry')
            try:
                magic, version, length, chunk_size, chunk_type = struct.unpack_from('<4sIIII', data)
                if magic != b'glTF' or version != 2 or length != len(data) or chunk_type != 0x4e4f534a:
                    raise ValueError('invalid GLB header')
                doc = json.loads(data[20:20 + chunk_size])
                if any('uri' in item for kind in ('buffers', 'images') for item in doc.get(kind, [])):
                    raise ValueError('external/data URI assets bypass the self-contained model budget')
            except (ValueError, struct.error, UnicodeDecodeError) as error:
                failures.append(f'{name}/{path.name}: {error}')
            print(f'{name}/{path.name}: {len(data):,} / {MODEL_LIMIT:,} bytes')
        scripts += list((root / 'docs/examples/shared').glob('*.js'))
        size = sum(path.stat().st_size for path in scripts)
        if not scripts or size > JS_LIMIT:
            failures.append(f'{name}: first-party JS missing or above {JS_LIMIT} bytes')
        print(f'{name} first-party JS: {size:,} / {JS_LIMIT:,} bytes')
    return failures


if __name__ == '__main__':
    errors = check()
    for error in errors:
        print(f'FAIL: {error}', file=sys.stderr)
    sys.exit(bool(errors))
