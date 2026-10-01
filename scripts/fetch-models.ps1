<#
  One-time preparation of the Whisper GGML models into src-tauri/models.
  The app itself never downloads anything; this runs on the build machine only.

  Both models are bundled into every build, so a build needs both:
    small  ggml-small-q5_1.bin               downloaded ready-made from ggerganov/whisper.cpp
    large  ggml-thonburian-large-v3-q5_0.bin converted from biodatlab/whisper-th-large-v3-combined
                                             (Thonburian Whisper) by convert-thonburian.ps1

  Usage:
    ./scripts/fetch-models.ps1                 # Small and Large
    ./scripts/fetch-models.ps1 -Models small   # just one
#>
param(
    [string[]]$Models = @('all')
)

$ErrorActionPreference = 'Stop'
# Runs on Windows PowerShell 5.1 and on PowerShell 7 (macOS: brew install --cask powershell).
$curl = if ($env:OS -eq 'Windows_NT') { 'curl.exe' } else { 'curl' }

# Forward slashes work on both Windows and macOS.
$dest = Join-Path $PSScriptRoot '../src-tauri/models'
New-Item -ItemType Directory -Force $dest | Out-Null
if ($Models -contains 'all') { $Models = @('small', 'large') }

foreach ($m in $Models) {
    switch ($m.ToLower()) {
        'small' {
            $file = 'ggml-small-q5_1.bin'
            $target = Join-Path $dest $file
            if (Test-Path $target) { Write-Host "$file already present, skipping."; continue }
            Write-Host "Downloading $file ..."
            $tmp = "$target.part"
            # curl ships with Windows 10+ and macOS, and resumes interrupted downloads (-C -).
            & $curl -L --fail --retry 3 -C - -o $tmp "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/$file"
            if ($LASTEXITCODE -ne 0) { throw "Download of $file failed (curl exit $LASTEXITCODE)." }
            Move-Item -Force $tmp $target
            Write-Host ("  saved {0} ({1:N0} MB)" -f $file, ((Get-Item $target).Length / 1MB))
        }
        'large' {
            & (Join-Path $PSScriptRoot 'convert-thonburian.ps1')
        }
        default { throw "Unknown model '$m'. Use: small, large, all" }
    }
}
