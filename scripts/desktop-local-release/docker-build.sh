#!/usr/bin/env bash
# Builds Alp Desktop for Linux x64 and Windows x64/arm64 inside node:22-bookworm (linux/amd64).
# Started by scripts/desktop-local-release.mjs; see docs/release.md#build-the-installers.
#
#   docker-build.sh <latest|beta> <linux|windows>...
#
# Mounts: /src  clean clone of the release commit with packages/app/dist from the macOS build (ro)
#         /tools this directory (ro)
#         /out/linux, /out/windows  where the installers, the manifest and app.asar.unpacked go
set -euo pipefail

channel="$1"
shift
build_linux=false
build_windows=false
for target in "$@"; do
  case "$target" in
    linux) build_linux=true ;;
    windows) build_windows=true ;;
    *) echo "unknown target: $target" >&2; exit 2 ;;
  esac
done
case "$channel" in
  latest | beta) ;;
  *) echo "channel must be latest or beta, got: $channel" >&2; exit 2 ;;
esac

export ONNXRUNTIME_NODE_INSTALL=skip NPM_CONFIG_AUDIT=false NPM_CONFIG_FUND=false CI=true
# tsc for the server runs out of heap at the container default.
export NODE_OPTIONS="--max-old-space-size=5120"
unset ALP_DESKTOP_SMOKE

step() { echo "=== $(date -u +%H:%M:%S) $*"; }

git config --global --add safe.directory '*'
step "copy /src to /work"
# lefthook's install script needs a git repository, so the clone is copied whole.
cp -a /src /work
cd /work
if [[ ! -f packages/app/dist/index.html ]]; then
  echo "packages/app/dist is missing: the macOS arm64 build must run first" >&2
  exit 1
fi

step "npm ci"
npm ci --no-audit --no-fund
step "build client and plugin"
npm run build:client
npm run build:plugin

if [[ "$build_linux" == true ]]; then
  step "linux x64"
  apt-get update -qq
  apt-get install -y -qq rpm fakeroot > /dev/null
  (cd packages/desktop && npm run build -- --publish never --linux --x64 \
    "-c.publish.channel=$channel" -c.directories.output=release/linux)
  out=/out/linux
  release=packages/desktop/release/linux
  cp "$release"/*.AppImage "$release"/*.deb "$release"/*.rpm "$release"/*.tar.gz "$out"/
  cp "$release/$channel-linux.yml" "$out"/
  cp -a "$release/linux-unpacked/resources/app.asar.unpacked" "$out/app.asar.unpacked"
  touch "$out/.complete"
  ls -la "$out"
fi

if [[ "$build_windows" == true ]]; then
  step "windows x64 and arm64"
  if [[ "$build_linux" != true ]]; then
    # The Linux build runs these through `npm run build`.
    npm run build:server:clean
    (cd packages/desktop && npm run build:main)
  fi
  node /tools/natives.mjs swap --repo /work --work /tmp/swap --target windows
  (cd packages/desktop &&
    NODE_OPTIONS="--max-old-space-size=5120 --require /tools/force-uninstaller-reader.cjs" \
      npx electron-builder --config electron-builder.yml --publish never --win --x64 --arm64 \
      "-c.publish.channel=$channel" -c.directories.output=release/windows)
  out=/out/windows
  release=packages/desktop/release/windows
  cp "$release"/*.exe "$release"/*.exe.blockmap "$release"/*.zip "$out"/
  cp "$release/$channel.yml" "$out"/
  cp -a "$release/win-unpacked/resources/app.asar.unpacked" "$out/app.asar.unpacked-x64"
  cp -a "$release/win-arm64-unpacked/resources/app.asar.unpacked" "$out/app.asar.unpacked-arm64"
  touch "$out/.complete"
  ls -la "$out"
fi
step "done"
