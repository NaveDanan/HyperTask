# HyperTheatre app capabilities

Version 3 apps (HyperTheatre) run in a sandboxed frame with no network and no file system. Everything outside the
frame that an app may do goes through a **capability**: a small, self-contained module that declares its methods in a
contract, implements them in the main process, and exposes them to app code through the `hyper` SDK. A shared core,
the **capability host**, does everything a capability should not repeat: sessions, permission questions, stored
answers, recent-click checks, draft and preview rules, time limits, cancellation, moving bytes, Save app / Cancel /
Delete, and account changes. The frame itself never reaches the network, but an app the person allows to reach a web
address can send data there through the internet capability (section 11).

This document is the contract for writing a capability. Paths are under `frontend/electron/`.

## 1. Files

Each capability `<N>` (`Files`, `Database`, `Documents`, `Vision`, `Ai`, `Reminders`, `Data`, `Internet`; ids
`files database documents vision ai reminders data internet`) owns exactly these files:

| File | Holds |
|---|---|
| `src/shared/HyperAppCapabilities/HyperApp<N>Contract.ts` | the contract (section 2) |
| `src/main/HyperAppCapabilities/HyperApp<N>.ts` | the main-process module (section 3) |
| `src/renderer/features/hyper-theatre/runtime/capabilities/HyperAppSdk<N>.tsx` | the SDK exports (section 7) |
| `src/renderer/i18n/areas/HyperAppsCap<N>.{en-US,he}.json` | host strings, keys `hyperApps.cap.<id>.*` |
| `src/shared/HyperAppCapabilities/notices/<id>.md` | third-party notices, when the capability bundles a dependency |

`HyperApp{Database,Document,Vision}Worker.ts` exist as empty worker entries already listed in `electron.vite.config.ts`.

The core files (`HyperAppCapability.ts`, `HyperAppCapabilityIndex.ts`, `HyperAppHost.ts`, `HyperAppGrants.ts`,
`HyperAppTransfer.ts`, `HyperAppMain.ts`, `HyperAppMainIndex.ts`, `HyperAppSdkIndex.ts`, `HyperAppInvoke.ts`, the
forwarder, consent bar and access panel) list every capability already. A capability edits none of them. If it
needs something the core lacks, that is a separate core change that lands first.

## 2. Contract

```ts
export const hyperAppReminders = hyperAppContract({
  id: 'reminders',
  methods: {
    'remind.set': { args: z.strictObject({ key: z.string().max(80), at: z.number(), title: z.string().max(80) }) },
  },
  concurrency: 4,          // optional: calls of this capability running at once, across all apps
  manifest: [{ name: 'useReminders', signature: 'useReminders(): {items, set(key, {at, title}), remove(key)}' }],
  prompt: 'Reminders: ...',  // model rules, one block
  aliases: { notify: 'useReminders' },            // optional: names the model may guess -> the real export
  packageHints: [[/^node-cron$/, "Use useReminders() from 'hyper'."]],  // optional
  keys: { useTable: 'db:' },                       // optional: saved-data hooks and their key prefix
  mock: { 'remind.set': (args, state) => true },   // checker stand-in, see below
});
```

- **Method names** are `<area>.<verb>` (`/^[a-z]+\.[a-zA-Z]+$/`), unique across capabilities, and never one of the
  ten version 1 bridge methods (`context`, `storage.get|set|delete`, `files.list|read|pick`, `project.tasks|files|read`)
  or the reserved `host.*`.
- **`args`** is a zod schema; the host parses every call with it. Use `z.strictObject`. A Blob argument is
  `hyperAppBytes(maxBytes)`; an oversized Blob answers `tooLarge`.
- **`timeoutMs`** limits running time (default 30 s, `0` = none). Waiting for the person or for a concurrency lane
  does not count. **`jsonBytes`** limits the JSON part of the arguments in UTF-8 bytes (default 2 MiB, at most 16 MiB; Blobs do not
  count).
- **`manifest`** entries become exports of the `hyper` module. `hidden: true` keeps an export working but out of the
  model's list.
- **`mock`** is turned into source text for the checkers' host page, so it must be a self-contained arrow function:
  no imports, no outer variables. It is called as `(args, state, method)`: `state` is one object per capability that lives
  as long as the checker page, and `method` names the method, so one function can serve several.
  Returning `undefined` answers `null`; returning `{hyperRefusal: code}` refuses the call with that code in the
  rehearsal. The rehearsal may start `state` with data (attached sheets, sample rows, sample files): read it from
  `state`, never from a closure.
- A method declared in a contract is **served**: the host requires a handler for it, and the app client builds
  `hyper.<area>.<verb>` for it. Declaring a method is what switches it on in apps (section 6).

## 3. Main module

```ts
export const hyperAppRemindersMain = hyperAppMain(hyperAppReminders, services => ({
  handlers: {
    'remind.set': {
      permission: () => ({ ask: 'once', grant: 'notify', label: { key: 'hyperApps.cap.reminders.grant' },
        card: { title: { key: 'hyperApps.cap.reminders.ask', values: {} } }, gesture: { ms: 300_000, on: 'prompt' } }),
      draft: (args, call) => { call.memory.set(args.key, args); return true; },
      preview: 'refuse',
      async run(args, call, prepared) { /* ... */ return true; },
    },
  },
  start({ dir }) {}, stop() {}, forget: async app => {}, revoked: async (app, grant) => {},
  panel: async app => [], act: async (app, row, action, value) => {},
}));
```

### Handler

| Field | Meaning |
|---|---|
| `permission` | `'silent'`, or a function of `(args, call)` returning a **need** or `null` (nothing needed) |
| `draft` | while the app is being edited: `'run'`, `'refuse'` (answers `notInPreview`), or a function that simulates the effect and whose result is the reply |
| `preview` | while a build streams or the app is unpublished: same choices; preview never asks |
| `run(args, call, prepared)` | does the work; may return `HyperAppBytes` anywhere in its value |

A handler declares what it needs and never checks permission itself. It checks `call.signal` after every wait (a
dialog, the network, a worker) and before every side effect.

### Needs

| Need | The host |
|---|---|
| `{ask:'never', gesture:{ms, on:'call'}}` | asks nothing; refuses with `needsClick` unless the person clicked in the app within `ms` |
| `{ask:'once', grant, label, card, gesture?}` | asks once per app with `card`; stores the answer under `grant` (`label` names it in the access panel) |
| `{ask:'every', card, gesture?, share?}` | asks with `card` for every call; calls waiting with the same `share` key share one card and its answer, and nothing is stored |

`gesture.on: 'call'` requires the recent click for every call; `'prompt'` only when a question would be shown.
A click, Enter or Space, or a file dropped on the app counts; only events the browser marks as the person's do.
`prepared` is passed to `run` unchanged (for example, what the card showed). The card's third button
(`card.other`) runs the call with `call.answer === 'other'`.

Calls waiting on the same grant share one card. Closing the card (or Save app while it shows) answers the call `dismissed` and stores nothing.

### Call context (`HyperAppCall`)

`appId`, `key`, `dir` (the app's folder), `draft` (the draft's staging folder), `accountDir`, `sessionId`, `name`
(the method), `appName`, `locale`, `mode`, `workspaceId`, `tmp` (a scratch folder removed with the session),
`signal`, `answer`, `memory` (per-app memory of the current draft), `progress({fraction?, label?, data?})`,
`emit(event, data)` (to every open session of the app), `granted(prefix)` (allowed grants starting with `prefix`),
`usage()` (bytes used by the app across capabilities).

`signal` aborts on cancel, session close, timeout, revoke of the grant the call used, Save app / Cancel / Delete
(after a 5 s grace), account switch and quit.

### Lifecycle hooks

`commit`, `discard`, `forget`, `revoked` and `act` get the store with `emit(event, data)`, which reaches every open
session of the app (none during Delete and quit, which close them first).

| Hook | When |
|---|---|
| `commit(app)` | Save app: make the draft's state the app's. Safe to retry |
| `discard(app)` | Cancel, reload or close of an unsaved draft, and quit or account switch (the core then deletes `app.draft`) |
| `dirty(app)` | whether the draft holds unsaved changes (drives the unsaved-changes guard) |
| `forget(app)` | the app was deleted: remove state kept outside `app.dir` |
| `usage(app)` | bytes on disk |
| `revoked(app, grant)` | a stored answer was removed in the access panel |
| `panel(app, locale)` / `act(app, row, action, value?)` | rows and actions in the access panel, in the panel's language. When the files section has rows, Delete offers "Save files first", which calls `act(app, '*', 'saveAll')` on the files capability; an `act` that throws shows a failure (except `cancelled`, which shows nothing), so `saveAll` copies every file it can and then throws `notAllSaved` when it did not save every file (the panel says some files were not saved) |
| `start({dir})` / `stop()` | an account is signed in / quit or account switch |

### Services (`HyperAppServices`)

`supportDirectory`, `request` (the core), `botIdentity`, `currentSpace`, `contacts`, `unprotect`, `fetch`,
`reservedHosts` (hosts an app may never reach), `window`, `openApp(workspaceId, appId)`.

## 4. Storage

```
<support>/hyper_apps/<account>/<workspace>/<appId>/   the app's folder (app.dir); grants.json lives here
<support>/hyper_apps/.staging/<account>/<workspace>/<appId>/   the draft (app.draft); wiped at start
<support>/hyper_apps/.staging/sessions/<id>/{tmp,up}/   per-session scratch and uploads
<support>/hyper_apps/.trash/                           folders of deleted apps, removed in the background
```

`<account>` and `<workspace>` are the first 32 hex digits of a SHA-256 of the signed-in account and the workspace id.
Delete writes a `.deleted` marker before anything else, so an interrupted delete is finished at the next start.

## 5. Modes

| Mode | When | Asks | Writes |
|---|---|---|---|
| `saved` | the published app | yes | the app's own state |
| `draft` | being edited, not saved | yes; a new answer lasts for the draft and is stored on Save app; stored answers count | staged, made real by `commit` |

Save app, Cancel and Delete each end the current draft. A draft call that arrived, or whose upload began, before one
of them finished is answered `cancelled` and never reaches a handler, so a capability never sees a call from an
ended draft. The draft is also dropped when the window that wrote it reloads or closes, and on quit or account switch.
| `preview` | a build is streaming or the app is unpublished | never (`notInPreview`) | a throwaway place |

## 6. Bridge and bytes

The frame and the host renderer talk over `postMessage` (bridge version 1, additive). A version 3 app's client gets
`hyper.invoke(method, args, {signal?, onEvent?})` and one function per served method, `hyper.<area>.<verb>(args, options)`.
Versions 1 and 2 keep their ten methods and get nothing new; any other method answers `unavailable`.

The SDK's `can` booleans (for example `can.saveFile`) read whether these functions exist, so a control appears only
when this HyperTask serves its method.

- No client timer: the host answers every call, including a cancel. Aborting `signal` sends `host.cancel`.
- `onEvent` receives `progress({data})`; `hyper.on(event, listener)` receives `emit` events.
- Blobs travel as Blobs: the host renderer uploads them to main in 8 MiB slices before the call and reads result
  bytes back the same way. A Blob may be up to 1 GiB; a session may stage up to 2 GiB and needs 1 GiB of free disk
  beyond that. Main only ever sees `HyperAppBytes` it staged itself; app data cannot name a file. Results not read to
  the end may hold up to 1 GiB per session: a result that does not fit answers `busy` (`tooLarge` when it never could),
  and the host renderer gives back a result it stops reading. That refusal comes after the handler ran, so a method
  that changes something and returns Blobs must be safe to call again.
- The JSON part of a message is capped at 16 MiB, counted in UTF-8 bytes by the host renderer and by main. Calls in
  flight may hold 64 MiB of JSON together, across the apps in one host window and in main; past that a call answers `busy`.
- Before app code runs, the client hands the host a MessagePort that reports trusted pointer presses and Enter/Space,
  so the host knows when the person last acted in the app. The client takes the port's `postMessage` and the key
  reader before app code runs, so app code cannot reach the port or make other keys count. The host measures a
  call's click age when the call arrives, before its upload.

## 7. SDK

`HyperAppSdk<N>.tsx` exports `export const sdk = { ... }`; `HyperAppSdkIndex.ts` merges every capability into the
`hyper` module. SDK files must not import a contract (that would pull zod into the frame bundle).

- Call methods with `hyperInvoke(method, args, options)` from `HyperAppInvoke.ts`; listen with `hyperOn(event, listener)`.
- `hyperInvokeToast(error)` shows localized text for core error codes; a capability shows its own codes itself.
- In-frame strings live in a local `{en, he}` object in the SDK file. In-frame styles go in a `.css` next to it,
  using `--hy-*` tokens.
- `hyperFileBlob(source, name)` (from `HyperAppSdkFiles.tsx`) turns a file, an attachment, a canvas, bytes or text
  into a Blob for a method argument.

## 8. Errors

A failed call answers `{ok:false, error:<code>}` and the SDK rejects with an Error whose `code` is that code. Core codes:

| Code | Meaning |
|---|---|
| `unavailable` | method not served here, session gone, or signed out / workspace changed. When main closes a session (quit, account switch) it tells the window, and the next call opens a new one |
| `badRequest` | the arguments failed the schema or the message was malformed |
| `denied` | the person refused, or a stored refusal |
| `dismissed` | the person closed the card without answering; nothing is stored, and the SDKs show nothing |
| `needsClick` | the method needs a recent click in the app |
| `notInPreview` | not available while the app is being built or edited |
| `busy` | too many calls at once, the calls in flight already hold 64 MiB of JSON, or the session's results not read yet leave no room for this one |
| `tooLarge` | a Blob or the JSON is over the limit |
| `diskFull` | not enough free disk to stage the bytes |
| `cancelled` | the call was cancelled or the app closed |
| `timeout` | the method ran past its time limit |
| `failed` | anything unexpected (details go to the log, not to the app) |

A capability adds its own codes freely (`throw new HyperAppError('dbFull')`).

## 9. Checkers and the model

- `hyperAppMockScript()` answers every capability method from the contracts' mocks in both checkers' host pages
  (the classic checker in `HyperAppCheck.ts` and the HyperTheatre rehearsal in `HyperTheatreCheck.ts`). A mock's
  value, a Blob included, is posted to the app as it is. Checkers never run main handlers.
  `hyperAppMockScript(seed)` starts capability states from `seed` by capability id (`{"hyper:blob": base64, type}` values
  become Blobs), and `hyperMock.state(id)` reads one back.
- The rehearsal (docs/HYPER_THEATRE.md section 11) seeds the stand-ins: `documents` with the attached sheets the real
  worker read, `database` with sample rows in the tables the app created, `files` with two library files.
- `hyperAppPromptRules()` joins every contract's `prompt`; hidden manifest entries are left out of the model's list.
- The compiler merges `aliases`, `packageHints` and `keys`. A literal first argument of a `keys` hook joins the app's
  saved keys as prefix + name, like `useCollection`.

## 10. Host interface

The access panel (the shield button on an app) lists what the app may do, the disk it uses, the answers it was given
with Remove access / Ask again (answers given while editing are marked as not saved yet, and the panel is open while
editing too), and each capability's `panel` rows. It says "No internet access" unless the app may reach the internet; an AI model
allowed at a host off this computer counts, and the line names that host. The consent bar above the frame shows one question
at a time per app, with buttons that ignore clicks for the first 600 ms. While a call shows progress there, the bar
offers Cancel, which stops that call as the app's own cancel would. A notification for an app in another workspace
says which workspace holds it instead of opening it.

## 11. Capabilities

| Capability | Adds |
|---|---|
| database | A per-app SQLite database (`node:sqlite` in `HyperAppDatabaseWorker.ts`), silent. `db.schema {table, fields}` creates what is missing and changes nothing else; `db.query {table, where?, search?, orderBy?, limit?, offset?, totals?}` -> `{rows, total}` or `{count, sums, groups, more}`; `db.write {table, ops}` adds, updates, removes and clears in one transaction and emits `db.changed {table}`. Names map to generated SQL identifiers and every value is bound, so no app text reaches SQL. Field types `text number date boolean list`; a boolean also takes `TRUE`/`FALSE` text in any case and a list JSON array text, so an exported sheet imports back. Removed records give their room back (incremental auto_vacuum; an older file is rebuilt once when opened). The SDK runs one table's changes one after another, so a loop of add, update or remove stays under the 32 calls a window may have open. Saved: `<app>/data.db`; draft: a copy made at the first change, moved over the saved file on Save app (saved-mode writes are refused with `appEditing` while it exists); preview: a throwaway copy per session. Save app, Cancel and Delete data emit `db.changed {table: null}`, so open windows read again. SDK `useTable`, `useTotals`. Limits 100 MB, 20 tables, 60 fields, 64 KB per row, 500 rows per page, 1,000 changes per write. Errors `badName badType badValue badQuery unknownField duplicateId rowTooLarge tooManyTables tooManyFields dbFull dbQueryTooLarge appEditing`. Panel: record count (of the draft copy while the app is being edited, saying unsaved changes go too) and Delete data (confirmed) |
| files | `files.save {name, data}` -> `{saved, name?}`: the system Save dialog, needs a recent click, refused in preview. Allowed types are checked on the final chosen path: `pdf xlsx docx pptx csv tsv txt md json xml ics vcf png jpg jpeg webp gif mp3 wav mp4 webm zip`. CSV and TSV cells that would start a formula are neutralised. Never inside HyperTask's own data. The file is marked as downloaded on Windows and never opened. Errors `unsupportedType notHere fileTooLarge`. With `{name, id}` instead of `data` it copies a file the app keeps. The app's file library: `library.list` -> files `{id, name, type, size, createdAt, modifiedAt}`; `library.put {name?, data, replaceId?}` adds, or swaps the bytes of `replaceId` keeping its id; `library.get {id}` -> `{data}`; `library.rename {id, name}`; `library.delete {id}` (restorable for 10 minutes); `library.restore {id}`; `library.usage` -> `{used, quota, count}`. Files live in `<app>/files` (index.json and blobs/); a draft or preview keeps its changes beside the draft or in its scratch folder until Save app or Cancel. 1 GB per file, 5000 files, 500 MB per app counted with the app's other stored data, then up to 5 GB after one approval (grant `files.large`). Every change emits `files.changed`. In the frame, `useFiles().ready` turns true once both the library and the chat's attached list are in (also when that list is empty, missing or fails after its retries), so an app that imports once on `ready` sees the attached files. Errors `fileTooLarge filesFull notFound`. Access panel: a summary row (`*`: saveAll, deleteAll then confirmDeleteAll) and one row per file (save, delete) |
| documents | Excel, Word, CSV and PDF: read, make and edit documents |
| vision | `vision.cutout {data}` -> `{data}` for `removeBackground`: a PNG or JPEG (typed by its bytes, EXIF orientation applied) of up to 32 MB and 4096 px a side becomes a PNG of the same size with a transparent background. IS-Net (Apache-2.0, `notices/vision.md`) runs with onnxruntime-web in `HyperAppVisionWorker.ts`, one image at a time, no time limit; the thread ends on cancel and after 2 idle minutes. HyperTask does not ship the model: while it is missing, every call asks (one card for calls made together, a click in the app within 10 minutes) to Download it from a pinned address or to Choose a model file (closing the file chooser answers `dismissed`); both must match the pinned size and SHA-256, are copied into a new empty `.incoming-<id>` folder first, and end up as `<support>/hyper_apps/models/<sha256>.onnx`, checked again once per run of HyperTask. Calls that shared a card share the download and its outcome, with progress and Cancel in the host bar. With the model here: silent, also in the draft and the preview (which never asks). Keeps nothing per app; the result is removed from the session's scratch folder after 10 minutes. Checkers return the image unchanged. Errors `unsupportedImage imageTooLarge modelUnavailable modelDownloadFailed modelMismatch modelUnreadable` |
| ai | `ai.run {prompt, input?, shape?, images?}` -> text, or a value in `shape` with one repair turn; `useAI`. Only through the model set up in Settings → Connections → AI endpoint. Asked once per app and endpoint host (grant `ai:<host>`, so a new endpoint asks again); the card names the host and says when it is this computer. Every request needs a click in the app within 10 minutes; draft runs, preview refuses. Text streams as progress data (not with images). Images are redrawn in the frame at 1024 px as JPEG; main accepts only JPEG or PNG, typed by their bytes, and never a file inside `input`; the SDK checks the shape and refuses files, canvases and bytes in `input` before sending, as a finding for the checkers. Limits: 1 MiB of JSON per request (the character limits in any script), 30 requests per 10 minutes, 300 and 2 million characters a day per app (`<account>/ai-usage.json`), 2 at once, 180 s. Errors `modelUnavailable modelBusy modelFailed budget budgetToday noVision unsupportedImage badReply emptyReply refused` |
| reminders | `remind.set {key, at, title, body?, repeat?: daily\|weekly\|monthly}` -> true (the same key replaces), `remind.list` -> the app's reminders, `remind.cancel {key?}` -> how many; `useReminders`. Windows notifications "HyperTask · app · title" (text built in main, en/he), clicking one opens the app. Asked once per app (grant `notify`) with a click in the app within 5 minutes; list and cancel are silent; draft pretends in `call.memory` (Save app drops it), preview refuses (`list` answers `[]`). Scheduler `HyperAppRemindersSchedule.ts`: `<account>/reminders.json`, a check at least every minute and on resume, at most 5 notifications per app per hour (reminders due together share one). They show only while HyperTask runs: one that came due while it was closed or signed out is reported as missed at the next start, then dropped (a repeating one moves to its next time). Removing the answer, Delete and the panel's Cancel all (confirmed) cancel the app's reminders; sign-out and account switch close its notifications. Limits 50 per app, 300 per account, title 80, body 200, at most 5 years ahead. Errors `badTime tooManyReminders tooManyRemindersTotal`. Panel: count, next time, Cancel all |
| data | `data.read`, `data.write` over HyperTask tasks, events, projects and contacts; each write is confirmed |
| internet | `net.fetch {url, method, headers?, body?}` -> `{ok, status, type, text}`, made by main for the app; SDK `request(url, options)` -> `{ok, status, type, text, json}` or null. Asked once per exact origin; refused in draft and preview. See below |

Each capability states its limits, error codes and panel rows in its contract and SDK file.

### Internet

An app the person allows to reach an address can send that address anything it was given: what the person typed,
its saved data and files, and any HyperTask data it can read. The question says so every time. There is no
administrator switch to turn the capability off.

- **Asking.** Grant `net:<origin>`, asked once per exact origin (scheme, host and port) after a recent click. The card
  shows the origin and where it is: an address is placed on the public internet or the organisation's network at
  once; a name is placed at its first connection, because nothing is looked up before the person agrees (a looked-up
  name could carry data out unasked).
- **Before sending.** Only `http` and `https`, no user name or password in the URL, never `localhost`, a vendor host
  (`src/shared/self-hosted-policy.ts`) or a host in `services.reservedHosts()`. Plain `http` only on the
  organisation's network.
- **While connecting.** Every address the connection would use is checked as it connects, so a name cannot be pointed
  elsewhere after the check: never this computer, link-local (cloud metadata) or multicast; never an address of a
  vendor or reserved host; all on one network; and the network the origin was first reached on, kept in
  `<app.dir>/internet.json` and forgotten when access is removed. The reserved hosts are looked up for every request,
  and a request is refused while one of them cannot be looked up. The vendor domains are looked up too, but one that
  cannot be looked up at that moment is skipped, so an office network that cannot look up outside names still works;
  vendor names themselves are always refused before asking.
- **The request.** `GET` or `POST`; only `Accept`, `Accept-Language`, `Content-Type`, `Authorization` and `X-Api-Key`
  pass. No redirects are followed (a 3xx answer comes back as it is) and no cookies are kept. Node's https with
  Node's and the system's trusted authorities, so an organisation's own authority works; system proxies are not used.
- **Limits.** Body 256 KB, answer 2 MB after decompression, 20 s, 60 requests per 10 minutes per app, 4 at once.
  Errors `blocked`, `unreachable`, `budget`, and the core `tooLarge`.
- **Access panel.** Each origin is listed from the grants, with where it was reached. Remove access ends its running
  requests and asks again next time.
- **Checkers.** The rehearsal mock answers null, as the app gets while it is built or edited.
