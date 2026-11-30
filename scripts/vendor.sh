#!/usr/bin/env bash
#
# Self-host the template's libraries and fonts: GSAP and Lenis into
# template/vendor/, the config's web fonts into template/vendor/fonts/, and the
# import map and font link in template/index.html pointed at them.
#
# This is a shortcut for the repository root. The work is done by the script
# inside the skill, so a copied skill directory has it too:
#
#   node skills/motion-website/scripts/vendor_template.mjs template
#
# Arguments are passed through, e.g. ./scripts/vendor.sh --subsets latin,latin-ext
#
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
command -v node >/dev/null || { echo "error: node is required to vendor dependencies" >&2; exit 1; }
exec node "$root/skills/motion-website/scripts/vendor_template.mjs" "$root/template" "$@"
