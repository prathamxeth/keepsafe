# PaperTrail Windows integration: a "PaperTrail Vault" shortcut in the Explorer Send To menu.
# Right-click PDFs or images > Send to > PaperTrail Vault posts them to the local PaperTrail server.
#
# The entry is a real .lnk shortcut (stored as Unicode, so any install path works). Its target is
# node.exe running the PaperTrail CLI; Explorer appends the selected files to its arguments.
$ErrorActionPreference = 'Stop'

$Root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$Cli = Join-Path $Root 'bin\papertrail-cli.mjs'
$Node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $Node) { throw 'node must be on PATH to install PaperTrail.' }
if (-not (Test-Path $Cli)) { throw "PaperTrail CLI not found at $Cli" }

# Resolves the current user's Send To folder, including a redirected profile (same as shell:sendto).
$SendTo = [Environment]::GetFolderPath('SendTo')
$Link = Join-Path $SendTo 'PaperTrail Vault.lnk'

$Shell = New-Object -ComObject WScript.Shell
$Shortcut = $Shell.CreateShortcut($Link)
$Shortcut.TargetPath = $Node
# --pause-on-error keeps the console open if the server is not running, so the message is readable.
$Shortcut.Arguments = "`"$Cli`" ingest --pause-on-error"
$Shortcut.WorkingDirectory = $Root
$Shortcut.Description = 'Send receipts to your local PaperTrail vault'
$Shortcut.Save()

Write-Host "Installed: $Link"
Write-Host 'Right-click a PDF or image > Send to > PaperTrail Vault'
Write-Host 'PaperTrail must be running (npm run build, then npm start) for Send To to work.'
