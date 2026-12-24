# Hyper-Bot failures with small models

Every failure seen when testing Hyper-Bot with a small free model gets a fix in HyperTask's own harness and a test that
replays it without a model. Replays live in `src/main/HyperBotReplay.test.ts`: they feed tool calls shaped like the
recorded ones through the real runtime and tools, with made-up documents. Never copy owner documents or their text into
a test or this table.

| ID | What failed | Cause | Fix | Test |
|---|---|---|---|---|
| F1 | A Word edit with exact replacement values saved different text: two placeholder words swapped order, and a requested date came out as a template date. Both were reported as done, and the model then claimed a full translation after only two blocks changed. | `hyperOfficeManagedArguments` turned every docx/pptx `replace` into a managed `rewrite` and dropped the replacement map. The rewrite wrote fresh text from the owner message alone and kept the source's numbers and capitalized words. | A well-formed map (a non-empty object of strings) stays a `replace`: values are applied exactly, or nothing is saved and the error names the missing text. Malformed maps still go to the managed rewrite. Replace and rewrite results now list what changed (`changed` / `changes`). | `HyperBotReplay.test.ts` › exact replacement maps (F1) |
