#!/bin/sh
# Installs slk, or updates it: run it again for the newest version.
#   curl -fsSL https://raw.githubusercontent.com/hyprsh/slk/main/install.sh | sh
# Keeps the source in ~/.local/share/slk, builds it there and starts it as a service (scripts/install-service.ts).
# Run from a clone (./install.sh), it installs that clone as it is.
set -eu

# In a function, so that a download that is cut off runs nothing.
main() {
  if [ "$(uname -s)" != Darwin ] || [ "$(sysctl -n hw.optional.arm64 2>/dev/null)" != 1 ]; then
    echo "slk runs on Macs with Apple silicon only." >&2
    exit 1
  fi
  if ! xcode-select -p >/dev/null 2>&1; then
    echo "slk needs git. Install Apple's command line tools with: xcode-select --install" >&2
    exit 1
  fi

  # Piped, $0 is the shell's name: without the first test, a run from inside a clone would install that, not update.
  if [ "${0##*/}" = install.sh ] && [ -f "$(dirname "$0")/scripts/install-service.ts" ]; then
    cd "$(dirname "$0")"
  else
    source="$HOME/.local/share/slk"
    if [ -d "$source/.git" ]; then
      echo "Updating $source"
      git -C "$source" pull --quiet --ff-only
    else
      echo "Downloading slk to $source"
      git clone --quiet --depth 1 https://github.com/hyprsh/slk.git "$source"
    fi
    cd "$source"
  fi

  # slk is built with the Bun that package.json pins. The first time, that Bun is fetched to install the packages, and
  # itself among them. One that does not run is left from an install that was cut off, which Bun does not repair.
  bun=node_modules/.bin/bun
  if ! "$bun" --version >/dev/null 2>&1; then
    rm -rf node_modules
    version=$(sed -n 's/^ *"bun": "\(.*\)",*$/\1/p' package.json)
    temporary=$(mktemp -d)
    trap 'rm -rf "$temporary"' EXIT
    echo "Downloading Bun $version"
    curl -fsSL "https://registry.npmjs.org/@oven/bun-darwin-aarch64/-/bun-darwin-aarch64-$version.tgz" |
      tar -xz -C "$temporary"
    bun="$temporary/package/bin/bun"
  fi
  "$bun" install --frozen-lockfile
  ./node_modules/.bin/bun run install-service
}

main
