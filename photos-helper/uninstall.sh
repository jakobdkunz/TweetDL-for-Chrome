#!/bin/bash
# Removes the Photos helper and its browser registrations. Doesn't touch Photos.
set -euo pipefail
NAME="com.tweetgif.photos"
for dir in \
  "$HOME/Library/Application Support/Arc/User Data" \
  "$HOME/Library/Application Support/Google/Chrome" \
  "$HOME/Library/Application Support/Google/Chrome Canary"; do
  rm -f "$dir/NativeMessagingHosts/$NAME.json"
done
rm -rf "$HOME/Library/Application Support/TweetDL/TweetDL Photos.app"
rmdir "$HOME/Library/Application Support/TweetDL" 2>/dev/null || true
echo "Removed."
