# Стабильный Bram автора (docs/dev-setup.md): демон на 127.0.0.1:4317 из папки, где лежит
# этот скрипт (~/.bram-app), и окно Edge в режиме приложения. Запуск с ярлыка на рабочем столе.
#   bram.ps1            — запустить демон, если не запущен, и открыть окно
#   bram.ps1 -Restart   — перезапустить демон (живые сессии ПК оборвутся)
#   bram.ps1 -NoWindow  — без окна
param([switch]$Restart, [switch]$NoWindow)

$ErrorActionPreference = "Stop"
$app = Split-Path -Parent $PSScriptRoot
$bun = Join-Path $env:USERPROFILE ".bun\bin\bun.exe"
$port = 4317
$logDir = Join-Path $env:USERPROFILE ".bram"
New-Item -ItemType Directory -Force $logDir | Out-Null

function Get-DaemonPid {
  $l = Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort $port -State Listen -ErrorAction SilentlyContinue |
    Select-Object -First 1
  if ($l) { return $l.OwningProcess } else { return $null }
}

if ($Restart) {
  $daemonPid = Get-DaemonPid
  # /T — вместе с процессами агентов, иначе они останутся сиротами.
  if ($daemonPid) { taskkill /T /F /PID $daemonPid | Out-Null; Start-Sleep -Seconds 1 }
}

if (-not (Get-DaemonPid)) {
  Start-Process -FilePath $bun -ArgumentList "apps/daemon/src/index.ts" -WorkingDirectory $app `
    -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $logDir "daemon.log") `
    -RedirectStandardError (Join-Path $logDir "daemon.err.log")
  for ($i = 0; $i -lt 40 -and -not (Get-DaemonPid); $i++) { Start-Sleep -Milliseconds 250 }
  if (-not (Get-DaemonPid)) { throw "Daemon did not start, see $logDir\daemon.err.log" }
}

if (-not $NoWindow) {
  Start-Process "msedge" "--app=http://127.0.0.1:$port/"
}
