#!/bin/sh
# PaperTrail macOS integration.
#   - ~/Desktop/PaperTrail Inbox: a symlink to ./inbox-drop, so anything saved there is ingested.
#   - LaunchAgent com.papertrail.agent: keeps the PaperTrail server (and its inbox watcher) running.
#   - Finder Quick Action "Send to PaperTrail": right-click PDFs or images to ingest them.
#
# PAPERTRAIL_NO_LOAD=1 writes every file but does not start or refresh anything (no launchctl, no
# build check), which is how the test suite runs it against a temporary HOME.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
INBOX="$HOME/Desktop/PaperTrail Inbox"
PLIST="$HOME/Library/LaunchAgents/com.papertrail.agent.plist"
WORKFLOW="$HOME/Library/Services/Send to PaperTrail.workflow"
ENV_FILE="$ROOT/.env.local"
NO_LOAD=${PAPERTRAIL_NO_LOAD:-0}

# launchd and Automator run with a minimal PATH, so node and npm are recorded as absolute paths now.
NODE_BIN=$(command -v node || true)
NPM_BIN=$(command -v npm || true)
if [ -z "$NODE_BIN" ] || [ -z "$NPM_BIN" ]; then
  echo "node and npm must be on PATH to install PaperTrail." >&2
  exit 1
fi
NODE_DIR=$(dirname -- "$NODE_BIN")

xml() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }
# Single-quotes a value for a generated shell script, so any path is safe inside it.
sq() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }

# Read only simple KEY=value assignments. Never source .env.local as shell code.
env_value() {
  key=$1
  [ -f "$ENV_FILE" ] || return 1
  awk -v key="$key" '
    $0 ~ "^[[:space:]]*(export[[:space:]]+)?" key "[[:space:]]*=" {
      line = $0
      sub("^[^=]*=[[:space:]]*", "", line)
      quote = substr(line, 1, 1)
      if (quote == sprintf("%c", 34) || quote == sprintf("%c", 39)) {
        line = substr(line, 2)
        end = index(line, quote)
        if (end > 0) line = substr(line, 1, end - 1)
      } else {
        sub("[[:space:]]+#.*$", "", line)
        sub("[[:space:]]+$", "", line)
      }
      print line
      exit
    }
  ' "$ENV_FILE"
}

GEMINI_API_KEY_VALUE=$(env_value GEMINI_API_KEY 2>/dev/null || true)
GROQ_API_KEY_VALUE=$(env_value GROQ_API_KEY 2>/dev/null || true)
PAPERTRAIL_SHARE_TOKEN_VALUE=$(env_value PAPERTRAIL_SHARE_TOKEN 2>/dev/null || true)

if [ "$NO_LOAD" != "1" ] && [ ! -f "$ROOT/.next/BUILD_ID" ]; then
  echo "No production build found. Run 'npm run build' in $ROOT first." >&2
  exit 1
fi

mkdir -p "$HOME/Desktop" "$HOME/Library/LaunchAgents" "$HOME/Library/Logs" "$WORKFLOW/Contents"

# Desktop inbox. A symlink from an earlier install is replaced; anything else is left alone.
if [ -e "$INBOX" ] && [ ! -L "$INBOX" ]; then
  echo "Refusing to replace $INBOX: it exists and is not a symlink." >&2
  exit 1
fi
ln -sfn "$ROOT/inbox-drop" "$INBOX"

# Keep the service environment explicit because launchd does not load shell startup files.
# HOSTNAME=127.0.0.1 ensures Next.js binds strictly to loopback, not 0.0.0.0.
ENVIRONMENT_XML="    <key>PATH</key><string>$(xml "$NODE_DIR"):/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>HOSTNAME</key><string>127.0.0.1</string>"
if [ -n "$GEMINI_API_KEY_VALUE" ]; then
  ENVIRONMENT_XML="$ENVIRONMENT_XML
    <key>GEMINI_API_KEY</key><string>$(xml "$GEMINI_API_KEY_VALUE")</string>"
fi
if [ -n "$GROQ_API_KEY_VALUE" ]; then
  ENVIRONMENT_XML="$ENVIRONMENT_XML
    <key>GROQ_API_KEY</key><string>$(xml "$GROQ_API_KEY_VALUE")</string>"
fi
if [ -n "$PAPERTRAIL_SHARE_TOKEN_VALUE" ]; then
  ENVIRONMENT_XML="$ENVIRONMENT_XML
    <key>PAPERTRAIL_SHARE_TOKEN</key><string>$(xml "$PAPERTRAIL_SHARE_TOKEN_VALUE")</string>"
else
  # A production server refuses every request while no access token is set. This agent listens on
  # 127.0.0.1 only (see ProgramArguments), so it opts out explicitly instead of staying locked.
  ENVIRONMENT_XML="$ENVIRONMENT_XML
    <key>PAPERTRAIL_ALLOW_UNAUTHENTICATED</key><string>true</string>"
fi

# ProgramArguments passes "-H 127.0.0.1 -p 3000" through `npm run start`, so the server accepts
# connections from this Mac only. Other devices on the network cannot reach it.
cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.papertrail.agent</string>
  <key>WorkingDirectory</key><string>$(xml "$ROOT")</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(xml "$NPM_BIN")</string>
    <string>run</string>
    <string>start</string>
    <string>--</string>
    <string>-H</string>
    <string>127.0.0.1</string>
    <string>-p</string>
    <string>3000</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
$ENVIRONMENT_XML
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key><false/>
  </dict>
  <key>StandardOutPath</key><string>$(xml "$HOME/Library/Logs/papertrail.log")</string>
  <key>StandardErrorPath</key><string>$(xml "$HOME/Library/Logs/papertrail.error.log")</string>
</dict>
</plist>
PLIST
chmod 600 "$PLIST"

# The Quick Action's shell script. "$@" holds the selected files; node and the CLI are absolute.
COMMAND="if $(sq "$NODE_BIN") $(sq "$ROOT/bin/papertrail-cli.mjs") ingest \"\$@\"; then
  /usr/bin/osascript -e 'display notification \"Sent to your vault\" with title \"PaperTrail\"'
else
  exit 1
fi"

cat > "$WORKFLOW/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>NSServices</key>
  <array>
    <dict>
      <key>NSBackgroundColorName</key><string>background</string>
      <key>NSIconName</key><string>NSActionTemplate</string>
      <key>NSMenuItem</key>
      <dict>
        <key>default</key><string>Send to PaperTrail</string>
      </dict>
      <key>NSMessage</key><string>runWorkflowAsService</string>
      <key>NSRequiredContext</key>
      <dict>
        <key>NSApplicationIdentifier</key><string>com.apple.finder</string>
      </dict>
      <key>NSSendFileTypes</key>
      <array>
        <string>com.adobe.pdf</string>
        <string>public.png</string>
        <string>public.jpeg</string>
      </array>
    </dict>
  </array>
</dict>
</plist>
PLIST

cat > "$WORKFLOW/Contents/document.wflow" <<WFLOW
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>AMApplicationBuild</key><string>523</string>
  <key>AMApplicationVersion</key><string>2.10</string>
  <key>AMDocumentVersion</key><string>2</string>
  <key>actions</key>
  <array>
    <dict>
      <key>action</key>
      <dict>
        <key>AMAccepts</key>
        <dict>
          <key>Container</key><string>List</string>
          <key>Optional</key><true/>
          <key>Types</key><array><string>com.apple.cocoa.path</string></array>
        </dict>
        <key>AMActionVersion</key><string>2.0.3</string>
        <key>AMApplication</key><array><string>Automator</string></array>
        <key>AMParameterProperties</key>
        <dict>
          <key>COMMAND_STRING</key><dict/>
          <key>CheckedForUserDefaultShell</key><dict/>
          <key>inputMethod</key><dict/>
          <key>shell</key><dict/>
          <key>source</key><dict/>
        </dict>
        <key>AMProvides</key>
        <dict>
          <key>Container</key><string>List</string>
          <key>Types</key><array><string>com.apple.cocoa.string</string></array>
        </dict>
        <key>ActionBundlePath</key><string>/System/Library/Automator/Run Shell Script.action</string>
        <key>ActionName</key><string>Run Shell Script</string>
        <key>ActionParameters</key>
        <dict>
          <key>COMMAND_STRING</key><string>$(xml "$COMMAND")</string>
          <key>CheckedForUserDefaultShell</key><true/>
          <key>inputMethod</key><integer>1</integer>
          <key>shell</key><string>/bin/zsh</string>
          <key>source</key><string></string>
        </dict>
        <key>BundleIdentifier</key><string>com.apple.RunShellScript</string>
        <key>CFBundleVersion</key><string>2.0.3</string>
        <key>CanShowSelectedItemsWhenRun</key><false/>
        <key>CanShowWhenRun</key><true/>
        <key>Category</key><array><string>AMCategoryUtilities</string></array>
        <key>Class Name</key><string>RunShellScriptAction</string>
        <key>InputUUID</key><string>6B4B0F2E-7A51-4D6E-9C0B-1F2D3E4A5B60</string>
        <key>OutputUUID</key><string>7C5C1A3F-8B62-4E7F-AD1C-2A3E4F5B6C71</string>
        <key>UUID</key><string>8D6D2B4A-9C73-4F80-BE2D-3B4F5A6C7D82</string>
        <key>UnlocalizedApplications</key><array><string>Automator</string></array>
        <key>isViewVisible</key><integer>1</integer>
        <key>location</key><string>309.000000:253.000000</string>
        <key>nibPath</key><string>/System/Library/Automator/Run Shell Script.action/Contents/Resources/Base.lproj/main.nib</string>
      </dict>
      <key>isViewVisible</key><integer>1</integer>
    </dict>
  </array>
  <key>connectors</key><dict/>
  <key>workflowMetaData</key>
  <dict>
    <key>applicationBundleIDsByPath</key><dict/>
    <key>applicationPaths</key><array/>
    <key>inputTypeIdentifier</key><string>com.apple.Automator.fileSystemObject</string>
    <key>outputTypeIdentifier</key><string>com.apple.Automator.nothing</string>
    <key>presentationMode</key><integer>15</integer>
    <key>processesInput</key><false/>
    <key>serviceApplicationBundleID</key><string>com.apple.finder</string>
    <key>serviceApplicationPath</key><string>/System/Library/CoreServices/Finder.app</string>
    <key>serviceInputTypeIdentifier</key><string>com.apple.Automator.fileSystemObject</string>
    <key>serviceOutputTypeIdentifier</key><string>com.apple.Automator.nothing</string>
    <key>serviceProcessesInput</key><false/>
    <key>systemImageName</key><string>NSActionTemplate</string>
    <key>useAutomaticInputType</key><false/>
    <key>workflowTypeIdentifier</key><string>com.apple.Automator.servicesMenu</string>
  </dict>
</dict>
</plist>
WFLOW

if [ "$NO_LOAD" = "1" ]; then
  echo "Files written (PAPERTRAIL_NO_LOAD=1: nothing started)."
  exit 0
fi

launchctl bootout "gui/$(id -u)" "$PLIST" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
# Refreshes the Services menu so the Quick Action appears without logging out.
/System/Library/CoreServices/pbs -flush 2>/dev/null || true

echo "PaperTrail is running at http://127.0.0.1:3000, this Mac only (LaunchAgent com.papertrail.agent)."
if [ -z "$PAPERTRAIL_SHARE_TOKEN_VALUE" ]; then
  echo "No PAPERTRAIL_SHARE_TOKEN is set, so the agent runs without an access token (PAPERTRAIL_ALLOW_UNAUTHENTICATED=true)."
fi
echo "Drop receipts in: $INBOX"
echo "Finder: right-click a PDF or image > Quick Actions > Send to PaperTrail"
