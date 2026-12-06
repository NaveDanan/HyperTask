# HyperGantt implementation decisions

This surface inherits the HyperTask design specification and the binding Gantt brief. It wraps the vendored MIT ReUI Gantt; vendor source and notices are unchanged.

- **Persistence:** `hyper_gantt` stores start/end, colour, progress and assignee field IDs, scale, list width, and zoom. The user's explicit request to persist zoom takes precedence over the brief's session-only zoom rule. Writes use the foundation's `updateViewExtra`, which merges extra and retains `hyper_layout` and unrelated keys. Settings writes are serialized to prevent rapid controls from overwriting each other. An in-flight schema hydration cannot replace a newer field choice.
- **Date boundary:** the core codec uses seconds. All-day database end days are inclusive; ReUI ends are exclusive. Multi-day ranges add/remove one calendar day at that boundary. Equal start/end days are milestones. Day gestures retain the original clock times and `includeTime` flags for timed cells, including each flag in two-field mode. Range edits retain reminder IDs.
- **Commit gate:** the vendored synchronous update gate starts an asynchronous core write and returns adjusted timing. An optimistic overlay lasts until the controller finishes its successful write and cell refetch. A pending row refuses a second simultaneous date gesture. Two-field edits and clears compensate the first successful mutation if the second fails; failed compensation requests explicit inspection of both fields.
- **Actual ReUI knobs:** layout sizes use `metrics` and `treePanel`, with `treePanel.onWidthChange`. The toolbar composes `GanttNavToday`, `GanttNavPrev`, `GanttNavNext`, `GanttTitle`, and a controlled Base UI Select, omitting hourly Day. `timelineLines` uses the object form with horizontal and vertical lines because the `vertical` shorthand removes row separators. Scoped classes align the 65px name header, today pill, 32px column-menu slot and drag ghost, and pin the name column when the list scrolls horizontally. `offDays.className` removes the current vendor's default weekend hatch. The vendored floating zoom control owns the buttons; its readout is portalled into that same control because the vendor has no readout slot. The whole control sits 48px above the timeline bottom and retains the vendor’s off-screen-chip displacement.
- **Colour:** the foundation Grid is a placeholder and exposes no existing select colour map. A local mapping of the existing protobuf enum to Tailwind colour variables supplies user-data colours, with `--muted-foreground` for no status. No hex colours were introduced.
- **Fields:** date auto-picking waits for loaded date cells. Progress prefers a named number field, otherwise a checklist. Number values are fractions only when all loaded values are in 0–1; the numeric progress field is loaded for all rows to make that decision stable. Checklist slider edits round to a count of completed items and update them in checklist order. Assignee select names or text become initials avatars.
- **Loading:** title/date fields are indexed for every ordered row, so off-screen bars and milestones remain meaningful. Other mapped fields load initially for 50 rows and within a 180px viewport margin through the existing bounded controller cache. The vendored Gantt owns DOM layout, pane synchronization and gestures; it is not forked to add virtualization.
- **Details and menus:** the foundation has no row-detail opener. A local right sheet supplies title, date range, status, assignee and progress controls when those fields exist. Delete requires an AlertDialog. Row/bar context menus also expose Move up/down as alternatives to dragging. Title edits save on blur or sheet close; unchanged titles do not overwrite external updates.
- **Locales:** week starts follow `Intl.Locale` week information, with a fallback for older runtimes. ReUI and day gestures use the browser's local calendar/time zone.
- **Foundation compatibility:** commit `ec54c2994f7c051eebb566da5ffdf5ff715f44c8` now owns view-specific empty states and the `updateViewExtra` empty-acknowledgement fallback. This branch no longer changes shared files. The Gantt-local acknowledgement regression test remains valid against the foundation API.
- **Verification limits:** the vendor clamps reverse-edge resize gestures to its minimum duration before proposing a write, so no artificial reversed-span destructive-ghost screenshot was manufactured. Invalid/reversed spans are covered at the mutation boundary. The foundation Grid body remains a placeholder; shared-cell persistence was checked through the live controller and reopening instead of a Grid cell screenshot.

Screenshot verification uses the supplied prebuilt Rust core, port 5204, and only the copied `support-gantt` scratch directory. Failed attempts to create an additional fixture through the existing foundation seed API were replaced with an already seeded spare Gantt database in that copy; no root checkout or original support data was changed. The shared browser's 2x captures were replaced with the documented Chrome harness driver to produce exact 1440×900 PNGs.

Commit author/committer use the foundation commit’s existing `HyperTask implementation agent <implementation@hypertask.invalid>` identity, passed only to the commit command because this worktree has no configured Git identity. No shared/global Git configuration was changed.

## Design review round 1

- A feature-scoped stylesheet uses app tokens to guarantee primary buttons, primary today pills, a solid destructive now-line and filled dashed drag ghosts. The current vendor uses a fading gradient for the now-line. Its absolutely positioned weekend wash also painted over the in-flow today label, so the today unit now establishes a layer above the wash.
- Hover and selected row backgrounds use opaque token mixes equivalent to one tint over the background. The sticky name cell and timeline row therefore paint the same colour instead of stacking translucent fills.
- The row sheet overrides the exact `data-[side=right]` width and responsive max-width variants, yielding 440px. The unset status item uses the same sentinel as its controlled selection.
- Without a valid date field, the toolbar exposes Settings only; timeline navigation, scale and task creation remain hidden. Add Dates field is the only primary action.
- Reverse-edge resize is still bounded by the vendor before validation. A genuine crossing gesture was captured as a clamped 64px valid ghost, then cancelled with Escape; an `end < start` destructive ghost cannot be captured without changing the vendor or inventing a state. No such state was manufactured.
- A linked Grid view capture was added and its core date cells were checked against Gantt. The Grid renderer in this worktree is still the foundation placeholder, so a visible Grid date cell remains outside the allowed scope. After-reload date and Quarter/zoom captures, and Settings/New task theme pairs, are included.
- Per the orchestrator’s image-limit instruction, this round inspects no more than eight screenshots directly. Remaining captures are checked by timestamps, dimensions, browser style assertions, geometry and live core readbacks.

## Design review round 2

The reported grey now-line (r1-#4) does not reproduce at `acc4314578dbbd3d4463c94105f5097005a92e4b`. Pixel inspection of the exact reviewed `unscheduled-light.png` finds `(231, 0, 11)` at x=1059 for y=255, 300, 560, 610, 650, 700 and 810. The corresponding dark capture has `(255, 100, 103)` at the same coordinates. Both are red throughout the visible line, including the hovered row outside the schedule hint.

The live harness reproduces the pointer at (1070, 626) on “Follow up on feedback”, with “Click to schedule” visible. DevTools reports the now-line's background as the destructive token, no background image, and z-index 20. No separate grey guide line overlaps it. Refreshed light/dark hover captures also pass a rendered-pixel check. This is a verification finding; there is no reproduced runtime defect to justify a stylesheet or vendor change. The pixel proof is saved under the review scratch directory as `gantt-r2-hover-pixel-proof.json`.

Typecheck, the full test suite (1,652 passed, 1 skipped), and the production build pass with the supplied Rust core. This pass inspects four images, within the five-image limit. The shared browser's 2x hover captures are saved at the brief's 1440×900 size using nearest-neighbour downsampling; rendered pixels are checked again after saving.

Remaining limits are the vendor's reverse-resize clamp, which prevents an invalid reversed-span ghost, and visible Grid date-cell evidence, which requires the Grid PR. Both remain outside this view's permitted scope.

## Hebrew timeline direction

The Hebrew Gantt timeline starts on the right and advances to the left, in the
same reading order as the calendar week. The task tree stays at inline start.
Dates, dependency lines, scrolling, resize handles and the keyboard all follow
that axis. The left arrow moves a focused task later and the right arrow moves
it earlier. Saved dates and task order use the same representation in both
languages.
