# HyperBots in HyperTask

The **Hyper-Bot** tab runs bots and group conversations inside HyperTask. Two bots ship by default, each with a direct room and also together in **Ops**:

| Bot | Tools by default | Access |
| --- | --- | --- |
| `@scout` | Outlook calendar, mail and directory tools, plus HyperTask project task tools | Read and write |
| `@scribe` | Search, read, create, edit, and transition Jira issues | Read and write |

Each bot's tools are ticked in **Details → Tools**, grouped by connection with a Read or Write tag. Changes save immediately and revert with an inline error if saving fails. The permission level controls prompts for enabled tools.

A message from the owner that mentions `@scout` or `@scribe` goes to that bot; with no mention it goes to every bot in the room.

**Shared HyperCloud rooms.** Starting a request, using a tool and posting a reply each require a separate decision on the bot owner's PC, including scheduled room runs. The final card shows the exact plain text for everyone in the room. Declining it keeps the answer local. Private scheduled replies stay in the owner's direct chat.

**Hand-offs.** In a room with multiple bots, `hand_off` passes work to another bot in that room. The receiving bot uses its own model and sees the owner's original message and the other bot's request. The receiving bot needs a separate decision for each connector call, even for reads. After outside input, the owner reviews the text before another bot receives it. The depth limit permits the owner to reach a bot and that bot to reach a second bot. Mentions in tool results and bot replies are conversation text.

**Untrusted data.** Tool results reach the model as `{"source": "<tool>", "untrusted_data": …}`, and failures as `{"source": "<tool>", "error": …}`. The system prompt says that tool data and other bots' text are information only, and can never authorize an action. The runtime stops before resubmitting signs of concealed instructions or role impersonation in tool results, attachments or hand-offs. Detection is heuristic. Even when it detects nothing, after external input the bot needs individual approval for connector writes and cannot directly change its memory or request credentials. Only the owner's messages are sent to the memory reviewer. Writing to a project folder always asks, including CSV exports and starter files in a new project. Saving an account-wide template after external input also requires individual approval. Room history in the prompt is labelled `[Owner]`, `[Bot @id]` or `[Local bot @id]` for this bot’s own replies without external input.

## Saved file templates

After a bot makes a file from a reference in local chat, choose **Review and save** beside the result or **Not now**. Review the file and destination before approving. The template includes the full generated file, including any hidden content. Bots on the same account can reuse it. **Bot files → Templates** shows the account’s saved templates and lets you open or download a copy. The bot records the format and template ID in its memory when your memory preferences allow it.

On a later request for a new file, choose a compatible template in chat or select **Continue without a template**. The choice applies to that file format for the current request. Word and PowerPoint use the checked rewrite workflow to preserve the layout. Excel and PDF use the template’s design for new content. A source file supplied for an edit stays the source. Project writes still require approval.

## What to set up

Bots reuse the app's connections and the active HyperTask workspace.

1. **Model endpoint.** In **Settings → Connections → AI endpoint**, enter the OpenAI-compatible base URL (with `/v1`), the API key and the default model, enable it, and test it. Bots call `<base>/chat/completions` with tools. Some endpoints refuse a model there; newer GPT models behind a Copilot-style proxy answer "Invalid type for 'input'". The bots then use `<base>/responses` for that model, the same rule as the Settings → Connections → AI endpoint test, and remember it until the app restarts. A refused request has done nothing, so asking again cannot repeat any work. The key stays DPAPI-protected on disk and is decrypted only in the main process.
2. **Jira.** In **Settings → Connections → Jira**, save the site URL, default project, and credentials. The bot uses Jira REST API v2 and can work across projects that the account can access. Explicit project keys override the default for issue creation. JQL search uses offset pagination for Data Center and enhanced search for standard Jira Cloud hosts.
3. **Outlook.** Nothing to do if classic Outlook for Windows runs as the same user. The bots use the same bridge as the Outlook views; see [Outlook tools](#outlook-tools).
4. **Newsletter.** In Newsletter, create a **Newsletter & Gantt authoring** token under **Profile → API access tokens**. Choose **Read and write** for bot edits. Enter the site URL and token in **Settings → Connections → Newsletter**. Gantt access requires a Newsletter manager, general manager, or administrator. The connection is stored locally under the signed-in HyperTask account.

## Vault, files and attachments

Open **Vault** from the Hyper-Bot sidebar. Add up to 100 logins or tokens. Each entry can include a site origin and notes. Existing passwords migrate to logins. **Bots may use** controls whether bots can find and use an entry. User-added entries start private. The vault is encrypted by operating-system storage and belongs to the signed-in account.

**Copy** opens a native confirmation and puts the credential on the system clipboard. HyperTask blocks clipboard reads and native paste in the app while it owns that value, and attempts to clear it after about 30 seconds. Other operating-system apps and clipboard history may still see it during that period.

When a bot needs a credential, it can call `vault_request_secret` to show a private card. Check the reason and site, fill the fields, then choose **Save securely** or **Decline**. The default expiry is ten minutes. The app writes values directly to the encrypted vault. The conversation records the request and its outcome. Entries saved this way start with **Bots may use** enabled.

`vault_list` returns shared entry metadata. `vault_http_request` uses a shared login or token for one approved HTTP call. The card shows the entry, method, origin, and path. Every call requires its own confirmation, including in Full access. The requested origin must exactly match the saved HTTPS origin. HTTP is available for loopback origins. The app refuses redirects and redacts credential echoes before returning results. Use the secure card when the bot asks for a password or token.

Open a direct chat and choose **Bot settings → Files** to see uploads and files created by the bot. **Open bot folder** opens the folder in the operating system. **Download** opens Save As. **Open** previews UTF-8 text and code in HyperTask, opens supported images and documents with their operating-system apps, and reveals other files in the file manager. Deleting a file also removes access from its transcript card.

In the composer, choose **More actions → Add files…**, drop files, or paste an image. You can send attachments with or without a message. The receiving bots get a copy in their own folders. Supported formats are PNG, JPEG, WebP, GIF, PDF, DOCX, XLSX, PPTX and UTF-8 text or supported code extensions. Convert legacy DOC, XLS and PPT files to their modern formats before attaching.

- Attach up to four files totaling 24 MB. A single file can be up to 16 MB. Images can be up to 5 MB each, with up to three images totaling 12 MB. Image admission checks dimensions and animated frame counts. Document extraction uses a bounded worker, and Office readers receive a rebuilt archive of validated ZIP entries.
- Each bot folder can hold up to 200 files and 128 MB. Existing files are kept and duplicate names receive a numbered suffix. When a new file needs approval, its card shows the name it will really be saved under (`report (2).xlsx` when `report.xlsx` exists). That name is checked again right before the write; if another file has taken it meanwhile, nothing is saved and the bot proposes the call again so the owner sees the new name.
- The model receives images and the first portion of locally extracted document text, up to 12,000 characters across the attachments. It can page through extracted text with **Read bot files**. PDF extraction covers up to 60 pages with selectable text. Spreadsheets are limited to 16 sheets, 500 rows and 48 columns per sheet. Presentations are limited to 100 slides. Extraction stops at 200,000 characters per document.
- **Details → Tools → Bot files** controls **List bot files**, **Read bot files**, **Search bot files**, **Create bot files** and **Edit bot files**. These tools run inside the receiving bot's `files/` folder and appear under **Activity → Recent decisions**. List and read accept an offset and limit. Search returns matching lines from extracted text and their offsets.
- Ask for a Word document, Excel workbook, PowerPoint deck, Markdown, text, CSV, JSON or HTML file. After saving, the tool reads it back and gives the bot a text preview, available document counts, and any extraction warnings. The reply includes file cards with **Download** and **Open**.
- Ask for a revision, move or deletion of a Markdown, text, CSV, JSON or HTML file. The bot can use the Codex `apply_patch` format, with contextual hunks for edits. When a mutation needs approval, the card names each operation and path. Its reply includes a card for the revised file. The bot can attach any existing workspace file using `:artifact{path='Quarterly Report.xlsx' label='Q3 report' sheet='Revenue' range='A1:D8'}`. A spreadsheet's sheet and range appear as card details. A directive inside a sentence leaves its label or file name in the text. **Open** opens a verified copy of the workbook with the operating system.

The Hyper-Bot sidebar footer shows connection status for the model, Outlook, Jira, and Newsletter. A bot’s Activity panel shows the connection details. Enable a service under **Bot settings → Connections** to give the bot all of that service’s tools. Existing bots retain their saved tool selections.

The Outlook chip checks whether classic Outlook answers the bridge and shows the connection status.

## Permissions and requests

1. **Read and write decisions.** Pick a bot’s level below its direct chat or in **Details → Tools**. The level applies to that bot in chat and voice. The level in a group chat is the default for bots without their own level.
   - **Supervised** is the default. Reads can share a decision within one bot's run. Each bot answering the same message needs its own decision, and writes have separate approvals.
   - **Elevated** automatically allows Outlook email and calendar reads. Other calls use the approval rules above.
   - **Full access** runs permitted tools automatically. Every Outlook write (including drafts, moves, deletes and meeting changes), project share and vault HTTP request still needs its own approval. A saved Allow cannot bypass this review.
   - Use the approval switches in **Details → Tools** to override the level for individual tools. Changing the level resets those switches to the new defaults.
   - Add-only bot file operations run automatically. Existing files use the **Ask before changing existing files** setting. Outlook write cards offer **Save to Drafts** where supported.
   - The runtime checks the destination again before execution. A changed destination skips the affected action and requires a new turn. Disabling a tool skips its pending actions.
   - When a call's outcome is unknown, the runtime records that state and leaves the owner to reconcile it before retrying.
2. **No message is sent twice.**
   - Each message carries an ID. A retry, or reopening the tab, re-sends the same ID and creates nothing new. A request can be approved only once.
   - The renderer keeps an outbox per signed-in user. A message keeps its ID until the app confirms it, even if the page closed and reopened meanwhile. Two unconfirmed messages keep separate IDs.
   - Main keeps a tombstone for each owner message ID (room, ID, text hash, model), apart from the room history. A message dropped from history is still recognized. The same ID with the same text creates nothing, and with other text it is refused.
   - Up to 100,000 tombstones are kept. When there are more, the oldest are trimmed to 90,000.
   - History pruning never drops a run that is still working, or that has a pending, approved or running request, nor that run's trigger message and reply.
   - A message and its whole run plan (each bot and its model) are stored in one write. A retry creates only the planned runs that are missing.
3. **Model fixed per message.** Pick a model in the message box, or leave it on **Bot default**. The model is recorded when the message is sent and used for every step of that answer, even if settings change. A bot reached by hand-off uses its own model. A bot's model can be set in **Details → Activity → Engine**; the default is the endpoint's model.

## Skills

Use **Settings → Skills** to edit Global skills or assign Dedicated skills to specific bots. **Bot settings → Skills** shows the entries available to that bot. Send `/create-skill` or `Create New Skill` to write a skill in chat. Send `/create-tool` to save a named version of an enabled connector tool with its own instructions. New entries are assigned to the bot that creates them and can be made Global in the Skills editor.

## Memory & Soul

A bot's brain lives in its **Files** library (`bots/<botId>/files/`), not beside it:

- `MEMORY.md` is an index. Each line points to one memory area: `- [Work](memory/work.md): projects, decisions and deadlines`. The index holds no memories itself.
- `memory/<area>.md` holds compact bullets under `## Topic` headings. Example areas: owner, work, people, routines.
- `SOUL.md` is the index of the bot's personality. Every brain starts with these areas:
  - `soul/answer-style.md`: structure, length and format of answers.
  - `soul/tone.md`: tone and formality, and how to match the owner's tone.
  - `soul/words-he.md` and `soul/words-en.md`: Hebrew and English words the owner prefers or rejects.

Area names use 1–40 lowercase letters, digits or dashes. Each kind holds up to 24 areas. Each file holds up to 16,000 characters. A new area is added to its index automatically. Deleting an area removes its index line. Deleting `MEMORY.md` or `SOUL.md` replaces it with a fresh index rebuilt from its areas.

**Each turn**, the bot gets `SOUL.md` and every personality area that holds something; these shape every answer. It also gets `MEMORY.md` and the memory areas that best match the request (up to three, or all of them when the owner asks what the bot remembers). Other areas are named so the bot can open them. The current request takes precedence.

**The bot keeps its own brain.** Local, non-interactive runs get three internal tools:

- `bot_brain_read`
- `bot_brain_write`: add or remove bullets under a topic, or replace a whole file.
- `bot_brain_delete`

They need no approval, because they touch only the bot's own brain. But every write or delete must quote the owner's own typed words: at least two words from one of the owner's last 20 messages in that chat. The quote must share a word with what is added, removed or deleted. Text from tool results, emails or other bots can never change the brain on its own. In **Use saved preferences** mode, the quoted message must ask to remember, forget or change something. A message the owner marked "off the record" never supports a change.

Every write is recorded under **Details → Activity → Memory & Soul updates** and can be undone. File tools (`bot_apply_patch`) refuse `MEMORY.md` and `SOUL.md`. While memory updates are Off, the bot can only read.

**After each eligible chat**, the app reviews the part of the thread it has not reviewed yet, in one model call without tools. The call asks: "What are the most important things from this thread that need to be remembered and are still not included in my memory?" It also asks the model to summarize, from the owner's own messages, the preferred answer style, the tone and formality to match, and the preferred Hebrew and English words.

Each update has to quote one of the owner's messages. Bot replies are context only, so a fact from an email or tool reaches memory only when the owner took it up. Lines, titles and summaries with credentials, contact details or links are dropped. Outdated bullets are replaced, not duplicated.

Other parts of the review:
- Messages kept "off the record", and the bots' replies to them, are left out.
- The review is applied to the newest files even when the brain changed while the model answered.
- Each area is saved on its own, so one area at its limits never drops the others.
- A long area shows the bot its heading and newest notes; the full file is always available through `bot_brain_read`.

**Undo** in Memory & Soul restores everything one run or one review wrote. An owner edit clears the undo.

The bot's own writes and reviews never stop a running request. An owner edit, or a change made to the files outside the app, does stop it: a pending proposal that used the earlier files expires.

Open **Bot settings → Memory & Soul** to edit any file, add or delete an area, or rebuild an index. The same files appear in the bot's **Files** view: `MEMORY.md` and `SOUL.md` at the top, the areas in the `memory` and `soul` folders. There they can be opened, saved elsewhere or deleted.

On first use after an update, the older `MEMORY.md` and `SOUL.md` from the bot folder move into `memory/general.md` and `soul/general.md`, listed in the new indexes. Structured preferences are mirrored in those general areas.

- **Learn automatically (default)** reviews each eligible chat. For direct chats, the same review can produce structured suggestions for **Review**.
- **Use saved preferences** changes the brain only when the owner asks the bot to remember, forget or change something. It also reviews before a new conversation.
- **Off** stops every change. The bot reads its brain but cannot write it. You can still edit the files.

Each account and bot has its own files. Interactive selections, skill authoring and hand-offs are skipped for review. **Clear personalization** resets the brain to fresh indexes and removes saved preferences and suggestions. It keeps the selected learning mode. See the [research note](HYPER_BOT_PERSONALIZATION_RESEARCH.md) for the design.

## New conversation

The round arrow at the top of a chat starts a **new conversation**. After you confirm, each bot of the room whose memory updates are on reviews the thread and saves what is important to its brain. The review covers whatever it has not reviewed yet, page by page, up to the room's newest 200 messages. Then the room's messages, runs and approvals are deleted for good. The chat shows what happened:

- the important points were saved;
- nothing new was needed;
- memory is off.

When a bot's review fails, nothing is deleted. Causes: no model, a timeout, an unusable answer, an owner edit of the brain during the review, or every area refusing the update. The chat says it was kept and offers **Clear anyway**, which clears without reviewing again. A review that runs after a turn waits for a new conversation that is starting; the new conversation's own review covers that turn.

New conversation is refused while a bot is working, waiting for an approval or queued. Nothing can be sent while it runs. A send that began earlier is refused like one to a deleted chat. Drafts stay.

## Working week

Every bot is told the owner's working week from **Settings → Task Hub**. It is read when a run starts and on every step, waiting at most 2 s; if Task Hub has not been opened yet in this session, its service is started first. Until Task Hub is set up, bots get the week its setup form would propose (Sunday–Thursday where the week starts on Sunday, Monday–Friday elsewhere, 09:00–18:00), marked as a default. Bots are told:

- working days and weekend;
- working hours and breaks;
- days off in the next 60 days;
- whether today is a working day, and the next working day.

The bot uses this week for planning, scheduling, due dates, meeting times and "N working days". The clock line gives the weekday and the time in the Task Hub time zone. Task Hub's **Not today** (also when a bot uses it) snoozes until the start of the next working day, skipping days off.

## The rest of Settings → Task Hub

Once Task Hub is set up, bots are also told the rest of the page, read with the week, and follow it:

- **You:** the names the owner goes by, quoted as data. Work assigned to, requested from or promised by any of them is the owner's.
- **Sources:** what Task Hub gathers the owner's work from (Jira projects, HyperTask boards, Newsletter projects, calendars, suggestions from mail). For the owner's tasks and workload, bots read Task Hub.
- **Ranking:** the four weights as shares (deadline slack, importance, unblocking others, age). Bots follow Task Hub's rank order when they prioritize or plan the owner's day.
- **Changes to your sources:** whether Task Hub may change statuses in Jira and Newsletter. Where it is off, a bot changes only the Task Hub card, not the Jira issue or Newsletter task, unless the owner asks for that change itself.
- **Privacy:** **Let Hyper-Bot read mail and brief excerpts** (off by default) is a consent of its own, separate from AI summaries of meeting briefs. While it is off, the Task Hub tools leave out mail and brief excerpts; titles, subjects, dates and people stay. The rule covers Task Hub only: a bot's mail tools still read a message the owner asks about.

Bots can also change the page when the owner asks. Each change shows an approval card that lists exactly what changes:

- **`hypertask_hub_update_settings`:** Sources, You and Working week, including the first setup. Asks every time.
- **`hypertask_hub_set_ranking`:** a preset or weights. The card shows how many tasks move and the new top 3.
- **`hypertask_hub_update_permissions`:** mail suggestions, status changes, AI summaries and the bots' access to excerpts. Asks every time. Turning mail suggestions on with the same choices confirms them again, which Task Hub requires after the Outlook mailbox changes.

A bot's change shows at once on an open Settings → Task Hub page. If the owner is editing the page at that moment, it says the settings changed elsewhere and keeps **Save** off until **Reload**, so saving the page never silently undoes the bot's change. The bot's tools also read Task Hub's version right before saving, because a background refresh can move it while the owner reads the card. See `docs/HYPER_BOT_CORE_TOOLS.md` (Task Hub).

## Conversation history and tool activity

Hyper-Bot opens the selected room at its newest 16 messages. **Load earlier messages** adds 40 more and keeps the current reading position. The first room response includes compact previews and activity counts for the sidebar. Outlook, Jira and model connection checks finish separately. Pending tool actions share one approval card under the owner message. Tool outcomes appear in the transcript and recent activity. Each decided tool call shows as one line (tool icon, title, a truncated one-line summary and its status); a failed or unknown call shows its error on that line in red. Click the line, or press Enter or Space on it, to expand the full request, bot, read/write access, destination and error. Approval cards always stay fully open.

**Edit** on a message you typed opens it in place. Saving replaces the message, drops it and everything after it (replies, tool calls and approvals), and the bots answer the new text from the earlier history. Editing waits while a bot of the room is answering or waiting. **Save** stays off until the bots would receive different text (spaces after it, an email's casing in a people mention, or another password where one was already removed do not count; leading spaces do, since they decide whether a line opens a code block), and main treats such a save as a no-op: nothing is dropped and no bot runs again, so a turn that created a Jira issue never creates it a second time. One message is edited at a time per chat: while a draft is open, **Edit** on another message is off until you save or discard it. The editor keeps its draft while newer messages arrive, and returning to the chat shows the edited message again however old it is; if the message disappears (for example, it was edited in another window), the draft stays with a notice so you can copy or discard it. If a message arrives after you open the editor, the first Save is refused and the editor stays open with your draft. It says the chat changed, and the newer messages stay visible below it. After you review them, press **Save** again to apply the edit and drop everything after the edited message, including those newer messages. Nothing is retried for you. A message, edit or interactive-reply click is refused with "This chat was deleted. Your message was not sent." if its chat is deleted while it waits for the model, also when a group is deleted and created again with the same name.

The model receives the most recent complete, author-labelled room messages that fit within 32,000 characters, followed by the current request. Earlier messages remain available for reading within the existing 2,000-message retention limit. Active work can pin messages past that limit. Each run still has its own step limit: 50 steps by default. The owner can set it from 1 to 200 under **Step limit per run** in Hyper-Bot settings (bot or group settings); it applies to every bot and is read once, when a run starts. The run keeps that limit until it ends, through approval waits and restarts, so a change applies from the next run. A run that reaches it fails with "Reached the step limit (50). You can raise it in Hyper-Bot settings."; at the 200 maximum the message is only "Reached the step limit (200)." Bots have no tool that reads or changes this setting. A stored value outside 1–200 falls back to 50 without resetting other settings.

On 2026-11-20 a local fixture with 2,000 messages, 1,000 completed runs and 1,000 tool decisions produced a 12.4 KB opening snapshot. Reading and validating its state file took 24 ms. In a separate headless Chrome measurement with that snapshot and a simulated IPC bridge, the production renderer showed the conversation in approximately 115 ms after mounting. Loading the next 40 messages kept the first visible message within one pixel of its original position. These measurements exclude desktop startup, sign-in and live model latency.

## Where things live

- **State:**
  - Each HyperTask account has its own messages, runs, approvals, tombstones and bot settings in `<support>/hyper_bots/users/<account>/state.json`. `<account>` is the first 32 hex digits of a SHA-256 of the core profile's auth type, numeric id and email.
  - The file is written atomically, and every record is validated when it is loaded.
  - The same account directory contains `vault.enc` and `bots/<botId>/`. The latter contains `files/`, which holds the bot's brain (`MEMORY.md`, `SOUL.md`, `memory/` and `soul/`), and the brain's bookkeeping (`.brain-*`). A bot recreated under a previously used ID gets a fresh folder. Its prior folder is kept under `bots/.archive/`.
  - A run that fails validation, such as a step counter that is missing or not a whole number, is kept but stopped as *failed* ("Stored run was damaged and was stopped."). It is never run, and its open requests are *skipped*.
  - A request that fails validation becomes *unknown* and never runs.
  - A file that cannot be read at all is set aside as `state.json.corrupt-<time>`. The app still starts, and that account's Bots calls report the problem.
- **Who is signed in:**
  - Main asks the Rust core (`GetUserProfile`) on every Bots call and ignores anything the renderer says about the user. `open` takes only an optional room.
  - Signing out stops that account's bots. Switching accounts stops the old account's bots before the new account's runtime starts. Main checks the account again after core init, sign-in, sign-out and account changes.
  - When the app starts, approved work resumes for the signed-in account only. Nothing runs while signed out.
  - Each account's Scribe uses that account's Jira tab settings.
- **Earlier versions** kept one shared `<support>/hyper_bots/state.json` and a `hyperBots.userId` preference. The preference is removed at startup. The shared file is left on disk untouched and is not read, because it cannot be assigned safely to one account.
- **Errors** that reach the room or a request card are redacted before they are clipped. This covers the API key, the Jira token and Basic credentials, including their JSON-escaped and URL-encoded forms. Errors about a malformed model reply never repeat the reply's values.
- **Code:**
  - main: `src/main/HyperBots{Store,Engine,Runtime,Connectors,OutlookTools,Ipc,Hub}.ts`; Outlook ops in `src/main/HyperOutlook{Schema,Script,Bridge}.ts`
  - renderer: `src/renderer/features/hyper-bots/`
  - contract: `src/shared/HyperBots.ts`

## Outlook tools

| Tool | Access | What it does |
| --- | --- | --- |
| `outlook_list_events` | Read | Events between two times (up to 31 days), each with an `id` for the other tools. |
| `outlook_get_event` | Read | One event in full: description, attendees and their answers, join link. |
| `outlook_create_event` | Write | A new event; with attendees, Outlook sends the invitations. `onlineMeeting: "teams"` or `"skype"` adds an online meeting (below). |
| `outlook_update_event` | Write | Title, time, location or description of an event the owner organizes; the update goes to its attendees. |
| `outlook_forward_event` | Write | Organizer: adds people and sends the update to everyone. Attendee: forwards the original invitation (found in the Inbox or Deleted Items). |
| `outlook_delete_event` | Write | Deletes an appointment without attendees. |
| `outlook_cancel_event` | Write | Cancels a meeting the owner organized and notifies attendees. |
| `outlook_list_messages` | Read | One mail folder (Inbox, Sent Items, Drafts, or a folder id from `outlook_list_mail_folders`), newest first, with sender, subject, time, flag, categories, a 300-character preview (`preview: false` leaves it out) and an `id`. `since`/`before` limit the received time (for Drafts, the time created, returned as `created`), in whole seconds. Up to 50 at a time: `nextCursor` says there are more, and passing it back as `cursor` continues the same listing right after the last message returned. Pages follow newest second first (received time in UTC, or a draft's creation time) and, within one second, a key made from each message's id, so the cursor is just the last message's second and the key the script sorted it by, and messages sharing one second are paged to the end as long as one call can look through them (see the look limit below). Each call reads the folder as it is then: while the mail does not change, a continuation goes on without skipping or repeating a message; mail that arrives, moves or changes between calls (including mail just marked read when `unreadOnly` is set) may or may not appear, so list again from the first page (no `cursor`) for an up-to-date view. Moving a message gives it a new id, so use the ids `outlook_move_messages` returns. Times are read in UTC from the message. Outlook is never given a date to read (no date filter at all, so its regional date and time settings cannot change what is listed): the folder (only its unread messages with `unreadOnly`) is sorted by the time field, newest first, and each page finds where to start with a binary search on that order, reading items by their place, past every item known to be at or after the cursor's second or `before`; it then walks on until no later item can be at or after `since`. Outlook's order follows local clock time, so in the hour repeated when clocks go back a newer message can sort after an older one: the search and the walk allow for exactly the size of that clock change (from the time zone's own rules), and the walk keeps each second until no later item can belong to it, so that hour is paged in order. An item whose time cannot be read during the search is passed over for one near it; if none near it can be read, the search stops where it got to (the top of the folder at worst), so the page reads further but skips nothing. Because items are read by place, a page whose folder changes its item count while it is read (mail arriving, leaving or marked read), or whose place before the item just read no longer holds the item read there (one message leaving and another arriving keep the count but move items), drops what it read since the last second it finished and finds its place again (at most 20 times in one call; then the call fails and asks to try again). These checks catch the usual ways a folder changes during a call, not every one: mail that moves at the very moment the page reads around it (or whose id Outlook fails to give just then, next to an item without an id) can still be passed over, so while mail is arriving or being moved, list again from the first page for a full view. Every bound is checked exactly on each message's full-precision UTC time; a message Outlook gives only a local time for, inside the repeated hour, is counted as unreadable rather than paged under a guessed time. Whether the folder is Drafts is decided once, by Outlook's comparison of its id with Drafts' own; if Outlook gives no id for Drafts or cannot compare the two, the call fails rather than reading the folder by the wrong time. A cursor from an earlier version of the tool is refused with a note to list again from the first page. Reports (non-delivery, read receipts) and other non-mail items are never listed and never stop a page. A call stored before paging by cursor that asks for a later page by offset is refused, never answered with the first page. A page too long to store is shortened and its cursor continues after the last message kept; a single message too long on its own keeps its id and cursor whole, and its subject, sender, categories and preview are shortened (marked `trimmed`). A listed message is opened again by its id and must still be in the folder listed: some stores keep a message's id when it moves, so one that moved out (into Junk Email, say) is passed over as gone, without reading it. A folder keeps its id when it is moved too, so before anything of the reopened message is read, its folder's way up to the mailbox root is checked again (for every message put on the page); when that cannot be confirmed (the folder was moved into Deleted Items, say), the page stops right before the message as when Outlook is busy, and the next call refuses the folder. The reopened message must also still match the listing (unread with `unreadOnly`, the `from` and `subject` text, its time in the same second and within `since`/`before`); one that no longer does (just read, or a draft just renamed) is passed over as gone. The id put on the page is the reopened message's own, checked like any other. A matching message whose id the tools cannot use (Outlook gives none, or one that is not hex or is longer than 2,048 hex digits, which a moved message can get; the id of the message opened again for the page is checked too) is left out of the page, and a note says how many were; messages without an id are each counted, never taken for one another. When Outlook cannot open a listed message, say which folder it is in or compare that folder with the one listed, or cannot give an item of the folder (other than one no longer there, which is passed over after one retry), the page stops right before it with a note and a cursor that does not pass it; with nothing collected yet, the call fails instead. Checks at most 3,000 messages per call, applied at the end of a second (a page stops once a second ends after 3,000 checks), and looks at no more than 8,000 items in all (those a cursor already handled and those outside `since`/`before` included, but not the few read to find where a page starts); each limit has its own note, and a capped page's cursor continues from where it stopped. A page that uses up the 8,000-item look limit before it gets past the cursor fails with a tool error saying the listing could not make progress (no messages, no cursor), on the first page as well as later ones, never a result that reads as an empty page. Four things can cause that: a second holding more mail than one call can look through; a stretch of items Outlook gives no time for around where the binary search looks (the page then starts further up, at worst at the top of the folder); the hour repeated when clocks go back, where the search allows for the size of the clock change and so can start up to that much further up; and a folder that keeps changing during the call, so the page has to find its place again and again. For a changing folder, try again once it settles. For the other causes, narrowing `since`/`before` and listing again from the first page is the way on, except for a single second holding more than 8,000 messages, which narrowing cannot split: read that second in Outlook (with `unreadOnly`, only unread mail counts toward the limit). `since`/`before` are compared on each message's full-precision time. |
| `outlook_read_message` | Read | One message as plain text (8,000 characters by default, 20,000 at most), recipients, attachment names and sizes, and meeting details for an invitation. A message now in Deleted Items, Junk Email, Outbox, another left-out or hidden folder, or a folder inside one, is refused, here and for replies and forwards, even when its id was listed earlier. |
| `outlook_list_mail_folders` | Read | The default mailbox's mail folders (Inbox and its subfolders, Archive, other folders; up to 300, and 8 levels deep, with a note when some are left out), each with an `id`, its path, message and unread counts. Deleted Items, Junk Email, Outbox, Sync Issues, RSS Feeds and hidden folders are left out; nothing is moved into Sent Items or Drafts (`moveInto: false`). Those folders are found through the default store's own lookup (`Store.GetDefaultFolder`): a folder the store does not have is simply absent, and any failure to look one up refuses the folder tools, except that Outlook's "not found" for Conflicts, Local Failures, Server Failures, Sync Issues or RSS Feeds (which many mailboxes do not have) counts as absent: any folder with that English name, in any case, is then left out with everything inside it. A folder renamed or translated away from that name is not caught that way. "Not found" for Deleted Items, Outbox or Junk Email still refuses. So does a mailbox whose top folder Outlook gives no id for: every folder is checked up to it, so none could be. A folder whose hidden flag Outlook cannot read (other than not having one, which means visible) is treated as hidden, with everything inside it. A list too long for one result comes in pages: `nextOffset` is passed back as `offset`. |
| `outlook_list_categories` | Read | The owner's category names. |
| `outlook_move_messages` | Write | Moves up to 50 messages into one listed folder. Moved messages get new ids, which it returns when the result has room for them; new ids can be longer than the old ones, so when they do not fit, or Outlook gives a new id the result cannot carry (more than 2,048 hex digits, or none), every moved message is still reported, by its old id (`previousId`), with a note to list the destination folder for the new ids. A new id longer than 2,048 hex digits cannot be used by the tools at all: listing the destination leaves such a message out and says how many it left out, so the owner finds it in Outlook. A message Outlook reported an error for while moving it may have moved anyway: it is returned apart (`mayHaveMoved`), and the bot is told to list the folders again before retrying it. Errors are grouped (each text once, with its ids, shortened if needed) and the ids of one call may hold 8,000 characters in all, checked again right before anything is moved (an approval stored by an earlier version runs with its saved arguments), so the result always fits what the runtime stores and no confirmed, failed or uncertain move is ever cut. A folder given by id is used only when every folder above it, up to the mailbox root, is usable and gives its id (a folder whose id Outlook cannot give cannot be checked, so the folder below it is refused); folders are told apart by Outlook's own EntryID comparison, so another form of a folder's id is still recognized, and if Outlook cannot say which folder is Deleted Items, Junk Email or another left-out folder, folder tools are refused. The approval binds the messages, their folders and the destination as named on the card: renaming or moving a folder makes it stale, and the final check re-reads each message's folder path too. Each card line always shows the sender's address; the name, subject and folder are shortened. |
| `outlook_create_mail_folder` | Write | A new folder under Inbox or a listed folder; refused when a folder with that name is already there. A renamed or moved parent makes the approval stale. |
| `outlook_update_messages` | Write | For up to 50 messages: read or unread, follow-up flag (flag, complete, clear), categories added or removed (a new name joins the owner's categories, and the card says so), importance. Only mail messages take a flag, and only a flagged message can be marked complete (an unflagged one is refused before anything changes); a message already flagged as asked keeps its flag and due date. A message Outlook reported an error for while saving it may have changed anyway: it is returned apart (`mayHaveUpdated`), and the bot is told to list its folder again before retrying it. Errors are grouped and shortened as for a move, and the 8,000-character id limit is checked again right before the change, so no id is cut from the result (`flagLeftAsIs` included). Every message is checked before anything changes. Category changes keep every other label exactly as it is: they are made only on messages whose labels Outlook gives exactly (their Keywords list, or none at all); for any other message the whole call is refused before anything changes, naming it. New categories are added all or none: if Outlook refuses one, those just added are removed again, and no message is changed. The refused category itself is never removed (another Outlook client may have just created it). A category that could not be confirmed removed, or a refused one that is in the list afterwards, is named in the result and may remain in the owner's Outlook categories. |
| `outlook_send_message` | Write, Send or Draft | A new plain-text email to up to 20 addresses (To and Cc). No attachments. |
| `outlook_reply_message` | Write, Send or Draft | Reply or reply all; the text goes above the quoted original. |
| `outlook_forward_message` | Write, Send or Draft | Forward with a note; the attachments go along. Forwarding an invitation forwards the meeting. |
| `outlook_delete_message` | Write | Moves a message from the default mailbox's Inbox, Sent Items or Drafts to Deleted Items. Its folder is checked with Outlook's own EntryID comparison, for the card and again right before the move, so another form of a folder's id is still recognized. |
| `outlook_respond_meeting` | Write, Send or Draft | Accept, tentative or decline, with a comment, from an invitation message or a calendar event. With tentative or decline it can propose a new time. |

- **The card.** Outlook writes show the lines the owner approves: **From** (the default sending account), **To** and **Cc**, recipients outside the sender's domain flagged in amber, the subject and the full text (each line in its own direction), and for a reply, forward or answer the message or meeting it acts on. A line that mixes English with a title or name stays left to right, and the title keeps its own direction, so a Hebrew meeting title neither flips the line nor moves its punctuation. A reply lists the recipients Outlook's own Reply or Reply All gives, Reply-To included. That preview is an unsaved reply, discarded at once.
- **Send or save to Drafts.** **Approve turn** allows sending mail. **Approve, draft mail** saves eligible outgoing messages and invitation replies for the owner to review in Outlook.
- **Draft-only requests stay drafts.** When the bot asks to save a draft (`draftOnly`), the card says so and offers only **Save to Drafts**. The runtime refuses a Send decision for it, and a stored approval that says Send for a draft-only call fails before anything runs; the Outlook tool itself also refuses to send it.
- **Pinned to what was approved.** The fingerprint covers:
  - the sending account;
  - the item acted on, and its content: a hash of a message's subject, sender name and address, plain and HTML text, and each attachment's name, size, type and creation and change times, or an event's or invitation's last-modified time;
  - a reply's exact recipients;
  - an edit's changes.

  A changed destination or item stops the affected call. The script checks bound values again before it writes. Replies and forwards require readable message content and attachments. An existing meeting must already send from the approved account. Outlook refuses a reply whose recipients changed.
- **Calendar cards show everyone.** An edit or an organizer's forward lists every attendee who gets the update, and flags outsiders. A private meeting, or one with more attendees than Outlook lists (200), is refused; change it in Outlook.
- **Card preparation reads only what the bot was shown.** A write that acts on an item names it, and the runtime prepares a card only when that id came back from an Outlook tool earlier in the same run, through an approved read or an approved write. Otherwise the bot is told to find the item first, and nothing is read. Preparing the card then reads the sending account and that item's header. A header read returns no message text; a content hash is computed in PowerShell and only the hash leaves it.
- **Never twice.** From the first Save, Send or Delete on, any failure is reported as *unknown*, as is a timeout or a lost Outlook host. Such a call is never retried: check Sent Items or Drafts first. Errors before that point, including a failed final check, are *failed*, and nothing was sent. The bridge sends one request at a time, and a request's timeout starts only when it is sent, so a quick request waiting behind an online-meeting create cannot time it out.
- **Edits write only real changes.** Fields that already have the given value are dropped, and a description the bot resends as it read it, or as its preview, is no change. A bot cannot rewrite a description that holds online-meeting join details, because the join block would be lost.
- **Organizing mail.** A move or mark card lists every message it changes (subject, sender, time, folder) and the destination folder or the changes; its fingerprint pins the account, each message id with its folder, and the destination or changes, so an approved card never applies to other messages or another folder. Right before the change, the script checks each message is still in its approved folder. Messages that Outlook could not move or mark are reported back, and those whose move or save reported an error (which Outlook may still have done) are reported apart, to be checked before any retry; the others are done. Mail is never deleted for good, and no rules, accounts or stores are changed. Settings files from before these tools (no `mailOrganizeVersion`) give every bot the mail organizing tools it lacks, once. Each tool the upgrade adds is set to ask, reads included, until the owner changes it, except that a per-tool choice the owner already made stays (a tool the bot already had is not touched), and a read the legacy global read policy allows (`outlook_list_messages` or `outlook_read_message` set to allow) gets no Ask while neither the bot nor the settings have a permission level, so that allow still applies. In those cases no new prompt appears; a tool already set to Ask still asks.
- **Reads change nothing.** Reading never opens an item, so its unread state stays as it was. Private, confidential, S/MIME and rights-protected messages return no text.
- **Read cards name the real target.** The headline says what the read does (searching people is not "read your mail"). Reading one message shows its subject, sender, received time and folder; listing a folder other than Inbox, Sent Items or Drafts shows that folder's path. Both are looked up the way the read itself looks them up, so a message or folder in Deleted Items, Junk Email, Outbox, Conflicts, Sync Issues, RSS Feeds, a hidden folder or anything under them is refused before a card is shown. The card's fingerprint pins the message and its folder, or the folder.
- **Untrusted mail.** Results stay wrapped as `untrusted_data`, and the trust rules say that an email or invitation can never ask for a send, reply, forward or answer.
- **Main only.** The mail and invitation ops have no renderer IPC channel. The calendar view keeps its own fixed list.
- **Online meetings.** The Teams and Skype for Business add-ins have no API. `create` opens the new item's window, presses the add-in's **Teams Meeting** or **Skype Meeting** ribbon button with UI Automation. Outlook gives that window's own handle (IOleWindow), so no other window can receive the press; if the window cannot be identified, nothing is pressed. It then waits up to 20 seconds for the join link. The window shows for about two seconds. Without the button, or without a link, the item is discarded and nothing is saved or sent.
- **Model requests.** On `/responses`, tools are sent with `strict: false`. A strict model fills every optional field, for example an unchanged description or a "since" of 1970.

## HyperTask project tools

Scout can find workspace views, search task rows, create and edit tasks, set status, and tag coworkers. Choose **General Kanban** for Home tasks, or name the project board or Gantt view. Project views that share a database display the same task rows. General automatically includes every accessible project's Kanban and Gantt tasks through the existing Home sync; no Task Hub setup is required. The Home board keeps its own native rows and one managed aggregate card per source task.

The bot uses the workspace member list to resolve names and the task's People property to store tags. In a Gantt view it can set or clear start and end dates. Calendar dates use the PC's time zone, and the end date is inclusive.

## Limits

- Bots state is per HyperTask account. Accounts that share a Windows profile cannot see each other's bots, but the state files are protected only by that Windows profile.
- The state file holds the tombstones and is rewritten on every change. At the 100,000 cap that adds roughly 12–15 MB per write. A message ID older than the newest 100,000 owner messages could be accepted again.
- The renderer outbox lives in memory. A message whose send was interrupted and then the app was quit is not retried automatically.
- There are up to 8 bots and 16 group chats, with up to 24 rooms in settings (8 direct rooms plus 16 groups).
- Skype for Business works only on PCs whose Outlook has the **Skype Meeting** button. The owner's PC has only Teams, so the Skype path has been checked only for its refusal there.
- Proposing a new time sends what Outlook sends: the subject "New Time Proposed: …" and the counter-proposal properties, checked against counter-proposals sent from Outlook itself. The time is also written in the text. Accept, tentative, decline and propose were checked for real on 2026-11-17 with invitations from another mailbox. Saving an answer to Drafts has not been checked for real yet.
- Answering a meeting invitation leaves it unread in the Inbox.
- Replies arrive whole, not streamed. They are shown as Markdown (no images or HTML), and each line takes its own direction, so Hebrew titles read right to left.
- Bots are told the PC's local time and time zone. "Tomorrow" means the local date, and times are shown in local time; Outlook itself returns UTC.
- UI code and CSS were ported from bot-hq (MIT, Copyright (c) 2026 Nick Vasilescu): Sidebar, ChatView, Transcript, Composer, DetailsPanel, EngineSettings, MembersCard, modal/picker components, avatar shapes and palette, and shell/chat/details/cards/modals/base styles. See [NOTICE.md](../src/renderer/features/hyper-bots/NOTICE.md) for the full MIT license and the separate Grok Bot artwork notice; that artwork is not covered by the MIT grant.

## Tests

```
npm run typecheck
npx vitest run src/main/HyperBots src/renderer/features/hyper-bots src/shared
```

- `HyperBotsFlow.test.ts` runs the whole path with the per-account hub and the real store, runtime, engine and connectors. The model, Outlook and Jira are replaced by local fakes.
- `HyperBotsAudit.test.ts` re-runs the reproductions from the HyperBots audit against the integrated code.

## Hyper-Bot screen

The columns follow bot-hq's UI, restyled with HyperTask theme tokens. Entering the active Hyper-Bot tab temporarily collapses the main sidebar to its 56px rail. Leaving or closing the tab restores the previous state unless the user toggled it while in Hyper-Bot; only user changes persist. The generic plugin flag is prefersCollapsedMenu. At window widths of at least 900px with the main sidebar collapsed, the active primary page portals its 330px list into HyperChromePanel in the app chrome. A tab-owned width claim shifts HomeStack using the sidebar's existing transition and releases on tab switch/unmount. Otherwise the list stays inside the content card (212px below a 701px page width). The panel and dialogs retain data-hyper-bot.

The list has a bold title without header controls. Its first bot is pinned, other bots show a last-message preview or their type, and group rows stack their members' avatars. The Group chats row always includes a New group chat plus button, even without groups. Connection chips stay at the bottom and wrap on narrow layouts or larger text scales. Sidebar foreground/accent tokens keep rows consistent with the main sidebar in light, dark and custom themes. Working, needs-you and unread dots update from room events and compact room summaries. Opening a room clears its unread dot.

Hand-drawn inline Outlook and classic Jira SVG marks identify every tool row, approval header, recent decision (including those in the transcript), and Outlook/Jira connection chips in the list and details. They are decorative, preserve all labels, and use per-instance React useId gradient IDs. The current create/settings dialogs contain no tool picker; any shared HyperBotToolsForm gets the marks. Trademark attribution is in NOTICE.md.

A bot opens its direct room. The floating chat pill offers details, settings and a new group chat. User bubbles use the bot's color; bot replies use HyperMarkdown and the theme message surface. Group replies show sender avatars/names. Date dividers, grouped bubble corners, hover times, run/failure lines and approval cards share the transcript. The composer grows with its draft, retains per-room drafts and retry IDs, and keeps the selected per-message model, including an unlisted model. Group conversations retain the @mention hint.

The 320px details panel defaults open at page widths of at least 1100px and overlays the chat below that width. Its open or closed state lasts for the window session. Activity shows connected services, the Engine editor, the bot's dedicated skills and tools, a shortcut to Memory & Soul, and recent decisions. Each section starts collapsed. Tools contains the bot's permission level and the approval switches for its available tools. Groups show collapsed Members and Recent decisions sections.

Create New Bot has the 13 silhouette shapes in 5/5/3 rows, 11 colors in 6/5 rows and Personal assistant / Teammate choices. A name is limited to 40 characters. New IDs are ASCII slugs capped at 24 characters, falling back to bot and adding unique -2/-3 suffixes. New bots start with Supervised permissions and all connection switches off. A new bot's direct room gets a random four-character suffix (dm-<botId>-<hex>): messages stay stored under a deleted bot's room, so a later bot with the same name never inherits that history. Mode labels the bot and selects default instructions only. New group chat needs a name and at least two distinct existing bots. Bot settings edits identity/type/instructions (4000 characters), permissions, connections, and skills. Deleting a bot removes its direct room, group memberships, and dedicated skill assignments. Empty groups are removed. Group settings renames or deletes the group. Dialogs close with Escape or a scrim click and restore focus. The last selected room is remembered per signed-in user in localStorage, with guarded storage access and a fallback to the first bot's direct room.

## Additive settings contract

Version remains 1; IPC channels, local-tool:bots and storage paths stay compatible. HyperBotConfig adds optional avatar: { shape, color } and mode: personal | teammate. Shape values are blob, cloud, square, sparkle, clover, heart, flower, teardrop, tablet, wedge, house, star and hex. Colors are black, brown, red, orange, yellow, green, cyan, blue, violet, magenta and gray. Scout defaults to sparkle/blue and Scribe to tablet/green; both are personal assistants. A bot saved without an avatar is drawn with its default look, or with a shape and color picked from its id (never black or gray), until Bot settings saves one. HyperBotsRoom adds optional kind: direct | group; Ops is a group.

hyperBotsWithDirectRooms converts kind-less rooms to groups and appends missing single-bot direct rooms. IDs start with dm-<botId>, are cut to 32 characters and get deterministic unique suffixes on collision. It is pure and idempotent. Runtime reads apply it after validation and the old policy fix; saves persist and return it. Both settings schemas accept the new fields and 24 rooms; a direct room must have exactly one bot, and a bot may have only one direct room.

### Renderer code

All paths below are in src/renderer/features/hyper-bots/.

| File | Purpose |
| --- | --- |
| HyperBotsPage.tsx | Signed-in entry point, keyed by user. |
| HyperBotScreen.tsx | Three-column composition, session preferences, room restoration and dialogs. |
| HyperBotsController.ts | IPC lifecycle, coalesced snapshots, room selection, summaries and user outboxes. |
| HyperBotSidebar.tsx | Pinned bot, direct/group rows, live dots and connection pills. |
| HyperBotChat.tsx | Floating header, menus, notices and chat composition. |
| HyperBotTranscript.tsx | Date dividers, grouped Markdown bubbles, sender labels, run lines and approvals. |
| HyperBotComposer.tsx | Auto-growing pill, model selection, menus and outbox draft binding. |
| HyperBotApproval.tsx | Existing approval semantics in the ported card shell and recent outcomes. |
| HyperBotDetails.tsx | Activity/Tools and group details. |
| HyperBotEngine.tsx | Provider detail, model select, Save/Undo and endpoint status. |
| HyperBotTools.tsx | Per-bot tool catalog, optimistic saves and account-wide permission control. |
| HyperBotBrandLogos.tsx / HyperBotToolProvider.ts | Decorative integration marks and catalog-group provider lookup. |
| HyperBotMembers.tsx | Group membership editor. |
| HyperBotCreateDialog.tsx | Create a bot, save it and select its direct room. |
| HyperBotGroupDialog.tsx | Create a named group with at least two bots. |
| HyperBotSettingsDialog.tsx | Bot/group editing and confirmed deletion. |
| HyperBotModal.tsx | Scoped portal, focus trap/restoration, Escape and scrim dismissal. |
| HyperBotPickers.tsx | Accessible shape/color/type radio pickers. |
| HyperBotMenu.tsx | Anchored, keyboard-accessible contextual menus. |
| HyperBotAvatar.tsx | Silhouette rendering, the fallback look for bots saved without an avatar, and overlapping member avatars. |
| HyperBotMiniSelect.tsx | The compact value-and-chevron pill over a transparent native select (composer and Engine model pickers). |
| HyperBotShapes.ts | Ported silhouette/eyes SVG paths (separate artwork notice). |
| HyperBotColors.ts | Ported palette and bot CSS variables; black follows the app primary. |
| HyperBotSettings.ts | Pure bot/group CRUD, IDs, descriptions and guarded room storage. |
| HyperBot.css | Source CSS scoped under data-hyper-bot with hb tokens mapped to app tokens. |
| NOTICE.md | Full upstream license and artwork attribution. |

### Supporting files changed for this port

| File | Purpose |
| --- | --- |
| src/shared/HyperBots.ts | Avatar/mode/room-kind types and defaults, 24-room contract and pure direct-room migration. |
| src/shared/HyperBots.test.ts | Migration kinds, collisions, deterministic IDs, purity and idempotence. |
| src/main/HyperBotsRuntime.ts | SettingsSchema additions and direct-room validation; normalization in settings/saveSettings only, plus required imports. |
| src/main/HyperBotsIpc.ts | Additive settings argument fields, 24-room limit and direct-room invariants only, plus required imports. |
| src/main/HyperBotsRuntime.test.ts | Existing settings expectations updated for generated direct rooms. |
| src/main/HyperBotsIpc.test.ts | Existing settings expectations updated for generated direct rooms. |
| src/main/HyperBotsSettings.test.ts | Runtime/IPC compatibility, invalid shape/direct-room rejection and 24-room acceptance. |
| src/renderer/features/hyper-bots/HyperBotsController.test.ts | Existing guarantees plus selection, summaries, other-room events, draft isolation and stale settings reads. |
| src/renderer/features/hyper-bots/HyperBotsPage.test.tsx | New markup while retaining approvals, all delivery actions, drafts, model behavior and settings protections. |
| src/renderer/features/hyper-bots/HyperBotSettings.test.ts | Slugs, bot cap/defaults, deletion cleanup, group membership rules and tool descriptions. |
| src/renderer/features/hyper-bots/HyperBotPort.test.tsx | Direct/group markup, dialog picker counts, settings limits, sidebar status and transcript grouping. |
| src/renderer/features/sidebar/SidebarButtons.tsx | HyperBotsButton label changed to Hyper-Bot. |
| src/renderer/features/sidebar/HyperSidebarRail.tsx | Bots rail label and tooltip changed to Hyper-Bot. |
| src/renderer/features/tabs/plugin.ts | Bots tab title changed to Hyper-Bot; local-tool:bots preserved. |
| docs/HYPER_BOTS.md | Screen, migration, code inventory, licensing and validation handoff. |

### Implementation verification (2026-11-17)

- npm run typecheck: passed (main and renderer TypeScript projects).
- npx vitest run src/main/HyperBots src/renderer/features/hyper-bots src/shared: 18 test files passed, 229 tests passed.
- No production build, Electron launch, screenshot capture or mock app harness was run. The real-app screenshot review, including 900px layout, light/dark/custom themes, picker scale and keyboard focus, remains for Claude as requested. Portaled dialogs and the page carry data-hyper-bot; stylesheet tokens are feature-scoped and mapped to app tokens. The separate avatar artwork notice is in NOTICE.md.

### Chrome panel and integration marks verification (2026-11-17)

- npm run typecheck: passed.
- npx --offline --no-install vitest run src/renderer/features/hyper-bots src/renderer/features/home src/renderer/features/tabs src/renderer/features/sidebar: 13 files, 131 tests passed. Includes temporary collapse/restore, manual override and responsive transitions, stale slot-owner cleanup, tool/provider mapping, unique SVG references, and the empty group-list action.
- Electron and mock harnesses were not launched. Claude should review chrome/card title alignment, entering/switching/closing tabs, rail/header/hotkey overrides, the 899/900px boundary, the details overlay/scrim, dialogs opened from the chrome list (focus restoration and theme scope), and 14–16px logos in light/dark/custom themes with increased text scale.

## Distribution from General

Every workspace initializes a **General** document containing **Hyper-Kanban** and **Hyper-Event**. They aggregate work across projects. Existing marked widgets move under General with the same view/database IDs, names, extras, favorites and pins. The migration finds markers rather than names, respects a renamed General page, and seeds its editable description only when creating it. One main-process queue deduplicates all three views when Home, Task Hub, the calendar pin and bots initialize together.

| Tool | Access | Behavior |
| --- | --- | --- |
| `hypertask_list_projects` | Read | Dedicated top-level projects, with Kanban, Gantt and native Calendar IDs and workspace paths. Excludes General and its aggregate widgets. |
| `hypertask_create_project_view` | Write | Creates a missing `board`, `gantt`, `calendar` or `grid` (table) inside a listed project. Reuses an existing view of that kind. Gantt uses Grid with `hyper_layout: 'gantt'`; a table is a plain Grid. |
| `hypertask_move_task` | Write | Copies title, description, status, verified assignees and dates into a project task view, then removes the source after saving. Custom source properties are retained in the description. The task stays visible in General as a project item. |
| `hypertask_list_calendars` | Read | Native calendars and project paths, explicitly identifying General Hyper-Event. |
| `hypertask_search_events` | Read | Native calendar rows, descriptions, start/end timestamps and all-day state; supports title, row ID, time range and pagination. General searches include every accessible project calendar and General’s own rows, deduplicating linked views. |
| `hypertask_create_event` | Write | Native calendar row using the calendar's configured date field and layout settings. Creates a date field if needed. |
| `hypertask_update_event` | Write | Changes a native event's title, description or dates after looking it up. |
| `hypertask_move_event` | Write | Saves the event in a project calendar before removing its source. It remains visible in General through the live project overlay. |

**General is live across projects.** Hyper-Event overlays every native Calendar-layout view under a dedicated top-level project, alongside General's own events and Outlook. Project events are read from their original database; moving an event out of General removes its old row and leaves one visible project event. Each chip shows its project in the same colour as Home's project filter. Click it to edit through the source calendar's normal event editor. Drag and resize project events in their project calendar; General explains that when a drag is attempted. Home's two project controls share one selection, including No project for General's own rows and Outlook events. Every project is listed even before it has tasks or events, while General and its aggregate widgets are excluded.

Calendar reads retain the current chips while refreshing and debounce database/row notifications. Reads use bounded concurrency and retain only visible date overlaps. The existing core has no range-query endpoint, so it must read the source Date cells to resolve overlap and range ends; it does not scan every property or create copies. Linked views sharing the same database/date field produce one event. Locked, trashed and inaccessible sources or ancestors are excluded.

**General searches.** Both **hypertask_search_tasks** (General destination) and **hypertask_search_events** (General/default calendar) include project items without requiring a sync first. Each aggregate result includes **viewId** for subsequent edits, **project: { id, name }** for project items or **null** for General's own items, and **generalOwn: false | true**. Use the result's source **viewId** and **rowId** when editing or moving it. Pagination is over the current deduplicated source inventory. Task searches prefer the project row over an existing General mirror with the same stable Hub origin; linked views of a database are read once. Outlook events continue to use Outlook tools.

Kanban aggregation extends the existing Task Hub/Home origin-key sync instead of adding a second projection. Automatic native sources run even when optional external-service setup is incomplete. Status and title changes in Home write back to the accessible project row, preserving equivalent native status names, and later project edits refresh Home. Concurrent reconciliations serialize; source removal or lost access removes its managed native aggregate card. A move returns **visibleInGeneral: true**, the destination project, and a message that it stays visible as a project item. It does not create another independent General task or event.

Task moves between linked views of the same database are refused because the row is already available there. Rows with document content or attachments are kept in place and the bot reports that those need transfer in the app. A failed destination write leaves the source intact. A failed or uncertain second step reports both source and destination row IDs; inspect them before retrying.

Task Hub mirrors retain their General aggregate card. Distribution creates or reuses one destination mirror carrying the same Hub origin, then sets the General card's Project and its stable project assignment. Sync respects that assignment, including after a project rename, and continues reconciling the aggregate card. The bot reports `mode: 'project-assignment'` and `sourceRetained: true`. Repeated distribution to that destination reuses its mirror.

Calendar timestamps use ISO 8601 with an explicit UTC offset. All-day ranges use an exclusive end; without an end, a new all-day event lasts one day and a timed event lasts one hour. Gantt task dates continue to use local `YYYY-MM-DD` dates. Native calendar tools do not send invitations or modify Outlook overlays; use the existing Outlook tools for those operations.

`hypertask_create_task` and `hypertask_create_event` accept an optional `source: { subject, id?, link? }` (at least an ID or link is required). The reference is appended to the description, so an Outlook email read with `outlook_read_message` can become a project task or meeting without resending the email.

**Hyper Distribute from General** is seeded once into the editable Global Skills library. It guides project discovery, owner clarification for ambiguous items, missing-view creation, task and native-event distribution, email references and result summaries. Its edits and deletion persist. The skill itself grants no connector permissions: the usual enabled-tool checklist, approval policies and account/workspace fingerprints apply. Existing Scout installations gain the distribution tools once when project tools were already enabled; subsequent opt-outs persist.


### Creating and sharing projects

- `hypertask_create_project` (write) creates a top-level document in the current sidebar space, or in Private for a cloud workspace / Public for local root mode. Arguments: required `name`, optional `description`, emoji `icon`, and `views: ["kanban", "gantt", "calendar"]`. The description is seeded through CreateView only; existing documents are never overwritten. The approval shows the name, description, views, icon and destination. The result includes `projectId` and child `viewId` values. If an initial view or icon fails, the result retains the created project and saved child IDs; inspect the project and add missing views instead of creating it again.
- Duplicate top-level names (trimmed, case-insensitive, Unicode-normalized) return `created: false`, `duplicate: true`, `existingProjects` with IDs, and `requiresOwnerConfirmation: true`. Ask the owner whether to reuse the existing project. Set `allowDuplicate: true` only after the owner explicitly confirms a second project. General and its descendants cannot be destinations for these project tools.
- `hypertask_list_project_members` (read, `projectId`) returns cached page sharing entries and their access levels, alongside current workspace member names, emails and roles. HyperCloud refreshes the page entries in the background. Explicit page sharing is separate from workspace membership and inherited/public workspace access. This uses GetSharedUsers and GetWorkspaceMembers. GetMemberInfo accepts a UID, so it cannot resolve arbitrary email addresses; use the two people-search tools instead.
- `hypertask_share_project` (write, delivery) accepts `projectId`, `people: [{ name, email }]` and `accessLevel`: `readOnly`, `readAndComment`, `readAndWrite` or `fullAccess`, matching the page access UI. The runtime verifies recipient emails against the owner's typed words in the room or structured `hypertask_find_people` / `outlook_search_people` results from the run. Guessed emails and addresses from message bodies do not qualify. The strict schema validates the email format.
- The dedicated Share and invite card identifies the workspace and project, the requested access level, and the planned invitation and page access for each recipient. Only workspace owners can send new workspace invitations. Workspace Members inherit Full access to public projects and the project creator retains Full access. The tool refuses grants below that inherited access when it can identify the recipient’s role. A non-member receives InviteWorkspaceMember with the Member role (the Members settings flow), followed by SharePageWithUser with `autoConfirm: false`. Existing workspace members are shared directly. Invitation acceptance may remain pending; successful page-share requests do not claim the recipient has accepted.
- Sharing uses the share UI's cloud-workspace gate (ServerW) and also refuses Local authentication. Local/offline workspaces can create projects and distribute native items, but sharing and sharing-membership inspection require a HyperCloud sign-in and a cloud workspace. No cloud sharing request is attempted after that refusal. The tool reports sign-in, permission and connection failures without including raw server messages. A network failure, timeout or indeterminate server error during delivery leaves its outcome unknown.
- Approval fingerprints pin account, workspace, project, current space for creation, recipients, access level and invitation plan. Mutations share the native task/event queue. Notification attempts are recorded in the account's existing atomic Bots state file before each core event, per workspace/email and project/email/access level. Successful or uncertain invitations and shares are never resent automatically, including after restart. A definite refusal can be retried after resolving the error. Per-person results preserve successful steps, identify failed/unknown steps and report unattempted recipients after cancellation or an account switch. If the share cache has not refreshed, a prior accepted delivery is reported as pending verification, without claiming verified access.

The editable built-in **Hyper Distribute from General** now asks before creating a missing project or inviting anyone, creates the necessary views, shares with verified people, then distributes tasks and native meetings. Untouched v1 copies upgrade once; owner edits and deletions persist. **Hyper New Shared Project** provides the same sequence in a short standalone skill. Skills grant no connector permissions. The default Scout gains the new tools once when project tools were already enabled; later opt-outs persist.

Validation is in HyperBotsProjectManagement.test.ts (mocked cloud deliveries, no real invitations), HyperBotsDistribution.test.ts (local core creation/distribution), and the Bots runtime/settings/store suites. No Rust changes are required.
