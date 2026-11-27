#!/bin/sh
# PaperTrail Linux integration.
#   - systemd user unit papertrail.service: keeps the PaperTrail server (and its inbox watcher) running.
#   - ~/.local/share/applications/papertrail-ingest.desktop: "Open With > PaperTrail Vault" for PDF,
#     PNG and JPEG files in GNOME Files, Dolphin and other freedesktop file managers.
#
# PAPERTRAIL_NO_LOAD=1 writes every file but starts nothing (no systemctl, no build check), which is
# how the test suite runs it against a temporary HOME.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
CONFIG_HOME=${XDG_CONFIG_HOME:-$HOME/.config}
DATA_HOME=${XDG_DATA_HOME:-$HOME/.local/share}
UNIT_DIR="$CONFIG_HOME/systemd/user"
APPS="$DATA_HOME/applications"
NO_LOAD=${PAPERTRAIL_NO_LOAD:-0}

# systemd and desktop sessions may not have node on PATH (nvm, fnm), so record absolute paths now.
NODE_BIN=$(command -v node || true)
NPM_BIN=$(command -v npm || true)
if [ -z "$NODE_BIN" ] || [ -z "$NPM_BIN" ]; then
  echo "node and npm must be on PATH to install PaperTrail." >&2
  exit 1
fi
NODE_DIR=$(dirname -- "$NODE_BIN")

# Quoting for systemd unit values and desktop-entry Exec arguments: wrap in double quotes,
# backslash-escape the characters both formats treat specially inside quotes, and double `%`,
# which is a specifier in unit files and a field code in desktop entries.
pct() { printf '%s' "$1" | sed -e 's/%/%%/g'; }
dq() { printf '"%s"' "$(printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/`/\\`/g' -e 's/\$/\\$/g' -e 's/%/%%/g')"; }

if [ "$NO_LOAD" != "1" ] && [ ! -f "$ROOT/.next/BUILD_ID" ]; then
  echo "No production build found. Run 'npm run build' in $ROOT first." >&2
  exit 1
fi

mkdir -p "$UNIT_DIR" "$APPS"

cat > "$UNIT_DIR/papertrail.service" <<UNIT
[Unit]
Description=PaperTrail local receipt vault

[Service]
Type=simple
WorkingDirectory=$(pct "$ROOT")
Environment=$(dq "PATH=$NODE_DIR:/usr/local/bin:/usr/bin:/bin")
ExecStart=$(dq "$NPM_BIN") run start
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
UNIT

cat > "$APPS/papertrail-ingest.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Version=1.5
Name=PaperTrail Vault
Comment=Send receipts to your local PaperTrail vault
Exec=$(dq "$NODE_BIN") $(dq "$ROOT/bin/papertrail-cli.mjs") ingest --pause-on-error %F
Terminal=true
NoDisplay=false
MimeType=application/pdf;image/png;image/jpeg;
Categories=Office;Finance;
DESKTOP

if [ "$NO_LOAD" = "1" ]; then
  echo "Files written (PAPERTRAIL_NO_LOAD=1: nothing started)."
  exit 0
fi

systemctl --user daemon-reload
systemctl --user enable --now papertrail.service
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$APPS" || true

echo "PaperTrail is running at http://localhost:3000 (systemctl --user status papertrail)."
echo "File manager: right-click a PDF or image > Open With > PaperTrail Vault"
