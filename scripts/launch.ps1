# Starts the server (if not already running) and opens it in its own app window.
# Closing the window stops the server this script started.
$root = Split-Path $PSScriptRoot -Parent
$port = 5173
$envFile = Join-Path $root '.env'
if (Test-Path $envFile) {
  $m = Select-String -Path $envFile -Pattern '^\s*PORT\s*=\s*(\d+)' | Select-Object -First 1
  if ($m) { $port = [int]$m.Matches[0].Groups[1].Value }
}
$url = "http://localhost:$port"

function Test-Server {
  try { Invoke-WebRequest "$url/youtube" -UseBasicParsing -TimeoutSec 2 | Out-Null; return $true } catch { return $false }
}

$server = $null
if (-not (Test-Server)) {
  $server = Start-Process node -ArgumentList 'server.js' -WorkingDirectory $root -WindowStyle Hidden -PassThru
  for ($i = 0; $i -lt 40 -and -not (Test-Server); $i++) { Start-Sleep -Milliseconds 250 }
  if (-not (Test-Server)) {
    Add-Type -AssemblyName PresentationFramework
    [System.Windows.MessageBox]::Show("The downloader server did not start. Run 'npm start' in $root to see the error.", 'Downloader') | Out-Null
    if ($server -and -not $server.HasExited) { Stop-Process -Id $server.Id -Force }
    exit 1
  }
}

# A dedicated profile makes Edge run as its own process, so -Wait returns when the window closes.
$profileDir = Join-Path $env:LOCALAPPDATA 'DownloaderApp'
$edge = @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe") |
  Where-Object { Test-Path $_ } | Select-Object -First 1
if ($edge) {
  Start-Process $edge -ArgumentList "--app=$url", "--user-data-dir=`"$profileDir`"", '--window-size=640,860' -Wait
} else {
  Start-Process $url
  exit 0  # default browser: can't tell when it closes, so leave the server running
}

if ($server -and -not $server.HasExited) { Stop-Process -Id $server.Id -Force }
