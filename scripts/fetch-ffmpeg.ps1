<#
  Downloads a static FFmpeg into src-tauri/binaries/ffmpeg-<target triple>[.exe],
  which Tauri bundles next to the app (bundle.externalBin). SubGen uses it for
  videos the WebView can't play or whose audio the built-in decoder can't read
  (MKV, AVI, WMV, FLV, MPEG, HEVC, ...). Build machine only.

    Windows       gyan.dev release "essentials" build
    macOS arm64   ffmpeg.martin-riedl.de release build
    macOS x86_64  ffmpeg.martin-riedl.de release build

  Usage:  ./scripts/fetch-ffmpeg.ps1 [-Target <rust target triple>]
#>
param(
    [string]$Target = ((rustc -vV | Select-String '^host: ').Line -replace '^host: ', '').Trim()
)

$ErrorActionPreference = 'Stop'
$onWindows = $env:OS -eq 'Windows_NT'
$curl = if ($onWindows) { 'curl.exe' } else { 'curl' }

$url = switch ($Target) {
    'x86_64-pc-windows-msvc' { 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip' }
    'aarch64-apple-darwin'   { 'https://ffmpeg.martin-riedl.de/redirect/latest/macos/arm64/release/ffmpeg.zip' }
    'x86_64-apple-darwin'    { 'https://ffmpeg.martin-riedl.de/redirect/latest/macos/amd64/release/ffmpeg.zip' }
    default { throw "No FFmpeg download configured for target '$Target'." }
}
$exe = if ($Target -like '*windows*') { '.exe' } else { '' }
$dest = Join-Path $PSScriptRoot '../src-tauri/binaries'
$outFile = Join-Path $dest "ffmpeg-$Target$exe"
if (Test-Path $outFile) { Write-Host "$(Split-Path -Leaf $outFile) already present, skipping."; return }

New-Item -ItemType Directory -Force $dest | Out-Null
$work = Join-Path ([IO.Path]::GetTempPath()) "subgen-ffmpeg-$Target"
Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force $work | Out-Null
try {
    $zip = Join-Path $work 'ffmpeg.zip'
    Write-Host "Downloading FFmpeg for $Target ..."
    & $curl -sS -L --fail --retry 5 -o $zip $url
    if ($LASTEXITCODE -ne 0) { throw "FFmpeg download failed (curl exit $LASTEXITCODE)." }
    Expand-Archive -Path $zip -DestinationPath (Join-Path $work 'x') -Force
    $found = Get-ChildItem -Recurse -File (Join-Path $work 'x') | Where-Object { $_.Name -eq "ffmpeg$exe" } | Select-Object -First 1
    if (-not $found) { throw "ffmpeg$exe not found in the download." }
    Move-Item -Force $found.FullName $outFile
    if (-not $onWindows) { chmod +x $outFile }
    Write-Host ("  saved {0} ({1:N0} MB)" -f (Split-Path -Leaf $outFile), ((Get-Item $outFile).Length / 1MB))
}
finally {
    Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
}
