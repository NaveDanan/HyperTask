# HyperTask desktop

HyperTask is developed by NaveDanan. The desktop application uses Electron and React, backed by the Rust core in `../rust-lib`.

## Architecture

The renderer sends typed protobuf events over Electron IPC to a Rust child process through an authenticated loopback connection. The core sends notifications and native stream messages for search, AI and upload progress. Icons and translations live in `../resources`; fonts, appearance images and icon-picker data live in `resources/assets`. Built-in icon and color tables are maintained in `src/renderer/icons` and `src/renderer/theme`.

## Development

Install Node.js, Rust 1.85 and the native build dependencies for your platform. On Windows, Visual Studio C++ build tools, LLVM/libclang, pkgconf and vcpkg are needed.

```powershell
npm install
npm run build:core     # builds rust-lib/electron-core
npm run gen            # regenerate protobuf bindings and event wrappers after Rust changes
npm run dev            # desktop development mode
npm run build          # production build
npm test
npm run typecheck
```

The core build generates Rust and protobuf types; run it before `npm run gen`. The core binary is expected under `../rust-lib/target/<platform>/debug`.

## Windows release

On a Windows x64 build machine with the prerequisites above, run `npm install` and `npm run build:release:windows` from this directory. The build downloads and verifies the pinned Silero voice-activity model, builds the release Rust core with the C runtime linked in (so the app runs without the Visual C++ Redistributable) and writes a setup EXE and a portable ZIP under `dist/windows`.

The setup includes no speech model, only Silero under `resources/models`. A fresh profile selects the multilingual Whisper Large v3 Turbo model for local voice input and downloads it in **Settings → Voice**. Setups up to 0.12.1 included that model; when one of those installs is upgraded, the setup first moves the included models into the profile (`%APPDATA%\HyperTask\hyper-voice\models`), so they are not downloaded again (`resources/HyperInstaller.nsh`). To use the portable build, extract the entire ZIP and open `HyperTask.exe` in the extracted folder; to use the model in an older portable folder, choose **Settings → Voice → Folder of models…** and pick that folder's `resources\models`.

## Existing data

The application retains the existing Windows support directory and preference keys to read existing workspaces. Avoid running two applications against the same local data directory simultaneously. For isolated development, set `HYPERTASK_SUPPORT_DIR` to a scratch directory; `HYPERTASK_CORE_BINARY` selects a different core executable.

See [STATUS.md](docs/STATUS.md) for implemented features and known gaps.

## Development JWT login

Run `npm run dev:jwt` for the explicitly opted-in mems01 development authentication helper, or `npm run dev:jwt -- --jwt-file C:\path\to\development.jwt` for another token. It uses isolated desktop data and a real GoTrue session; arbitrary JWTs are not accepted by the normal API. See [development JWT instructions](../../doc/hyper-dev-jwt.md).
