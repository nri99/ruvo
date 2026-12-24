# One-line install of Ruvo on Windows, in PowerShell:
#   irm https://raw.githubusercontent.com/nri99/ruvo/main/scripts/install.ps1 | iex
# Gets the code into %USERPROFILE%\ruvo (or $env:RUVO_DIR), installs it, downloads the browser, the llama.cpp engine
# and a model, then starts Ruvo. Running it again updates an existing install. Git and Node.js, if missing, are
# installed with winget after you say yes.
# $env:RUVO_REPO installs from another clone (testing). Unattended: $env:RUVO_MODEL = '9b'|'35b'|'4b'|'2b'|'none' (several: '9b,35b') picks the model without asking, $env:RUVO_NO_START = '1' skips starting.
# Everything runs in its own scope, so `irm | iex` leaves the user's PowerShell settings as they were.
& {
$ErrorActionPreference = 'Stop'

$Dir = if ($env:RUVO_DIR) { $env:RUVO_DIR } else { Join-Path $HOME 'ruvo' }
$Repo = if ($env:RUVO_REPO) { $env:RUVO_REPO } else { 'https://github.com/nri99/ruvo.git' }
function Say($t) { Write-Host "`n$t" -ForegroundColor Cyan }
function Refresh-Path { $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User') }
function Test-NodeOk {
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) { return $false }
  node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=19)?0:1)" 2>$null
  return $LASTEXITCODE -eq 0
}
function Install-WithWinget($id, $name) {
  if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
    throw "$name is missing and winget isn't available. Install $name yourself, then run this installer again."
  }
  $a = Read-Host "$name is missing. Install it with winget now? [Y/n]"
  if ($a -match '^[nN]') { throw "Install $name, then run this installer again." }
  winget install --id $id -e --accept-source-agreements --accept-package-agreements
  Refresh-Path
}

Say "Installing Ruvo into $Dir"
if (-not (Get-Command git -ErrorAction SilentlyContinue)) { Install-WithWinget 'Git.Git' 'Git' }
if (-not (Test-NodeOk)) { Install-WithWinget 'OpenJS.NodeJS.LTS' 'Node.js 22.19 or newer' }
if (-not (Test-NodeOk)) { throw 'Node.js 22.19 or newer is still not found. Open a new PowerShell window and run this installer again.' }
if (-not (Get-Command python -ErrorAction SilentlyContinue)) { Write-Host "Note: Python isn't installed. Ruvo works without it, but agents can't run Python tasks until you add it." }

if (Test-Path (Join-Path $Dir '.git')) {
  Say 'Updating the existing install'
  git -C $Dir pull --ff-only
} else {
  git clone --depth 1 $Repo $Dir
}
if ($LASTEXITCODE) { throw 'Getting the code failed (see above).' }
Set-Location $Dir

Say 'Installing packages'
# npm.cmd and npx.cmd, not npm and npx: PowerShell would pick npm.ps1, and Windows blocks .ps1 files by default, so
# the install stopped here on every PC with standard settings (2026-12-21).
npm.cmd ci --no-audit --no-fund
if ($LASTEXITCODE) { throw 'npm ci failed (see above).' }

# Asked only while models\ has none, so running this again to update never starts a big download. setup-engine
# checks the answer (several like 1,2; an unknown one downloads nothing). The menu lines match modelMenu() there.
$hasModel = (Test-Path "$Dir\models") -and [bool](Get-ChildItem "$Dir\models" -Filter *.gguf -ErrorAction SilentlyContinue)
if ($env:RUVO_MODEL) { $model = "$env:RUVO_MODEL".Trim() }
elseif ($hasModel) { $model = 'none'; Write-Host "`nModels are already in $Dir\models. To add one later: node scripts/setup-engine.mjs --model 35b" }
else {
  Write-Host "`nRuvo runs a local AI model. Which one should it download? (several: 1,2)"
  Write-Host '  1) Qwen3.5 9B, 5.2 GB: for a graphics card with 8 GB or more (recommended: the model Ruvo is measured on)'
  Write-Host '  2) Qwen3.6 35B-A3B, 13.7 GB: the smartest, best at coding: a graphics card with 12 GB or more, or 8 GB plus 32 GB of RAM'
  Write-Host '  3) Qwen3.5 4B, 2.7 GB: for a graphics card with 4 to 6 GB, or no graphics card and 16 GB of RAM'
  Write-Host '  4) Qwen3.5 2B, 2.0 GB: for older PCs with no graphics card and 8 GB of RAM (simple tasks only)'
  Write-Host "  n) None for now (put your own .gguf file in $Dir\models later)"
  # What suits this PC's graphics card and RAM ("3<tab>This PC: ..."); 1 if that can't be told.
  $best, $why = "$(node scripts/setup-engine.mjs --suggest)" -split "`t", 2
  if ($best -notmatch '^[1-4]$') { $best = '1' }
  if ($why) { Write-Host $why -ForegroundColor Green }
  $model = "$(Read-Host "Choice [$best]")".Trim()
  if (-not $model) { $model = $best }
}

Say 'Downloading the browser, the engine and the model (a few minutes)'
# The two steps of `npm run setup`, called directly: PowerShell can drop the `--` that passes --model through npm.
npx.cmd playwright install chromium
if ($LASTEXITCODE) { throw 'Downloading the browser failed (see above). Run this installer again to retry.' }
node scripts/setup-engine.mjs --model $model
if ($LASTEXITCODE) { throw 'Setup failed (see above). Run this installer again to retry.' }

Say "Done. Ruvo is in $Dir"
Write-Host "Start it any time by double-clicking $Dir\start.bat"
Write-Host "On first start, sign in with the password in $Dir\data\initial-password.txt"
if ($env:RUVO_NO_START) { return }
$a = Read-Host 'Start Ruvo now? [Y/n]'
if ($a -notmatch '^[nN]') { Start-Process -FilePath (Join-Path $Dir 'start.bat') -WorkingDirectory $Dir }
}
