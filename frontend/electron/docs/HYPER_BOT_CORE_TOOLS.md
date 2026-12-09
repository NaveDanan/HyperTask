# Hyper-Bot core tools (developer guide)

Core tools let a bot do in the HyperTask app what the owner can do in its window: pages, documents, search, reminders and settings, members and sharing, databases, Task Hub, the sidebar, window tabs and theme, and a few desktop services. Every bot has them without the owner enabling them. Bot settings lists them only when **Settings → Desktop → Developer mode** is on. Approval cards always show them, with their label.

This guide covers how the framework fits together, how to add a domain, the approval rules, the tool list, and what bots deliberately cannot do. For the product side of Hyper-Bot, see [HYPER_BOTS.md](HYPER_BOTS.md).

## The framework

| Piece | File | What it does |
| --- | --- | --- |
| Domain catalog | `src/shared/HyperBotsCore<Domain>.ts` | `hyperBotsCoreDomain(group, label, summary, tools)`: each tool's name, `access` (`read` or `write`), label, and the optional `destructive`, `requiresExplicitAllow` and `scope` flags. Shared by main and renderer. |
| Catalog registry | `src/shared/HyperBotsCoreTools.ts` | `HYPER_BOTS_CORE_DOMAINS`, merged into `HYPER_BOTS_TOOLS` (`src/shared/HyperBots.ts`) with `core: true`. |
| Implementation | `src/main/HyperBotsCore<Domain>.ts` | A factory `(context) => HyperBotsTool[]` built with `hyperBotsCoreTool(...)`. One factory may implement several catalog domains (databases implements `core-database` and `core-database-views`). |
| Building blocks | `src/main/HyperBotsCoreKit.ts` | Core events pinned to the runtime's account and workspace (`hyperBotsCoreEvents`), argument helpers, fingerprints and `hyperBotsCoreVerify`, owner-visible text (`hyperBotsCoreIsolate`, `hyperBotsCoreNamed`), paging (`hyperBotsCoreSlice`), and `hyperBotsCoreWorkspaceBinding`. |
| Runtime registry | `src/main/HyperBotsCoreTools.ts` | `HYPER_BOTS_CORE_FACTORIES`, and `hyperBotsCoreTools(context)`, which checks every tool against the catalog (known name, same access, no duplicates, a `bind`) and adds the workspace to every workspace write's approval card. |
| Loader | `src/main/HyperBotsCoreLoader.ts` | The `hypertask_core_tools` catalog tool and one system-prompt line. These are always sent. A domain's specs are sent only after the model loads that domain. |
| App services | `src/main/HyperBotsCoreHost.ts` | Optional services outside the Rust core: Task Hub, the window bridge (tabs, theme), Outlook, Hyper Voice. If a service is missing, the tools that need it refuse with a clear message. |

### Binding: what an approval covers

Every core tool has a `bind(args)`. The runtime calls it when the call is proposed and again right before the call runs. It returns:

- `destination`, the text shown on the approval card.
- `card`, optional rows on the card.
- `fingerprint`, a hash of exactly what the owner approves.

If the fingerprint changes before the call runs, the call never runs against the changed target. A write the owner approved, or a call a turn's approval covered, is skipped with "The destination or item changed after approval", and the bot asks the owner to start a new turn. A call that ran only because the permission level allowed it goes back to the owner for a decision on the new card. `run` gets the approved fingerprint and calls `hyperBotsCoreVerify` against the state it is about to change, so nothing runs against something the owner did not see.

- **Reads** bind with `hyperBotsCoreWorkspaceBinding`. The destination is `HyperTask workspace ⁨Name⁩ · ID …`. The fingerprint is the account plus the workspace, the same for every core read. As a result, when the owner approves a turn's reads, the approval covers reads in that workspace only, and never carries into another workspace or account.
- **Writes** resolve what they act on in one *scope* function, which both `bind` and `run` use. The scope returns the card, the destination and a fingerprint covering the account, the workspace ID, the item IDs and every fact the card shows. The runtime registry then adds a **Workspace** row (name and ID) to the card. It skips the row when the binding already shows the workspace's ID, as database cards and reminder destinations do. The registry reads the workspace before and after the domain's bind, and refuses if it changed in between.
- **Workspace-independent writes** declare `scope` in the catalog. Use `'account'` for an account setting that applies in every workspace, and `'computer'` for an app setting on this computer. Their cards name no workspace. Today these are appearance, date/time format, notifications, display name and colour theme. `src/main/HyperBotsCoreTools.test.ts` pins this list, so a new entry is a deliberate decision.

### What the model is sent

Each request carries the `hypertask_core_tools` spec, with one summary line per domain (about 3,000 characters for all domains), plus a system-prompt line of under 400 characters. When the model calls `hypertask_core_tools` with a domain, that domain's specs join the tool list for the rest of the run. Loading needs no approval, because it reads and changes nothing.

`src/main/HyperBotsCoreTools.test.ts` keeps these limits:

- Each domain's specs stay under 25,000 characters of JSON. Domains measure from 1.4k (search) to 17.7k (database fields & views). If a domain grows past the limit, split it, as databases was split, rather than raising the limit.
- The catalog tool stays under 4,000 characters.
- The prompt line stays under 600 characters.

## Adding a domain

1. **Catalog.** In `src/shared/HyperBotsCore<Domain>.ts`, add `export const HYPER_BOTS_CORE_<DOMAIN> = hyperBotsCoreDomain('core-<domain>', label, summary, { tool_name: { access, label, destructive?, requiresExplicitAllow?, scope? } })`.
   - Use lowercase snake-case tool names. A name must be unique across all tools, core or not.
   - Keep the summary short: the model gets it on every request.
2. **Register the catalog.** Add the domain to `HYPER_BOTS_CORE_DOMAINS` in `src/shared/HyperBotsCoreTools.ts`.
3. **Implement it.** In `src/main/HyperBotsCore<Domain>.ts`, add `export const hyperBotsCore<Domain>Tools: HyperBotsCoreFactory = context => [hyperBotsCoreTool(name, zodSchema, description, summarize, run, { bind }), ...]`.
   - Use `hyperBotsCoreEvents(context, signal)` for core events. It refuses when the account or workspace changed.
   - Give every read `{ bind: (_, signal) => hyperBotsCoreWorkspaceBinding(context, signal) }`, and verify the approved fingerprint in `run`.
   - Give every write a scope function, used for `bind` and in `run` before any change. Include `context.userKey` and the workspace ID in its fingerprint.
   - List every core event the domain sends in an exported `HYPER_BOTS_CORE_<DOMAIN>_EVENTS`, and test that the tools send nothing else.
4. **Register the implementation.** Add the factory to `HYPER_BOTS_CORE_FACTORIES` in `src/main/HyperBotsCoreTools.ts`.
5. **Test and document.**
   - Add `src/main/HyperBotsCore<Domain>.test.ts`. The fakes in `HyperBotsCoreHost.test-support.ts` cover the core identity and window bridge.
   - The registry tests check the new domain automatically: every catalog tool implemented once, reads bound to the workspace, writes naming the workspace, and size limits.
   - Refresh the generated list below with `HYPER_UPDATE_DOCS=1 npx vitest run src/shared/HyperBotsCoreToolsDoc.test.ts`.

## Approval rules

`hyperBotsToolPolicy` in `src/shared/HyperBots.ts` and the bots runtime (`src/main/HyperBotsRuntime.ts`) apply these rules, in order:

1. **The owner's choice wins.** An explicit per-tool Allow or Ask in Bot settings (Developer mode) overrides everything below.
2. **Destructive tools ask every time** at every permission level, unless the owner set an explicit per-tool Allow. Writes that overwrite existing content (`requiresExplicitAllow`) do the same.
3. **Writes ask unless the bot is on Full.**
4. **Reads ask at Supervised and run at Elevated and Full.** At Supervised, one approval can cover a turn's reads, but only in the account and workspace the owner approved them for.
5. **Settings migrations never add a per-tool Allow for a core tool.** Core tools are never stored in a bot's tool list, so an upgraded bot gets them under the permission level it already has, by the rules above. A bot already on Full runs core reads and ordinary core writes without asking; destructive and `requiresExplicitAllow` tools still ask until the owner sets an explicit Allow. Changing a permission level clears per-tool Allow choices.
6. **Never in shared cloud rooms.** Shared HyperCloud runs get neither core tools nor the `hypertask_core_tools` catalog, whatever the contribution's capability list says. In interactive runs, only read tools are offered.

## What bots deliberately cannot do

No core tool exists for these, and the Settings pages that hold them are not on the list a bot may open (`HYPER_BOTS_CORE_FORBIDDEN_SETTINGS_PAGES` in `src/shared/HyperBotsCorePersonal.ts`, kept apart by a test):

- Sign in or sign out, change the password or email, or delete the account.
- Create, delete, leave or switch workspaces, accept invitations, or transfer ownership.
- Billing, plans or subscriptions.
- Cloud or self-hosted server setup, AI endpoints and API keys, or any connection's credentials (Jira, Outlook, Entra, OpenBot, voice providers).
- Company certificates.
- Any bot's own settings, tools or permissions.
- Developer mode, feature flags or the update endpoint.
- Send Nods.
- Read or write vault credentials (vault tools are a separate, owner-enabled connection, not core tools).

## Domains and tools

<!-- core-tool-catalog:start — generated from the catalog by src/shared/HyperBotsCoreToolsDoc.test.ts; do not edit by hand -->
11 domains, 92 tools.

### Workspace & pages (`core-workspace`)

Summary sent to the model: pages and views of the current workspace: list the page tree, read, create (document, grid, board, calendar, gantt), rename, set icons, move, duplicate, favorites, recent pages, lock, trash and restore, permanently delete, and open a page for the owner.

| Tool | Access | Label (Bot settings, approval cards) | Default approval |
| --- | --- | --- | --- |
| `hypertask_list_pages` | read | List workspace pages | asks at Supervised (once per turn) |
| `hypertask_get_page` | read | Read page details | asks at Supervised (once per turn) |
| `hypertask_list_recent_pages` | read | List recent pages | asks at Supervised (once per turn) |
| `hypertask_list_favorites` | read | List favorite pages | asks at Supervised (once per turn) |
| `hypertask_list_trash` | read | List pages in the trash | asks at Supervised (once per turn) |
| `hypertask_open_page` | read | Open a page in the app window | asks at Supervised (once per turn) |
| `hypertask_create_page` | write | Create pages | asks unless Full |
| `hypertask_update_page` | write | Rename pages and change icons | asks unless Full |
| `hypertask_move_page` | write | Move pages | asks unless Full |
| `hypertask_duplicate_page` | write | Duplicate pages | asks unless Full |
| `hypertask_set_favorite` | write | Add or remove favorites | asks unless Full |
| `hypertask_set_page_lock` | write | Lock and unlock pages | asks unless Full |
| `hypertask_restore_page` | write | Restore pages from the trash | asks unless Full |
| `hypertask_trash_page` | write | Move pages to the trash | destructive: asks every time unless explicitly allowed |
| `hypertask_delete_page_permanently` | write | Permanently delete pages from the trash | destructive: asks every time unless explicitly allowed |

### Documents (`core-documents`)

Summary sent to the model: content of any document page: read it in parts, create a document page (Markdown, Rich Text, HTML or interactive) under any page, append a section, edit with exact find/replace, or rewrite it.

| Tool | Access | Label (Bot settings, approval cards) | Default approval |
| --- | --- | --- | --- |
| `hypertask_read_doc_page` | read | Read document pages | asks at Supervised (once per turn) |
| `hypertask_create_doc_page` | write | Create document pages | asks unless Full |
| `hypertask_append_doc_page` | write | Add sections to document pages | asks unless Full |
| `hypertask_edit_doc_page` | write | Edit and rewrite document pages | asks every time unless explicitly allowed |

### Search (`core-search`)

Summary sent to the model: search the whole workspace: page titles, document text and database rows, with IDs, paths and snippets.

| Tool | Access | Label (Bot settings, approval cards) | Default approval |
| --- | --- | --- | --- |
| `hypertask_search_workspace` | read | Search the workspace | asks at Supervised (once per turn) |

### Personal settings & reminders (`core-personal`)

Summary sent to the model: the owner’s reminders (list, create, edit, remove), notification inbox, profile and display name, appearance (light/dark, font), date/time formats, notifications on/off, and opening a Settings page.

| Tool | Access | Label (Bot settings, approval cards) | Default approval |
| --- | --- | --- | --- |
| `hypertask_list_reminders` | read | List reminders | asks at Supervised (once per turn) |
| `hypertask_list_inbox` | read | Read the notification inbox | asks at Supervised (once per turn) |
| `hypertask_get_profile` | read | Read the owner’s profile | asks at Supervised (once per turn) |
| `hypertask_get_settings` | read | Read appearance, date/time and notification settings | asks at Supervised (once per turn) |
| `hypertask_open_settings` | read | Open a Settings page | asks at Supervised (once per turn) |
| `hypertask_create_reminder` | write | Create reminders | asks unless Full |
| `hypertask_update_reminder` | write | Edit reminders | asks unless Full |
| `hypertask_remove_reminder` | write | Remove reminders | destructive: asks every time unless explicitly allowed |
| `hypertask_update_appearance` | write | Change light/dark mode and font | asks unless Full; not workspace-bound (account setting) |
| `hypertask_update_date_time_format` | write | Change date and time formats | asks unless Full; not workspace-bound (account setting) |
| `hypertask_set_notifications` | write | Turn notifications on or off | asks unless Full; not workspace-bound (account setting) |
| `hypertask_update_display_name` | write | Change the display name | asks unless Full; not workspace-bound (account setting) |

### Workspace members & sharing (`core-workspace-members`)

Summary sent to the model: the current workspace and its people: workspace info, rename or change its icon, list workspaces, members and received invitations, invite a member, change a member’s role, remove a member, and share pages with members.

| Tool | Access | Label (Bot settings, approval cards) | Default approval |
| --- | --- | --- | --- |
| `hypertask_get_workspace` | read | Read workspace details | asks at Supervised (once per turn) |
| `hypertask_list_workspaces` | read | List the owner’s workspaces | asks at Supervised (once per turn) |
| `hypertask_list_workspace_members` | read | List workspace members | asks at Supervised (once per turn) |
| `hypertask_list_workspace_invitations` | read | List invitations the owner received | asks at Supervised (once per turn) |
| `hypertask_list_page_shares` | read | List who a page is shared with | asks at Supervised (once per turn) |
| `hypertask_list_shared_pages` | read | List pages shared with the owner | asks at Supervised (once per turn) |
| `hypertask_update_workspace` | write | Rename the workspace or change its icon | asks unless Full |
| `hypertask_invite_workspace_member` | write | Invite people to the workspace | destructive: asks every time unless explicitly allowed |
| `hypertask_update_member_role` | write | Change a member’s role | destructive: asks every time unless explicitly allowed |
| `hypertask_remove_workspace_member` | write | Remove members from the workspace | destructive: asks every time unless explicitly allowed |
| `hypertask_share_page` | write | Share pages with members | destructive: asks every time unless explicitly allowed |
| `hypertask_unshare_page` | write | Remove people from a shared page | destructive: asks every time unless explicitly allowed |

### Databases (`core-database`)

Summary sent to the model: data in grid, board (Kanban), calendar and Gantt views: read a database’s fields (IDs, types, options) and rows; create, edit, move, duplicate and delete rows and cells of any type; export CSV to files.

| Tool | Access | Label (Bot settings, approval cards) | Default approval |
| --- | --- | --- | --- |
| `hypertask_db_get_schema` | read | Read database structure | asks at Supervised (once per turn) |
| `hypertask_db_list_rows` | read | List database rows | asks at Supervised (once per turn) |
| `hypertask_db_get_row` | read | Read a database row | asks at Supervised (once per turn) |
| `hypertask_db_create_rows` | write | Create database rows | asks unless Full |
| `hypertask_db_update_cells` | write | Edit database cells | asks unless Full |
| `hypertask_db_duplicate_row` | write | Duplicate database rows | asks unless Full |
| `hypertask_db_move_row` | write | Move database rows | asks unless Full |
| `hypertask_db_delete_rows` | write | Delete database rows | destructive: asks every time unless explicitly allowed |
| `hypertask_db_export_csv` | write | Export a database view to CSV | asks unless Full |

### Database fields & views (`core-database-views`)

Summary sent to the model: a database’s fields and views: create, rename, retype, duplicate, reorder and delete fields; select options; filters, sorts, board grouping, field visibility and width, calculations, board/calendar settings (field IDs come from hypertask_db_get_schema in core-database).

| Tool | Access | Label (Bot settings, approval cards) | Default approval |
| --- | --- | --- | --- |
| `hypertask_db_create_field` | write | Create database fields | asks unless Full |
| `hypertask_db_update_field` | write | Rename fields and change their format | asks unless Full |
| `hypertask_db_change_field_type` | write | Change a field’s type | destructive: asks every time unless explicitly allowed |
| `hypertask_db_duplicate_field` | write | Duplicate database fields | asks unless Full |
| `hypertask_db_move_field` | write | Reorder database fields | asks unless Full |
| `hypertask_db_delete_field` | write | Delete database fields | destructive: asks every time unless explicitly allowed |
| `hypertask_db_set_field_settings` | write | Show, hide and resize fields | asks unless Full |
| `hypertask_db_update_select_options` | write | Add, rename and recolor select options | asks unless Full |
| `hypertask_db_delete_select_options` | write | Delete select options | destructive: asks every time unless explicitly allowed |
| `hypertask_db_update_filters` | write | Change view filters | asks unless Full |
| `hypertask_db_update_sorts` | write | Change view sorts | asks unless Full |
| `hypertask_db_set_group_by` | write | Change board grouping | asks unless Full |
| `hypertask_db_set_calculation` | write | Change field calculations | asks unless Full |
| `hypertask_db_set_layout` | write | Change board and calendar settings | asks unless Full |

### Task Hub (`core-taskhub`)

Summary sent to the model: the owner’s Task Hub: read cards (tasks from every source) with status, rank and sources, source sync status and meeting briefs; accept, dismiss, change status, snooze, pin, rename and prioritize cards; prepare for meetings; add a card to Hyper-Kanban; read and change Settings → Task Hub (sources, names, working week, ranking, mail, status changes, AI summaries).

| Tool | Access | Label (Bot settings, approval cards) | Default approval |
| --- | --- | --- | --- |
| `hypertask_hub_list_tasks` | read | Read Task Hub cards and sources | asks at Supervised (once per turn) |
| `hypertask_hub_get_meeting_brief` | read | Read a meeting brief | asks at Supervised (once per turn) |
| `hypertask_hub_update_task` | write | Change Task Hub cards | asks unless Full |
| `hypertask_hub_meeting_prep` | write | Prepare for meetings in Task Hub | asks unless Full |
| `hypertask_hub_add_to_board` | write | Add Task Hub cards to Hyper-Kanban | destructive: asks every time unless explicitly allowed |
| `hypertask_hub_get_settings` | read | Read Task Hub settings | asks at Supervised (once per turn) |
| `hypertask_hub_update_settings` | write | Change Task Hub sources, names and working week | asks every time unless explicitly allowed |
| `hypertask_hub_set_ranking` | write | Change Task Hub ranking weights | asks unless Full |
| `hypertask_hub_update_permissions` | write | Change what Task Hub may read and change | asks every time unless explicitly allowed |

### Sidebar spaces & inbox (`core-sidebar`)

Summary sent to the model: sidebar spaces (create, rename, change icon and colour; never delete), the order of pinned favorites, and marking notification inbox items read, unread, archived or unarchived.

| Tool | Access | Label (Bot settings, approval cards) | Default approval |
| --- | --- | --- | --- |
| `hypertask_list_spaces` | read | List spaces | asks at Supervised (once per turn) |
| `hypertask_create_space` | write | Create spaces | asks unless Full |
| `hypertask_update_space` | write | Rename spaces and change their icons | asks unless Full |
| `hypertask_reorder_favorites` | write | Reorder pinned favorites | asks unless Full |
| `hypertask_update_inbox` | write | Mark inbox items read or archived | asks unless Full |

### Window tabs & colour theme (`core-window`)

Summary sent to the model: the app window’s tabs (list, open a page in a new or current tab, switch, close, pin or unpin) and its colour theme (list installed themes, choose one).

| Tool | Access | Label (Bot settings, approval cards) | Default approval |
| --- | --- | --- | --- |
| `hypertask_list_tabs` | read | List open tabs | asks at Supervised (once per turn) |
| `hypertask_open_in_tab` | read | Open a page in a tab | asks at Supervised (once per turn) |
| `hypertask_select_tab` | read | Switch to a tab | asks at Supervised (once per turn) |
| `hypertask_close_tab` | write | Close tabs | asks unless Full |
| `hypertask_pin_tab` | write | Pin and unpin tabs | asks unless Full |
| `hypertask_list_color_themes` | read | List colour themes | asks at Supervised (once per turn) |
| `hypertask_set_color_theme` | write | Change the colour theme | asks unless Full; not workspace-bound (computer setting) |

### People, Outlook & Hyper Voice status (`core-desktop`)

Summary sent to the model: look up a person by exact email (directory and Outlook), check whether Outlook is installed, running and connected, open a calendar event in Outlook, and read Hyper Voice’s speech model status and installed models.

| Tool | Access | Label (Bot settings, approval cards) | Default approval |
| --- | --- | --- | --- |
| `hypertask_lookup_person` | read | Look up a person by email | asks at Supervised (once per turn) |
| `hypertask_outlook_status` | read | Check Outlook status | asks at Supervised (once per turn) |
| `hypertask_outlook_open_event` | read | Open a calendar event in Outlook | asks at Supervised (once per turn) |
| `hypertask_voice_status` | read | Read Hyper Voice model status | asks at Supervised (once per turn) |
<!-- core-tool-catalog:end -->
