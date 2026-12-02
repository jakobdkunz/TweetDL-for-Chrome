#!/bin/bash
# Builds the Photos helper and registers it with Arc and Chrome so the extension can
# talk to it. Safe to re-run. Undo with ./uninstall.sh.
#   ./install.sh [extension-id]   (default: the ID Arc/Chrome give the unpacked ../extension folder)
set -euo pipefail
cd "$(dirname "$0")"

HERE="$PWD"
EXT_DIR="$(cd ../extension && pwd)"
# Unpacked extensions get an ID derived from their folder path.
EXT_ID="${1:-$(printf '%s' "$EXT_DIR" | shasum -a 256 | cut -c1-32 | tr '0-9a-f' 'a-p')}"
NAME="com.tweetgif.photos"
DEST="$HOME/Library/Application Support/TweetDL"
APP="$DEST/TweetDL Photos.app"
BIN="$APP/Contents/MacOS/tweetgif-photos"

echo "Building…"
BUILD="$(mktemp -d)"
trap 'rm -rf "$BUILD"' EXIT
mkdir -p "$BUILD/TweetDL Photos.app/Contents/MacOS"
swiftc -O -o "$BUILD/TweetDL Photos.app/Contents/MacOS/tweetgif-photos" main.swift
cp Info.plist "$BUILD/TweetDL Photos.app/Contents/Info.plist"
codesign --force --sign - "$BUILD/TweetDL Photos.app"

mkdir -p "$DEST"
rm -rf "$APP"
cp -R "$BUILD/TweetDL Photos.app" "$APP"

MANIFEST=$(cat <<EOF
{
  "name": "$NAME",
  "description": "TweetDL: add saved files to Photos",
  "path": "$BIN",
  "type": "stdio",
  "allowed_origins": ["chrome-extension://$EXT_ID/"]
}
EOF
)

for dir in \
  "$HOME/Library/Application Support/Arc/User Data" \
  "$HOME/Library/Application Support/Google/Chrome" \
  "$HOME/Library/Application Support/Google/Chrome Canary"; do
  [ -d "$dir" ] || continue
  mkdir -p "$dir/NativeMessagingHosts"
  printf '%s\n' "$MANIFEST" > "$dir/NativeMessagingHosts/$NAME.json"
  echo "Registered with $(basename "$(dirname "$dir")")/$(basename "$dir")"
done

echo "Installed $APP for extension $EXT_ID."
echo "The extension's settings page shows whether it's connected."
