<#
  Builds src-tauri/models/ggml-thonburian-large-v3-q5_0.bin, SubGen's "Large" model:
  Thonburian Whisper (biodatlab/whisper-th-large-v3-combined, Apache-2.0), a Thai
  fine-tune of Whisper Large-v3, converted to whisper.cpp GGML and quantized to q5_0.

  No ready-made GGML file is published, so this converts it (build machine only):
    1. download the Hugging Face checkpoint (~3 GB)
    2. convert with whisper.cpp's convert-h5-to-ggml.py (needs Python 3.10+)
    3. quantize to q5_0 with whisper-quantize (~1 GB)

  Runs on Windows (PowerShell 5.1+) and macOS (PowerShell 7).
  Needs: git, Python 3, CMake and a C++ compiler (Visual Studio Build Tools on
  Windows, Xcode Command Line Tools on macOS).
  Work files go to -WorkDir (default: <temp>/subgen-thonburian) and can be deleted afterwards.

  Usage:  ./scripts/convert-thonburian.ps1 [-WorkDir <dir>] [-Python <python>]
#>
param(
    [string]$WorkDir = (Join-Path ([IO.Path]::GetTempPath()) 'subgen-thonburian'),
    [string]$Python = $(if ($env:OS -eq 'Windows_NT') { 'python' } else { 'python3' }),
    [string]$Output = (Join-Path $PSScriptRoot '../src-tauri/models/ggml-thonburian-large-v3-q5_0.bin')
)

$ErrorActionPreference = 'Stop'
$onWindows = $env:OS -eq 'Windows_NT'
$curl = if ($onWindows) { 'curl.exe' } else { 'curl' }
$repo = 'biodatlab/whisper-th-large-v3-combined'
# whisper.cpp version matching whisper-rs-sys 0.15 (see Cargo.lock), so the file format matches.
$whisperCppTag = 'v1.8.3'
$target = [IO.Path]::GetFullPath($Output)
if (Test-Path $target) { Write-Host "$(Split-Path -Leaf $target) already present, skipping."; return }

New-Item -ItemType Directory -Force $WorkDir | Out-Null
Push-Location $WorkDir
try {
    # 1. Checkpoint files.
    $hf = Join-Path $WorkDir 'hf'
    New-Item -ItemType Directory -Force $hf | Out-Null
    foreach ($f in 'config.json', 'generation_config.json', 'added_tokens.json', 'special_tokens_map.json',
                   'tokenizer_config.json', 'vocab.json', 'merges.txt', 'normalizer.json',
                   'preprocessor_config.json', 'tokenizer.json', 'model.safetensors') {
        $out = Join-Path $hf $f
        if (Test-Path $out) { continue }
        Write-Host "Downloading $repo/$f ..."
        & $curl -L --fail --retry 5 -C - -o "$out.part" "https://huggingface.co/$repo/resolve/main/$f"
        if ($LASTEXITCODE -ne 0) { throw "Download of $f failed (curl exit $LASTEXITCODE)." }
        Move-Item -Force "$out.part" $out
    }

    # 2. whisper.cpp tools and OpenAI's mel filter bank.
    if (-not (Test-Path 'whisper.cpp')) {
        git clone --quiet --depth 1 --branch $whisperCppTag https://github.com/ggml-org/whisper.cpp.git whisper.cpp
        if ($LASTEXITCODE -ne 0) { throw 'git clone of whisper.cpp failed.' }
    }
    $mel = 'openai-whisper/whisper/assets/mel_filters.npz'
    if (-not (Test-Path $mel)) {
        New-Item -ItemType Directory -Force (Split-Path $mel) | Out-Null
        & $curl -L --fail -s -o $mel https://github.com/openai/whisper/raw/main/whisper/assets/mel_filters.npz
        if ($LASTEXITCODE -ne 0) { throw 'Download of mel_filters.npz failed.' }
    }
    # Visual Studio (multi-config) puts binaries in bin/Release; Makefiles/Ninja in bin/.
    $quantize = if ($onWindows) { 'whisper.cpp/build/bin/Release/whisper-quantize.exe' } else { 'whisper.cpp/build/bin/whisper-quantize' }
    if (-not (Test-Path $quantize)) {
        $cmakeArgs = @('-S', 'whisper.cpp', '-B', 'whisper.cpp/build', '-DBUILD_SHARED_LIBS=OFF', '-DCMAKE_BUILD_TYPE=Release')
        if ($onWindows) { $cmakeArgs += @('-DGGML_NATIVE=OFF', '-DGGML_AVX2=ON', '-DGGML_FMA=ON', '-DGGML_F16C=ON') }
        cmake @cmakeArgs | Out-Null
        cmake --build whisper.cpp/build --config Release --target whisper-quantize -j 8 | Out-Null
        if (-not (Test-Path $quantize)) { throw 'Building whisper-quantize failed.' }
    }

    # 3. Convert (Python venv with CPU-only torch) and quantize.
    $venvPython = if ($onWindows) { '.venv/Scripts/python.exe' } else { '.venv/bin/python' }
    if (-not (Test-Path '.venv')) {
        & $Python -m venv .venv
        & $venvPython -m pip install --quiet --disable-pip-version-check torch --index-url https://download.pytorch.org/whl/cpu
        & $venvPython -m pip install --quiet --disable-pip-version-check transformers numpy safetensors
    }
    New-Item -ItemType Directory -Force ggml, (Split-Path -Parent $target) | Out-Null
    & $venvPython whisper.cpp/models/convert-h5-to-ggml.py $hf openai-whisper ggml
    if ($LASTEXITCODE -ne 0) { throw 'Conversion to GGML failed.' }
    & $quantize ggml/ggml-model.bin $target q5_0
    if ($LASTEXITCODE -ne 0) { throw 'Quantization failed.' }
    Write-Host ("  saved {0} ({1:N0} MB)" -f (Split-Path -Leaf $target), ((Get-Item $target).Length / 1MB))
}
finally {
    Pop-Location
}
