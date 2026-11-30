# motion-site-kit

An agent skill for Codex and Claude Code, plus a reskinnable template for building scroll-driven motion websites — a pinned `<canvas>` playing a decoded image sequence, scrubbed by scroll position.

[![Harbor, Vortex, Halo and Fold examples behind the words Cinematic scroll sites. Measured budgets.](docs/assets/social-preview.jpg)](https://dimeloper.github.io/motion-site-kit/)

Live demo: [dimeloper.github.io/motion-site-kit](https://dimeloper.github.io/motion-site-kit/)

The kit enforces frame download limits, bounds decoded bitmap storage and keeps animation available on phones. It includes four examples and reusable page compositions.

```
source clip ──▶ extract N frames ──▶ responsive ladder ──▶ budget gate ──▶ site
   (video)         (ffmpeg)          (AVIF/WebP, 3 widths)  (CI fails      (canvas +
                                                             on breach)     ScrollTrigger)
```

## What's in the box

| Path | What it is |
|---|---|
| `skills/motion-website/` | The agent skill: build recipe, reference docs, pipeline scripts, and the template and budget config it hands out |
| `template/` | Link to the skill's `assets/template/`, the default frame-scrub site. Edit `config.js`; keep `src/motion.js` |
| `motion.config.json` | Link to the skill's budget config: frame counts, widths and the limits CI enforces |
| `docs/` | The GitHub Pages site: landing page, the [WebGL examples](docs/examples/), the [page kit](docs/kit/) and the [Fold](docs/examples/vgpu/README.md) WebGPU study |
| `scripts/` | Repository tooling: demo frames, self-hosting the libraries and fonts, the example gate, browser tests |
| `tests/` | Unit tests for the gate, the pipeline, the decode cache, rung selection, the template bake, vendoring and the page kit |

The examples: [Harbor](https://dimeloper.github.io/motion-site-kit/examples/local/) orbits a loaf, [Vortex](https://dimeloper.github.io/motion-site-kit/examples/saas/) peels particles off a titanium band, [Halo](https://dimeloper.github.io/motion-site-kit/examples/commerce/) lifts rings of light off stone, and [Fold](https://dimeloper.github.io/motion-site-kit/examples/vgpu/demo/) is a scroll-driven WebGPU material.

The template and budget config live inside the skill so that a copied skill directory works on its own. The root `template/` and `motion.config.json` are symlinks to them, so every command below works from the repository root. On Windows, enable symlinks in Git (`core.symlinks`) before cloning.

## Choose a starting point

- **Try it without installing anything:** open the [live examples](https://dimeloper.github.io/motion-site-kit/) or [page recipes](https://dimeloper.github.io/motion-site-kit/kit/).
- **Build a frame-scrub site:** use the quick start below, then edit `template/config.js`.
- **Compose a portfolio or landing page:** start with one of four recipes in `docs/kit/recipes.js` and preview it at `/kit/preview.html?recipe=studio`.
- **Edit a WebGL or WebGPU example:** follow the example-specific path in [onboarding](docs/ONBOARDING.md).

If you already have a product turntable clip, follow the [product-reveal use case](docs/USE-CASE-PRODUCT-REVEAL.md). It takes the clip through extraction, responsive encoding, a config-only reskin and the final budget check.

## Quick start

This kit turns a few seconds of product video into a page where scrolling plays the video forward and back, frame by frame, at a download size a phone on cellular can take. To build one you need:

- **A source clip.** One continuous camera move with no cuts, because visitors also scroll backwards. A turntable shot of the product is the typical case.
- **An agent that can run shell commands**, such as Claude Code or Codex, or Python 3.10+ if you run the scripts yourself.
- **ffmpeg and Pillow 11.3 or newer** to extract and encode the frames. Previewing the included demo needs only Python.
- **Any static host** to publish the result. There is no build step or server code.

### Give this to your agent

Paste this into Claude Code, Codex or any agent that can run shell commands. Fill in your product and clip first.

```text
Clone https://github.com/dimeloper/motion-site-kit into a temporary folder and
copy its skills/motion-website directory into your skills folder
(~/.claude/skills for Claude Code, ~/.agents/skills for Codex). Then follow
that skill's SKILL.md to build a scroll-driven hero page for <product> in this
directory, from my clip at <path/to/clip.mp4>. Install ffmpeg and Pillow 11.3+
if they are missing. Leave template/src unchanged; the copy and styling go in
template/config.js. Don't stop until check_budget.py passes.
```

The skill runs extraction, encoding and the budget gate, then builds the page in `template/`, which is the directory to serve. Its QA checklist lists the checks left for a real phone.

### Run it yourself

A clone already contains a committed frame ladder under `docs/`, which is what GitHub Pages serves. You do not need ffmpeg, Pillow or a source clip to see the site move.

```bash
git clone https://github.com/dimeloper/motion-site-kit
cd motion-site-kit
python3 -m http.server 8080 --directory docs
# http://localhost:8080                      landing page (frame scrub)
# http://localhost:8080/examples/local/      Harbor (saas/ for Vortex, commerce/ for Halo)
# http://localhost:8080/examples/vgpu/demo/  Fold material study
# http://localhost:8080/kit/                 section-family specimen
```

To reskin the standalone template with that same ladder:

```bash
./scripts/use-demo-frames.sh
cd template && python3 -m http.server 8080
```

Then edit `template/config.js`: copy, colours, fonts, section order. Nothing else is edited by hand. Before publishing, write the config into the static HTML:

```bash
node skills/motion-website/scripts/bake_template.mjs template
```

`bind.js` fills the page from `config.js` at runtime, so without this step a visitor with JavaScript disabled, or a crawler that does not run scripts, gets the poster and no headline, sections or link text. The bake writes the same values into `template/index.html`, along with the `<title>`, the meta description and the brand colours. It needs Node 18 or newer and no packages. `--check` exits 1 when the HTML is out of date, for CI.

#### Bring your own clip

```bash
pip install -r requirements.txt     # Pillow >= 11.3, for AVIF and WebP
# ffmpeg and ffprobe must be on PATH for extraction

python3 skills/motion-website/scripts/extract_frames.py hero.mp4 \
  --out frames/raw --count 120 --width 1600

python3 skills/motion-website/scripts/optimize_frames.py frames/raw \
  --out template/frames --config motion.config.json

python3 skills/motion-website/scripts/check_budget.py --config motion.config.json
```

`optimize_frames.py` also writes one poster per rung to `template/frames/poster/`, which the page's `<img>` loads by fixed name, so a different frame count never breaks the hero image.

#### Self-host the libraries and fonts

As copied, the template loads GSAP and Lenis from esm.sh through an import map and its web fonts from Google Fonts. That is what lets it run from any static host with no toolchain. It also means every visitor's browser contacts two other companies, the page depends on their uptime, and the scripts arrive with no integrity check. A German court ruled in January 2022 (LG München I, 3 O 17493/20) that loading Google Fonts from Google's servers passes the visitor's IP address to Google without a legal basis, so do not ship a site for an EU client that way.

```bash
node skills/motion-website/scripts/vendor_template.mjs template
```

This downloads both libraries at the versions the import map pins, and the fonts `config.js` names, into `template/vendor/`. It rewrites the import map, re-bakes `index.html` so the font link is local, and stores each font's licence text next to the files. Afterwards the page makes no third-party request. It needs npm and network access while it runs. Pass `--subsets latin,latin-ext` to keep only those character ranges; the default keeps every range the font offers. Run it again after changing a font in `config.js`: the bake refuses to continue with fonts vendored for a different family. `./scripts/vendor.sh` is a shortcut for the same command.

The published site in `docs/` is self-hosted the same way. Its libraries and fonts are committed under `docs/vendor/`, because GitHub Pages serves what is in the repository.

## Using it as an agent skill

The skill directory is self-contained: it carries the template, the budget config and the scripts. Copy it where your agent looks for skills.

For Claude Code:

```bash
mkdir -p ~/.claude/skills
cp -R skills/motion-website ~/.claude/skills/
```

For Codex, which read personal skills from `~/.agents/skills` when this was written (September 2026):

```bash
mkdir -p ~/.agents/skills
cp -R skills/motion-website ~/.agents/skills/
```

It triggers on scroll animations, pinned heroes, image sequences, GSAP ScrollTrigger, Lenis, and on debugging questions like "why does my scroll animation stutter." The WebGL examples and the page kit stay in this repository; the skill links to them.

## Design decisions worth knowing about

**Frame count.** Start with 120 frames, then inspect the sequence at its intended scroll range. More frames increase transfer and decoding work; keep them only when they improve the result.

**Phones get the animation.** A phone at 2x or 3x selects the 960px rung and a 1x or 1.5x small screen the 640px rung. Both carry a 1.5 MB ceiling, separate from the 8 MiB allowed for larger rungs. The static fallback is reserved for `prefers-reduced-motion`, Save-Data and 2G, which are user signals rather than a guess based on screen size.

**Asset budgets.** CI checks every advertised frame against the configured byte limits. `check_budget.py` exits 1 and prints what to cut, in order.

**GSAP for the hero, native CSS for the trim.** Scroll-driven CSS animations (`animation-timeline: scroll()`) ship in Chrome 115+ and Safari 26+ but not Firefox, which keeps them out of Baseline. The kit uses them behind `@supports` for the progress bar, where a Firefox visitor losing the effect costs nothing, and keeps ScrollTrigger for the hero, where it doesn't.

**Bound decoded memory as well as downloads.** Compressed frames preload with eight requests at a time. A `createImageBitmap` cache then decodes the requested frame and nearby frames within a 128 MiB RGBA budget, including the in-flight decode. At 1600×900 that is about 23 decoded frames, instead of retaining all 120 (roughly 659 MiB). This bounds bitmap storage, not the browser's total process memory.

**The page does not move under the visitor.** The pin engages only after every frame has downloaded. If the visitor has scrolled past the hero by then, the engine keeps the content they are reading in place. The pin length is measured in `svh`, so a collapsing mobile URL bar does not jump the sequence.

**The poster is a real `<img>`.** If the canvas is the LCP candidate and stays blank until 120 frames decode, LCP is measured at the end of preload, a bad score for a page that felt instant.

## Verification and maintenance

```bash
pip install -r requirements.txt
python3 -m unittest discover -s tests -p 'test_*.py'
python3 skills/motion-website/scripts/check_budget.py --frames docs/frames --strict
python3 scripts/check_example_budget.py
python3 scripts/sync_engine.py --check
node --test tests/*.mjs
npm ci --prefix scripts/hero-clip
node scripts/vendor_docs.mjs --check
npm run test:motion --prefix scripts/hero-clip
npm ci --prefix docs/examples/vgpu
npm run check --prefix docs/examples/vgpu
```

The pipeline test runs extraction, encoding and the gate on a synthetic clip. It skips when ffmpeg or Pillow is missing; CI installs both and sets `REQUIRE_PIPELINE=1` so it cannot skip there.

Browser tests need Node 22.12+ and Chrome; off macOS, set `CHROME_PATH`. They run against the libraries and fonts committed in `docs/vendor`, and fail if any page requests another origin. They cover forward and reverse canvas output, the decoded-memory bound, pinning after a slow preload, resize handling, WebGL idle drawing, GPU leaks across bfcache restores, the menu scroll lock, context loss, failure recovery, configuration errors and accessibility. Safari and physical-iPhone runs are described in the [QA checklist](skills/motion-website/references/qa.md#automated-checks). None of it replaces a real phone on cellular.

The frame gate checks actual bytes, every advertised frame and format, the posters and manifest consistency. `--strict` requires a ladder to exist; without it a fresh template clone skips cleanly. Only `docs/frames` is a committed ladder. `check_example_budget.py` caps each example GLB at 2 MiB, each example's first-party JavaScript at 128 KiB, each delivered image at 640 KiB and each hero poster at 256 KiB. It fails on any model or image that nothing references, and on a page that loads a retained JPEG master instead of its encoded WebP.

`docs/vendor` holds the libraries and fonts the published site uses. `vendor_docs.mjs --check` compares every library file byte for byte with the packages pinned in `scripts/hero-clip/package.json`, and checks that each font file is referenced and has its licence text. To change a version, edit that `package.json`, run `npm install --prefix scripts/hero-clip`, then `node scripts/vendor_docs.mjs`.

`docs/src` holds a copy of the frame engine, because GitHub Pages cannot follow the `template/` symlink out of `docs/`. After editing `template/src`, run `python3 scripts/sync_engine.py --write`. CI rejects drift. The [measurement report](docs/MEASUREMENTS.md) records local page resources and texture estimates, and what they do not establish.

## Licensing

| | License | Notes |
|---|---|---|
| This kit's code | MIT | Including the skill, scripts and template |
| GSAP + ScrollTrigger | Free, commercial use included | Since April 2025. One carve-out: no building a competing no-code animation builder. Not MIT: the copy in `docs/vendor/gsap` stays under GSAP's own license |
| Lenis | MIT | |
| Three.js | MIT | WebGL examples only |
| Manrope | SIL Open Font License | Self-hosted on the docs site; license text alongside |
| Cormorant Garamond, Figtree, IBM Plex Sans, Outfit, Syne | SIL Open Font License | Example fonts, self-hosted in `docs/vendor/fonts` with their license texts |
| Example images and models | Their own terms | Not covered by MIT. See [the asset register](docs/examples/ASSETS.md) |
| Remotion | **Not MIT** | Free up to 3 people; a Company License at 4+. Optional path only |

The Remotion caveat matters for client work: a solo freelancer can use it free if the deliverable is the rendered output, but handing over the Remotion project itself aggregates both headcounts toward the 4-person threshold. If you ship source to clients, keep them on the ffmpeg path. Details in [`skills/motion-website/references/remotion.md`](skills/motion-website/references/remotion.md).

## Requirements

- Python 3.10+ with `Pillow>=11.3` (AVIF support)
- `ffmpeg` and `ffprobe` on PATH
- Node 18+ for `bake_template.mjs`, which writes the config into the static HTML, and npm for `vendor_template.mjs`
- Any static host

## Docs

- [Product-reveal use case](docs/USE-CASE-PRODUCT-REVEAL.md): take one turntable clip from extraction to a checked landing page
- [Onboarding](docs/ONBOARDING.md): where to start for each kind of change
- [Local measurements](docs/MEASUREMENTS.md): transfer, bitmap storage, GPU resources and their limits
- [Asset register](docs/examples/ASSETS.md): source and terms for every shipped image, model and font
- [Engine selection](skills/motion-website/references/engine-selection.md): frames, Three.js, vgpu and conditional library choices
- [Scroll engine](skills/motion-website/references/scroll-engine.md): ScrollTrigger and Lenis wiring, pin maths, resizes, modals
- [Frame pipeline](skills/motion-website/references/frame-pipeline.md): extraction, encoding, the ladder, posters, portrait phones
- [Performance budget](skills/motion-website/references/performance-budget.md): where the numbers come from, what to cut first
- [Remotion](skills/motion-website/references/remotion.md): programmatic frames, and when they're worth it
- [QA checklist](skills/motion-website/references/qa.md): run this before shipping

## License

MIT for the code. See [LICENSE](LICENSE), and the asset register for images, models and fonts.
