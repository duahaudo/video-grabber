#!/bin/sh
# Usage: helper/install.sh [extension-id]
set -e
DIR="$(cd "$(dirname "$0")" && pwd)"
EXT_ID="${1:-caflfeinifhfflobjiendfnlndgopmbg}"
PY="$(command -v python3)"
SUPPORT="$HOME/Library/Application Support/VideoGrabber"
TARGET="$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"

# Chrome's PATH has no Homebrew, so the wrapper pins the interpreter; the repo file stays untouched.
mkdir -p "$SUPPORT" "$TARGET"
printf '#!/bin/sh\nexec "%s" "%s/video_grabber_host.py"\n' "$PY" "$DIR" > "$SUPPORT/host.sh"
chmod +x "$SUPPORT/host.sh"
cat > "$TARGET/com.videograbber.helper.json" <<JSON
{
  "name": "com.videograbber.helper",
  "description": "Video Grabber yt-dlp helper",
  "path": "$SUPPORT/host.sh",
  "type": "stdio",
  "allowed_origins": ["chrome-extension://$EXT_ID/"]
}
JSON
echo "Installed to $TARGET (extension id $EXT_ID)"
