#requires -Version 5
<#
  Build a portable Windows folder from the locally installed Electron runtime.
  Run `npm ci` first. Output: release\AuroraHub
#>
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$electronDist = Join-Path $root 'node_modules\electron\dist'
$electronExe = Join-Path $electronDist 'electron.exe'
if (-not (Test-Path $electronExe)) {
  throw "Electron runtime not found. Run 'npm ci' first."
}

$output = Join-Path $root 'release\AuroraHub'
if (Test-Path $output) {
  Remove-Item $output -Recurse -Force
}
New-Item -ItemType Directory -Force -Path $output | Out-Null

robocopy $electronDist $output /E /NFL /NDL /NJH /NJS /NP | Out-Null
if ($LASTEXITCODE -ge 8) { throw "Failed to copy Electron runtime ($LASTEXITCODE)." }

Rename-Item (Join-Path $output 'electron.exe') 'AuroraHubCore.exe'

$appDir = Join-Path $output 'resources\app'
New-Item -ItemType Directory -Force -Path $appDir | Out-Null
foreach ($name in @('main', 'renderer', 'py')) {
  robocopy (Join-Path $root $name) (Join-Path $appDir $name) /E /NFL /NDL /NJH /NJS /NP | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "Failed to copy $name ($LASTEXITCODE)." }
}
Copy-Item (Join-Path $root 'package.json') $appDir -Force

# Electron itself is a dev dependency; runtime dependencies (node-pty, xterm) are required.
robocopy (Join-Path $root 'node_modules') (Join-Path $appDir 'node_modules') /E /XD electron /NFL /NDL /NJH /NJS /NP | Out-Null
if ($LASTEXITCODE -ge 8) { throw "Failed to copy node_modules ($LASTEXITCODE)." }

Copy-Item (Join-Path $root 'icon.ico') $output -Force
Copy-Item (Join-Path $root 'README.md') $output -Force

function Write-Launcher([string]$Path, [string]$Arguments) {
  $content = @"
@echo off
setlocal
set "ELECTRON_RUN_AS_NODE="
cd /d "%~dp0"
start "" "AuroraHubCore.exe" $Arguments
"@
  Set-Content -Path $Path -Value $content -Encoding OEM
}

Write-Launcher (Join-Path $output '启动星枢.bat') ''
Write-Launcher (Join-Path $output '启动星枢（兼容模式）.bat') '--no-sandbox'

$diagnose = @"
@echo off
setlocal
set "ELECTRON_RUN_AS_NODE="
cd /d "%~dp0"
start "" "AuroraHubCore.exe" --enable-logging=stderr
pause
"@
Set-Content -Path (Join-Path $output '诊断启动.bat') -Value $diagnose -Encoding OEM

Write-Host "Portable build written to: $output"
