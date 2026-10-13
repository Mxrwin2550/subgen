# SubGen

Offline video → subtitle (.srt) editor for **Thai and English**, for Windows and macOS.
Transcribes on your computer with Whisper (no internet, no upload), lets you fix text and
timing, then save the `.srt` or drag it straight into CapCut.

## Download & install

Get the installer for your computer from the project's **Releases** page (or from the
latest run on the **Actions** tab):

| Computer | File |
|---|---|
| Windows 10/11 (64-bit) | `SubGen_x.y.z_x64-setup.exe` |
| Mac with Apple Silicon (M1–M4) | `SubGen_x.y.z_aarch64.dmg` |
| Mac with Intel processor | `SubGen_x.y.z_x64.dmg` |

The download is about 1.2 GB because both speech models are included; after installing,
SubGen works fully offline.

### Windows
1. Run the `.exe`. It installs for your account (no admin needed).
2. If Windows shows **"Windows protected your PC"**, click **More info → Run anyway**
   (shown because the app isn't code-signed).

### macOS (11 Big Sur or newer)
1. Open the `.dmg` and drag **SubGen** into **Applications**.
2. The first time, macOS blocks it because it isn't notarized by Apple:
   - Open SubGen once (it will be refused), then go to **System Settings → Privacy &
     Security**, scroll down and click **Open Anyway** next to SubGen.
   - Or, in Terminal: `xattr -cr /Applications/SubGen.app`
3. After that it opens normally.

### Requirements
- Windows: a CPU with AVX2 (practically any Intel/AMD from ~2013 on).
- macOS 11+, Apple Silicon or Intel.
- ~1.3 GB disk, 8 GB RAM recommended.
- A 5-minute Thai video takes roughly 2–3× its length to transcribe with **Large**
  (depends on the computer).

## Using SubGen
1. **Upload video** (MP4, MOV, MKV, AVI, WMV, MPEG, WEBM and more, up to 5 minutes) or drop
   it on the window. Videos the app window can't play directly get a quick preview copy.
2. Choose **Model** (Large for Thai, Small for fast English) and **Language**, then **Transcribe**.
3. Fix the transcript: click a line's text to edit it; click elsewhere on a line to select it,
   then adjust timing in the **Line** panel or press Delete/Backspace to remove it;
   **+** adds a line. Undo: Ctrl+Z (⌘Z on Mac).
4. **Confirm**, then **Save .srt**, or drag the `.srt` chip into CapCut.

## Building from source
Models and FFmpeg aren't stored in git; the scripts download/convert them (~1.3 GB).

**Windows** (Rust, Node.js, Visual Studio C++ Build Tools, CMake, LLVM, Python 3):
```powershell
./scripts/fetch-models.ps1
./scripts/fetch-ffmpeg.ps1
npm ci
npm run tauri build      # → src-tauri/target/release/bundle/nsis/
```

**macOS** (Xcode Command Line Tools, Rust, Node.js, CMake, PowerShell 7, Python 3):
```bash
./scripts/build-macos.sh # → src-tauri/target/release/bundle/dmg/
```

**Both, automatically:** the GitHub Actions workflow in `.github/workflows/build.yml` builds
all three installers on GitHub's Windows and Mac machines.

## Credits
- [whisper.cpp](https://github.com/ggml-org/whisper.cpp) (MIT) via whisper-rs
- [Thonburian Whisper](https://huggingface.co/biodatlab/whisper-th-large-v3-combined)
  by biodatlab (Apache-2.0), the Thai model behind "Large"
- OpenAI Whisper Small (MIT)
- [FFmpeg](https://ffmpeg.org) (GPL build, bundled as a separate program; source at
  ffmpeg.org) for less common video formats, via the builds of gyan.dev (Windows) and
  ffmpeg.martin-riedl.de (macOS)
- [Symphonia](https://github.com/pdeljanov/Symphonia) (MPL-2.0) for audio decoding
- Built with [Tauri](https://tauri.app) and [Svelte](https://svelte.dev)
