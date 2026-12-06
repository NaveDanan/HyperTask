# HyperTask language and direction

Choose English or עברית in Settings → Desktop → Language; Settings → Appearance
keeps the full language list. The core's appearance locale is the saved
preference. The Desktop, Appearance and sign-in pickers all use
`appearanceActions.setLocale`. Bots can read the language but never change it.
The existing renderer cache warms new windows
and publishes changes to the voice overlay. The main process keeps its own copy
for the tray and for windows whose renderer cache is empty; a window that has
neither stays hidden until the launcher applies the core's language. The main window and voice overlay
share a renderer entry point and get the same HTML attributes and Base UI
`DirectionProvider`. The system tray uses Electron's native menu and has no
renderer document.

## Add translations

1. Give your area two files in `src/renderer/i18n/areas`, such as
   `HyperReminders.en-US.json` and `HyperReminders.he.json`. Vite loads them
   automatically. Each pair owns a top-level namespace, such as `hyperReminders`.
   Use dotted keys such as `hyperReminders.editor.save` in components and nested
   objects in the two JSON files. Keep the keys and placeholders aligned.
2. Render strings with `const { tr, plural } = useTr()` so an open screen updates
   when the locale changes. Use `tr()` from `@/i18n` for event handlers that run
   outside React. Translate labels, helper text, error messages and accessibility
   text. Reuse an upstream key when its wording fits.
3. Supply English for every key. The selected locale's area file overlays its
   upstream catalog. Missing entries fall back to the merged English catalog.
   Leave the upstream translation files and other areas' files to their owners.
   The Desktop and Settings catalogs contain the worked examples.

Use `tr('hyperReminders.editor.saved', { namedArgs: { title } })` for an entry
such as `Saved {title}`. Positional placeholders use `{}` with the `args`
array. For plural entries use `plural(key, count)` with an object containing
`one`, `other` and any locale-specific forms such as Hebrew `two`. `plural`
fills the first `{}` with the count. Use a named placeholder and
`Intl.NumberFormat` when the number needs locale formatting. The translator
uses the active locale's plural rules and falls back to English when the
locale-specific form and its `other` form are both missing.

Locale tests can import `withHyperTestLocale` from
`@/i18n/HyperLocaleTestHelpers`. It loads the real catalog and restores the prior
locale. Run `missingHyperTranslationKeys(keys)` inside that helper to catch
unresolved keys. Assert the expected Hebrew text when a test needs to catch
English fallback.

## Build and check RTL

- Use `ms-*/me-*`, `ps-*/pe-*`, `start-*/end-*`, `border-s/e`,
  `rounded-s/e` and `text-start/end` for layout. These and `rtl:` are built
  into Tailwind v4. In CSS and React styles use `margin-inline`,
  `padding-inline-start`, `insetInlineStart` and related logical properties.
  Physical coordinates still belong in pointer, canvas and viewport math.
- Put `hyper-mirror-icon` on horizontal navigation icons. For a mirrored
  chevron that rotates down, use
  `rotate-[calc(90deg*var(--hyper-inline-sign))]` in its expanded state.
  Keep checkmarks, up/down arrows, logos and external-link icons as drawn.
  Where an icon is passed as a component, use `hyperMirrorIcon(Icon)` from
  `components/HyperDirectionalIcon`. Use its `HyperListOrderedIcon`,
  `HyperListChecksIcon` and `HyperListTodoIcon` so digits and checkmarks move
  to the right without reading backwards. Give a single-line `dir="auto"`
  label `hyper-text-ui-start` to align it with the row's start in Hebrew.
  Caption buttons and dismiss buttons follow the inline end: the title bar's
  minimize, maximize and close inherit the document direction, so close is
  outermost at the left in Hebrew. Don't force `dir="ltr"` or reorder them.
- Choose Base UI's `side="inline-start"` or `side="inline-end"` for horizontal
  popups. Both `align="start"` and `align="end"` follow the provider. The old
  `HypertaskPopover` mirrors its legacy placement names. Sheets likewise
  interpret the existing `left` and `right` side values as inline start and end
  so selectors using `data-side` continue to work.
- Multiply signed `translateX` distances by `var(--hyper-inline-sign)`, or use
  `animate-in hyper-slide-in-from-start` / `hyper-slide-in-from-end`. Set
  `--hyper-slide-distance` for custom distances. Use `useHyperDirection()` for
  JS drag geometry and directional keyboard controls. Keep the shared Switch
  when possible so the thumb moves inward from either inline start.
- Wrap unknown user content with `dir="auto"` or use `<bdi>` for a name inside
  a sentence. Keep code, URLs, paths and key combinations LTR. Format numbers
  and dates with `Intl` and the locale from `useI18nStore(s => s.locale)`.
  Keep IDs, protocol values and stored paths independent of translated labels.
- In Electron, open Settings → Desktop. Switch to עברית with the dialog still
  open. Check the nav edge, menu and tooltip anchoring, mixed Hebrew/English
  labels, keyboard focus and switch thumb motion in both directions. Drag the
  sidebar divider and try a horizontal range slider. Open the voice overlay
  and switch back to English while it is visible. Relaunch and check the
  selected language. For browser screenshots, use `npm run harness:compile`,
  `npm run build`, `npm run harness` and `npm run harness:shot -- <url> <steps.json>`.
  Verify each changed area's tests and run `npm run typecheck`.

## Text from the main process

Main has no catalog. It sends English text with a stable code or key, and the
renderer translates it; a missing key always shows main's English, so English
looks the same as before.

- App updates: `HyperUpdateState.errorCode` names an entry of
  `HYPER_UPDATE_ERRORS` (`@shared/HyperUpdates`). The renderer shows
  `hyperUpdates.error.<code>` and falls back to `error`.
- Outlook connection reasons: main's reasons are listed by code in
  `HYPER_OUTLOOK_REASONS` (`@shared/HyperOutlookPresence`); the English text is
  the code on the wire. `hyperOutlookReasonText` shows
  `hyperOutlook.reason.<code>` and keeps any diagnostic that follows it, such as
  `RPC_E_DISCONNECTED: …`, as reported. Settings → Connections → Outlook, the
  Outlook notice and the calendar toolbars use it.
- Bot approval cards and tool steps: row labels use `row.id`, or a key made from
  the English label, under `hyperBots.approval.row`. Destinations use
  `destinationText`. The Outlook organizing summaries are built from
  `hyperBots.approval.text.summary.*`. Tool titles come from
  `hyperBots.tools.label`.
- Reminders: a task or event row without a title is saved under the stable
  English kind name (`hyperReminderUntitled`), because the reminder protocol and
  its emails need a title. `hyperReminderShownTitle` shows the kind name in the
  current language, also for reminders that earlier builds saved with the Hebrew
  name. A row titled exactly "Task", "Event", "משימה" or "אירוע" therefore
  shows the kind name in the current language.
- The tray has its own English and Hebrew labels in `HyperTray.ts`. On the first
  start after an upgrade, when main has no saved copy of the language yet, it
  reads the core's appearance setting for up to 3 seconds before building the
  menu.

Still English, and why:

- Outlook's, Windows' and Jira's own error text, HRESULTs and PowerShell
  diagnostics. They are shown as reported so they can be looked up.
- Less common Outlook bridge errors outside `HYPER_OUTLOOK_REASONS`, such as
  directory search timeouts and "Outlook did not give this folder". Most of
  them reach the bot as tool results, not the owner.
- Hyper-Bot run and tool errors (for example "Reached the step limit (50)…"),
  approval summaries other than the Outlook organizing ones, and the values in
  approval-card rows, such as "Not saved" or "20 rows × 2 columns". Main writes
  these for the bot and the owner in one text. Translating them needs codes in
  each tool, which is a separate change.
- Connection details in Hyper-Bot settings (for example
  "Classic Outlook is available") and the model endpoint's problem text.
- Native dialogs and notifications that main opens itself, other than the tray
  and reminder notifications.
- Reminder emails, which the cloud sends with the saved title.

## Phase 2 inventory and ownership

These approximate counts come from JSX text and label-like literals, physical
CSS and utility names, and horizontal icons in non-test renderer source.
They miss some indirect copy and include some intentional screen coordinates.
Paths are relative to `src/renderer` unless otherwise specified.

| Area | English literals | Direction hits |
| --- | ---: | ---: |
| `features/auth`, `home`, `hyper-home` | 28 | 18 |
| `features/hyper-bots` | 340 | 48 |
| `features/hyper-database` | 258 | 49 |
| `features/hyper-document` | 144 | 9 |
| `features/hyper-entra`, `hyper-nod` | 27 | 1 |
| `features/hyper-openbot`, `hyper-openui` | 164 | 15 |
| `features/hyper-outlook`, `hyper-people` | 54 | 15 |
| `features/hyper-reminders`, `hyper-window` | 0 | 0 |
| `features/hyper-task-hub` | 264 | 8 |
| `features/hyper-voice` | 78 | 22 |
| `features/jira` | 62 | 10 |
| `features/plugins`, `view`, `view-header` | 6 | 13 |
| `features/search`, `sidebar`, `tabs` | 21 | 20 |
| `features/settings` | 286 | 63 |
| `components/app`, `components/ui`, `ui` | 24 | 57 |
| `components/reui` | 9 | 60 |
| Top-level file browser and icons in `components` | a few | a few |
| `startup`, `theme` | 9 | 0 |
| `backend`, `hooks`, `i18n`, `icons`, `lib`, `public`, `styles` | minimal | minimal |

| Package | Owned paths | Approximate literals |
| --- | --- | ---: |
| Bots | `features/hyper-bots/**`. Start when the current bot edits land. | 340 |
| Documents and data views | `features/{hyper-database,hyper-document,plugins,view,view-header}/**`, `components/reui/**` | 417 |
| Settings and integrations | `features/{settings,hyper-voice,hyper-entra,hyper-nod,hyper-outlook,hyper-people,jira,hyper-reminders}/**`. This package also owns native tray labels in `src/main/HyperTray.ts` and any locale handoff they need. | 507 |
| Workspace and productivity | `features/{auth,home,hyper-home,hyper-task-hub,hyper-openbot,hyper-openui,hyper-window,search,sidebar,tabs}/**`, `components/{app,ui}/**`, `components/Hyper*.tsx`, `ui/**`, `startup/**`, `theme/**` | 510 |

Each package adds its own catalog pairs and tests. Route cross-package changes
to the owner of the file, for example a Task Hub settings row in
`features/settings` belongs to Settings and integrations. Keep the loader and
direction stylesheet shared by using the existing keys, utilities and hooks.
