# Creates a "Downloader" shortcut on the desktop that runs launch.ps1 with no console window.
$launcher = Join-Path $PSScriptRoot 'launch.ps1'
$icon = Join-Path $PSScriptRoot 'app.ico'

if (-not (Test-Path $icon)) {
  # Draw the app icon (red rounded square + white download arrow) and save it as a PNG-in-ICO.
  Add-Type -AssemblyName System.Drawing
  $size = 256
  $bmp = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'
  $r = 64; $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $path.AddArc(0, 0, $r, $r, 180, 90); $path.AddArc($size - $r, 0, $r, $r, 270, 90)
  $path.AddArc($size - $r, $size - $r, $r, $r, 0, 90); $path.AddArc(0, $size - $r, $r, $r, 90, 90)
  $g.FillPath((New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(239, 68, 68))), $path)
  $pen = New-Object System.Drawing.Pen ([System.Drawing.Color]::White), 20
  $pen.StartCap = 'Round'; $pen.EndCap = 'Round'; $pen.LineJoin = 'Round'
  $g.DrawLine($pen, 128, 64, 128, 160)
  $g.DrawLines($pen, [System.Drawing.Point[]]@((New-Object System.Drawing.Point 88, 120), (New-Object System.Drawing.Point 128, 160), (New-Object System.Drawing.Point 168, 120)))
  $g.DrawLine($pen, 72, 192, 184, 192)
  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $png = $ms.ToArray()
  $fs = [System.IO.File]::Create($icon); $w = New-Object System.IO.BinaryWriter $fs
  $w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]1)          # ICONDIR
  $w.Write([byte]0); $w.Write([byte]0); $w.Write([byte]0); $w.Write([byte]0) # 256x256, no palette
  $w.Write([uint16]1); $w.Write([uint16]32); $w.Write([uint32]$png.Length); $w.Write([uint32]22)
  $w.Write($png); $w.Close(); $g.Dispose(); $bmp.Dispose()
}

$shortcutPath = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Downloader.lnk'
$shell = New-Object -ComObject WScript.Shell
$lnk = $shell.CreateShortcut($shortcutPath)
$lnk.TargetPath = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
$lnk.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$launcher`""
$lnk.WorkingDirectory = Split-Path $PSScriptRoot -Parent
$lnk.IconLocation = $icon
$lnk.Description = 'YouTube and Instagram downloader'
$lnk.Save()
Write-Output "Shortcut created: $shortcutPath"
