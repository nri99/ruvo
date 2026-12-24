#!/usr/bin/env bash
# One-line install of Ruvo on Linux:
#   curl -fsSL https://raw.githubusercontent.com/nri99/ruvo/main/scripts/install.sh | bash
# Gets the code into ~/ruvo (or $RUVO_DIR), installs it, downloads the browser, the llama.cpp engine and a model,
# then starts Ruvo. Running it again updates an existing install. It never uses sudo: it tells you what to install.
# RUVO_REPO installs from another clone (testing). Unattended: RUVO_MODEL=9b|35b|4b|2b|none (several: 9b,35b) picks the model without asking, RUVO_NO_START=1 skips starting it.
set -euo pipefail

DIR="${RUVO_DIR:-$HOME/ruvo}"
REPO="${RUVO_REPO:-https://github.com/nri99/ruvo.git}"
say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
# Questions read the terminal, not stdin: under `curl ... | bash` stdin is this script.
ask() { local a=""; if [ -r /dev/tty ]; then read -r -p "$1" a </dev/tty || true; fi; printf '%s' "$a"; }

say "Installing Ruvo into $DIR"

missing=""
command -v git >/dev/null 2>&1 || missing="$missing git"
if ! command -v node >/dev/null 2>&1 || ! node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=19)?0:1)" 2>/dev/null; then
  missing="$missing nodejs(22.19+)"
fi
if [ -n "$missing" ]; then
  echo "Ruvo needs:$missing"
  echo "  git:     install it with your package manager (apt install git, dnf install git, ...)"
  echo "  Node.js: 22.19 or newer from https://nodejs.org (or: curl -fsSL https://fnm.vercel.app/install | bash, then fnm install --lts)"
  echo "Then run this installer again."
  exit 1
fi
command -v python3 >/dev/null 2>&1 || echo "Note: Python 3 isn't installed. Ruvo works without it, but agents can't run Python tasks until you add it."

if [ -d "$DIR/.git" ]; then
  say "Updating the existing install"
  git -C "$DIR" pull --ff-only
else
  git clone --depth 1 "$REPO" "$DIR"
fi
cd "$DIR"

say "Installing packages"
npm ci --no-audit --no-fund

# Asked only while models/ has none, so running this again to update never starts a big download. setup-engine
# checks the answer (several like 1,2; an unknown one downloads nothing). The menu lines match modelMenu() there.
if [ -n "${RUVO_MODEL:-}" ]; then
  model="$RUVO_MODEL"; echo "Model: $model (RUVO_MODEL)"
elif ls "$DIR"/models/*.gguf >/dev/null 2>&1; then
  model=none; echo; echo "Models are already in $DIR/models. To add one later: node scripts/setup-engine.mjs --model 35b"
else
  echo
  echo "Ruvo runs a local AI model. Which one should it download? (several: 1,2)"
  echo "  1) Qwen3.5 9B, 5.2 GB: for a graphics card with 8 GB or more (recommended: the model Ruvo is measured on)"
  echo "  2) Qwen3.6 35B-A3B, 13.7 GB: the smartest, best at coding: a graphics card with 12 GB or more, or 8 GB plus 32 GB of RAM"
  echo "  3) Qwen3.5 4B, 2.7 GB: for a graphics card with 4 to 6 GB, or no graphics card and 16 GB of RAM"
  echo "  4) Qwen3.5 2B, 2.0 GB: for older PCs with no graphics card and 8 GB of RAM (simple tasks only)"
  echo "  n) None for now (put your own .gguf file in $DIR/models later)"
  # What suits this PC's graphics card and RAM ("3<tab>This PC: ..."); 1 if that can't be told.
  suggest="$(node scripts/setup-engine.mjs --suggest </dev/null 2>/dev/null || true)"
  best="${suggest%%$'\t'*}"
  case "$best" in [1-4]) echo "${suggest#*$'\t'}" ;; *) best=1 ;; esac
  model="$(ask "Choice [$best]: ")"
  model="${model:-$best}"
fi

say "Downloading the browser, the engine and the model (a few minutes)"
npx playwright install chromium </dev/null
node scripts/setup-engine.mjs --model "$model" </dev/null

say "Done. Ruvo is in $DIR"
echo "Start it any time with: $DIR/start.sh"
echo "On first start, sign in with the password in $DIR/data/initial-password.txt"
if [ -n "${RUVO_NO_START:-}" ]; then exit 0; fi
start="$(ask 'Start Ruvo now? [Y/n]: ')"
case "${start:-y}" in
  [nN]*) exit 0 ;;
esac
exec ./start.sh
