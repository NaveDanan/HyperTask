# HyperTask desktop

HyperTask is developed by NaveDanan. The desktop application uses Electron and React, backed by the Rust core in `../rust-lib`.

## Architecture

The renderer sends typed protobuf events over Electron IPC to a Rust child process through an authenticated loopback connection. The core sends notifications and native stream messages for search, AI and upload progress. Icons and translations live in `../resources`; fonts, appearance images and icon-picker data live in `resources/assets`. Built-in icon and color tables are maintained in `src/renderer/icons` and `src/renderer/theme`.

## Development

Install Node.js, Rust 1.85 and the native build dependencies for your platform. On Windows, Visual Studio C++ build tools, LLVM/libclang, pkgconf and vcpkg are needed.

```powershell
npm ci
npm run build:core     # builds rust-lib/electron-core
npm run gen            # regenerate protobuf bindings and event wrappers after Rust changes
npm run dev            # desktop development mode
npm run build          # production build
npm test
npm run typecheck
```

The core build generates Rust and protobuf types; run it before `npm run gen`. The core binary is expected under `../rust-lib/target/<platform>/debug`.

## Windows release

On a Windows x64 build machine with the prerequisites above, install uv and the Visual Studio C++ x64 redistributable files. Run `npm ci` and `npm run build:release:windows` from this directory. If Visual Studio is in a custom location, set `HYPER_VC_CRT_DIR` to its `x64\Microsoft.VC143.CRT` directory. The build writes a setup EXE and a portable ZIP under `dist/windows`.

Then run `npm run build:release:windows:minimal` for the Minimal edition. It copies `dist/windows/win-unpacked` without the bundled LibreOffice (`resources/artifact-runtime/libreoffice`) and Whisper model (`resources/models/whisper-large-v3-turbo-Q8_0.gguf`) and packages the copy as `HyperTask-<version>-windows-x64-Minimal-setup.exe` and `-Minimal.zip` under `dist/windows-minimal`. The Full files are not changed. The Minimal setup moves a Whisper model that an earlier Full setup installed into the profile instead of removing it.

The build machine downloads and verifies the embedded CPython distribution, the locked runtime wheels, the LibreOffice administrative image and both default voice models. The Windows package includes local Visual C++ runtime DLLs for native libraries. The Rust core still links the C runtime statically. Packaging exercises schema generation and copy, edit and layout checks on Word and PowerPoint documents using the bundled renderer with a fresh profile. The build fails if these checks fail.

For an offline PC, install the setup EXE or extract the **entire** ZIP before opening `HyperTask.exe`. Neither Python, uv nor Microsoft Office is required for document generation. Installed Office is preferred for rendering when available. In the Full edition, LibreOffice supplies the fallback. The Full installer includes Silero and multilingual Whisper Large v3 Turbo for offline transcription. The Minimal edition includes only Silero, which detects speech but does not transcribe it: download a speech model in **Settings → Voice** (or keep one from an earlier Full install) before using offline transcription. Other models are optional. Bot requests that need language model inference still require a configured model reachable from that PC, such as a local endpoint. Sending mail requires a working Outlook profile.

LibreOffice is distributed as a separate program under its upstream terms in `resources/artifact-runtime/libreoffice/license.txt`. Its corresponding [source](https://download.documentfoundation.org/libreoffice/src/26.8.3/) and [archive](https://downloadarchive.documentfoundation.org/libreoffice/old/) are provided by The Document Foundation.

## Existing data

The application retains the existing Windows support directory and preference keys to read existing workspaces. Avoid running two applications against the same local data directory simultaneously. For isolated development, set `HYPERTASK_SUPPORT_DIR` to a scratch directory; `HYPERTASK_CORE_BINARY` selects a different core executable.

See [STATUS.md](docs/STATUS.md) for implemented features and known gaps.

## Development JWT login

Run `npm run dev:jwt` for the explicitly opted-in mems01 development authentication helper, or `npm run dev:jwt -- --jwt-file C:\path\to\development.jwt` for another token. It uses isolated desktop data and a real GoTrue session; arbitrary JWTs are not accepted by the normal API. See [development JWT instructions](../../doc/hyper-dev-jwt.md).

## Reusing a file in Hyper-Bot

After a bot creates a copy from a reference file, open the result and choose **Review and save** in the chat or dismiss the offer. The template includes the whole file, including hidden content. All bots on the same local account can use it. Open **Bot files → Templates** to inspect saved files. When memory settings allow, the bot records the template identifier in its notes.

On the next compatible creation request, select a template in chat or choose **Continue without a template**. Word and PowerPoint reuse the original package and check the rewritten text and rendered layout before saving a new file. Excel and PDF creation use the saved design. A template choice applies to that request and format.

## Building an app on an isolated PC

Connect a model endpoint reachable from the PC, such as a server on your local network. In **Apps**, choose the model and, if supported, its reasoning effort beside the send button. The model receives the request and current app design. It can inspect, edit and validate the design. Endpoints without tool support can return a complete design for local validation. If the endpoint is unavailable, choose **Local draft** to start with built-in components.

Use **Link project** to work with project tasks, files and knowledge. **Upload files** keeps attachments on this device, with a limit of 16 MB per file, 40 files and 64 MB per app. The language selector changes the interface and reading direction. Your own labels, files and saved entries keep their original text.

## Outlook email signatures

Open **Settings → Connections → Microsoft Outlook** with classic Outlook running. **Send email with signatures** is on by default. HyperTask imports signatures once per HyperTask user and sending mailbox, when you first visit the panel or prepare bot mail. It reads local Outlook HTML and text signatures plus the active default when Outlook supplies it. Cloud-only alternatives can be missing. If the default is unclear, choose **Set as default**. Edits stay on this PC and leave Outlook's own signatures unchanged.

Place the cursor in the signature and use **Add image** or paste a PNG or JPEG. Select the picture and drag any corner to resize it while keeping its proportions. With the picture focused, the arrow keys adjust its width. Hold Shift for larger steps. To reposition it, choose **Move**, put the cursor where the picture should go and choose **Place here**. The selection also offers **Replace** and **Remove image**.

Each signature can contain up to four images. HyperTask resizes local uploads of up to 8 MB and 16 megapixels and embeds them in outgoing HTML mail. Imported signatures keep basic formatting, supported links and small local or embedded PNG and JPEG images. HyperTask skips remote images, scripts and complex Office layout.

Bot mail uses your default signature for new messages, replies, forwards and drafts. Review the signature text, link destinations and image count on the approval card. If the signature changes before delivery, the request needs fresh approval.
