# Composer progress

- Read shared picker, model routing, Apps request and Hyper-Bot attachment handling.
- Confirmed effort uses the existing encoded model selection, compatible with stored settings.
- Implementing grouped model rows, effort glyphs, exact Claude/MAI catalogue, shared file-drop overlay and Apps attachments.

- Implemented exact Claude/MAI efforts and defaults; provider-grouped picker with current effort bars and per-model session memory.
- Added Apps file/image attachment button, paste/drop, chips/thumbnails and minimal IPC uploads validation/pass-through.
- Added shared window-level file drag overlay with depth tracking and reduced-motion support.
- Typecheck passed; focused tests 54/54 passed; build passed. Full suite and real Electron proof in progress (scratch PID 20316, port 9372).

- Real Hyper-Bot success: claude-opus-5.5 at Low returned COMPOSER_OK without 400.
- Full suite: 3502 passed, 63 skipped, 7 failures in untouched artifact-runtime / reflection timing / Outlook script tests. Detailed logs in composer-vitest.log.
- Real CDP drag found first file-bearing event may be dragover; added recovery. Rebuilt successfully; refreshing scratch instance for final screenshots.

- Real CDP proof: file-drop overlays visible on Hyper-Bot and Apps; Apps receives brief.txt + header.png, rendering file chip and image thumbnail.
- Hebrew RTL picker/chips and light/dark UI visually inspected. Fixed LTR file-size units in RTL.
- Found kept-mounted tabs; added active-tab ownership to global drag listeners and a regression check. Focused tests remain 55/55 passing.
- Owner-use guard: port 9372 / PID 38344 received the prompt "build it" and began an Apps build without agent input. Stopped driving that instance; informed parent. Leave that instance available to owner.

- Final verification: npm run typecheck PASS; npm run build PASS; focused vitest 7 files / 55 tests PASS (includes per-model effort restore, active-tab drop isolation, dragover recovery and byte-for-byte Apps upload pass-through).
- Full vitest run: 344 passed files, 13 skipped files, 5 failed files; 3502 passed / 63 skipped / 7 failed tests. Four failures were vendored artifact-runtime uv/PyPI certificate errors; two reflection scheduling assertions and one PowerShell timeout were in untouched files. Follow-up of the latter three files: 288 passed / 4 failed (runtime reflection plus three Outlook timeouts); HyperBotCapabilities passed on rerun.
- No new transport field. Apps already sends the model selection as hyper:v1:<endpoint>:<effort>:<fast>:<id>; harness must use hyperRouteModel / engine selection so effort reaches reasoning.effort or reasoning_effort. HyperAppsIpc now validates optional uploads with HyperBotUploads. HyperAppsPage passes uploads, accepts build(uploads) and returns true on success to clear chips. New harness must consume request.uploads.
- Final active-tab and RTL-unit fixes were built/tested; no browser reload was performed after owner took over. Scratch instance port 9372 / PID 38344 was left running for the owner rather than interrupted.

## Real Electron screenshots

All paths below are under D:/HyperQA-56-composer/. Inspected at full size for spacing, truncation, alignment, theme and RTL.

| File | Proof |
| --- | --- |
| bot-picker-en.png | Shared searchable picker open in Hyper-Bot, OpenAI provider group and effort summaries |
| claude-efforts-en.png | Claude Opus Low, Medium, High, Extra High, Maximum; High default |
| mai-efforts-en.png | MAI Flash Low through Maximum; Medium default |
| bot-claude-low-success.png | Selected Claude Opus Low and real COMPOSER_OK response |
| bot-drop-en.png | Native CDP file drag, dashed inset overlay and centered attachment pill |
| apps-picker-en.png | Same picker in Apps with current model check |
| apps-claude-efforts-en.png | Apps Claude effort menu and composer effort control |
| apps-drop-en.png | Apps native CDP file drag overlay |
| apps-attachments-en.png | File chip and image thumbnail attached to Apps composer |
| apps-picker-he-dark.png | Hebrew RTL picker, Anthropic group, selected Claude and localized efforts |
| apps-attachments-he-dark.png | Hebrew RTL file/image chips and composer |
| apps-he-light.png | Hebrew light theme; owner has begun typing build it |

Do not use apps-picker-he-light.png or apps-drop-he-light.png as picker/drop proof: the owner-use guard stopped those actions, so those captures only show the underlying composer.

## Changed files

- [.qa/composer-progress.md](D:/Projects/HyperTask/.claude/worktrees/pr56-composer/.qa/composer-progress.md)
- [frontend/electron/src/main/HyperAppsIpc.ts](D:/Projects/HyperTask/.claude/worktrees/pr56-composer/frontend/electron/src/main/HyperAppsIpc.ts)
- [frontend/electron/src/renderer/components/HyperFileDropOverlay.css](D:/Projects/HyperTask/.claude/worktrees/pr56-composer/frontend/electron/src/renderer/components/HyperFileDropOverlay.css)
- [frontend/electron/src/renderer/components/HyperFileDropOverlay.test.tsx](D:/Projects/HyperTask/.claude/worktrees/pr56-composer/frontend/electron/src/renderer/components/HyperFileDropOverlay.test.tsx)
- [frontend/electron/src/renderer/components/HyperFileDropOverlay.tsx](D:/Projects/HyperTask/.claude/worktrees/pr56-composer/frontend/electron/src/renderer/components/HyperFileDropOverlay.tsx)
- [frontend/electron/src/renderer/components/HyperModelPicker.css](D:/Projects/HyperTask/.claude/worktrees/pr56-composer/frontend/electron/src/renderer/components/HyperModelPicker.css)
- [frontend/electron/src/renderer/components/HyperModelPicker.tsx](D:/Projects/HyperTask/.claude/worktrees/pr56-composer/frontend/electron/src/renderer/components/HyperModelPicker.tsx)
- [frontend/electron/src/renderer/components/HyperUploadChips.css](D:/Projects/HyperTask/.claude/worktrees/pr56-composer/frontend/electron/src/renderer/components/HyperUploadChips.css)
- [frontend/electron/src/renderer/components/HyperUploadChips.tsx](D:/Projects/HyperTask/.claude/worktrees/pr56-composer/frontend/electron/src/renderer/components/HyperUploadChips.tsx)
- [frontend/electron/src/renderer/features/hyper-apps/HyperAppComposer.tsx](D:/Projects/HyperTask/.claude/worktrees/pr56-composer/frontend/electron/src/renderer/features/hyper-apps/HyperAppComposer.tsx)
- [frontend/electron/src/renderer/features/hyper-apps/HyperAppModels.test.tsx](D:/Projects/HyperTask/.claude/worktrees/pr56-composer/frontend/electron/src/renderer/features/hyper-apps/HyperAppModels.test.tsx)
- [frontend/electron/src/renderer/features/hyper-apps/HyperAppsPage.test.tsx](D:/Projects/HyperTask/.claude/worktrees/pr56-composer/frontend/electron/src/renderer/features/hyper-apps/HyperAppsPage.test.tsx)
- [frontend/electron/src/renderer/features/hyper-apps/HyperAppsPage.tsx](D:/Projects/HyperTask/.claude/worktrees/pr56-composer/frontend/electron/src/renderer/features/hyper-apps/HyperAppsPage.tsx)
- [frontend/electron/src/renderer/features/hyper-bots/HyperBotComposer.tsx](D:/Projects/HyperTask/.claude/worktrees/pr56-composer/frontend/electron/src/renderer/features/hyper-bots/HyperBotComposer.tsx)
- [frontend/electron/src/renderer/i18n/areas/HyperBots.en-US.json](D:/Projects/HyperTask/.claude/worktrees/pr56-composer/frontend/electron/src/renderer/i18n/areas/HyperBots.en-US.json)
- [frontend/electron/src/renderer/i18n/areas/HyperBots.he.json](D:/Projects/HyperTask/.claude/worktrees/pr56-composer/frontend/electron/src/renderer/i18n/areas/HyperBots.he.json)
- [frontend/electron/src/shared/HyperModels.ts](D:/Projects/HyperTask/.claude/worktrees/pr56-composer/frontend/electron/src/shared/HyperModels.ts)
- [frontend/electron/src/shared/HyperReasoning.test.ts](D:/Projects/HyperTask/.claude/worktrees/pr56-composer/frontend/electron/src/shared/HyperReasoning.test.ts)
- [frontend/electron/src/shared/HyperReasoning.ts](D:/Projects/HyperTask/.claude/worktrees/pr56-composer/frontend/electron/src/shared/HyperReasoning.ts)
