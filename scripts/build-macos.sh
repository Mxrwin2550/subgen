#!/usr/bin/env bash
# Builds SubGen for macOS (run on a Mac). Produces a .app and a .dmg in
# src-tauri/target/release/bundle/{macos,dmg}/.
#
# Needs: Xcode Command Line Tools (xcode-select --install), Rust (rustup),
# Node.js, CMake (brew install cmake), PowerShell 7 and Python 3 for the models
# (brew install --cask powershell; python3 ships with the Command Line Tools).
#
# Usage: ./scripts/build-macos.sh
set -euo pipefail
cd "$(dirname "$0")/.."

# src-tauri/.cargo/config.toml holds Windows/MSVC compiler flags; Cargo's [env]
# doesn't override variables that are already set, so set the macOS ones here.
export CMAKE_C_FLAGS_RELEASE="-O3 -DNDEBUG"
export CMAKE_CXX_FLAGS_RELEASE="-O3 -DNDEBUG"
export GGML_NATIVE=OFF
if [[ "$(uname -m)" == "arm64" ]]; then
  # Apple Silicon: NEON is always available; x86 SIMD flags don't apply.
  export GGML_AVX=OFF GGML_AVX2=OFF GGML_FMA=OFF GGML_F16C=OFF
else
  # Intel Macs: same AVX2 baseline as the Windows build.
  export GGML_AVX=ON GGML_AVX2=ON GGML_FMA=ON GGML_F16C=ON
fi

if [[ ! -f src-tauri/models/ggml-small-q5_1.bin || ! -f src-tauri/models/ggml-thonburian-large-v3-q5_0.bin ]]; then
  pwsh -NoProfile -File scripts/fetch-models.ps1
fi
pwsh -NoProfile -File scripts/fetch-ffmpeg.ps1

npm ci
npx tauri build --bundles app,dmg
