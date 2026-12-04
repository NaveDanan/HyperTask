# Build plugins and install skills

Run these commands from the Artifact Runtime checkout. Both scripts also work with Python 3.11 or later without `uv`.

## Build Codex plugin bundles

```sh
uv run python scripts/build_plugins.py
uv run python scripts/build_plugins.py --check
uv run python scripts/build_plugins.py --out plugins/preview
```

The builder reads `skills/*/SKILL.md` and packages the `documents`, `pdf`, `presentations`, `spreadsheets`, and `template-creator` bundles. The spreadsheets bundle includes `excel-live-control` when it is available. Each generated bundle contains a manifest, a README, SVG marks, and copies of its available skills and their `agents/`, `references/`, and `assets/` directories.

The default output directory is `plugins/`. The builder updates the five bundle directories it manages and records the bundles it built in the root `mapping.json`. It warns about missing skills and omits bundles that have no available skills. `--check` reports differences and exits with status 1 if the output or mapping needs to be regenerated. Use the same `--out` value to check a custom build because `mapping.json` records the output paths.

## Install individual skills

```sh
uv run python scripts/install_skills.py
uv run python scripts/install_skills.py --target codex,claude --skills documents,pdf
uv run python scripts/install_skills.py --target project --skills all --dry-run --json
uv run python scripts/install_skills.py --target project --project ../my-project --skills spreadsheets --link
```

The installer defaults to all available skills and the `opencode` target. Repeat `--target` or use a comma-separated list to install into several targets. `--skills` accepts `all` or a comma-separated list of folder names under `skills/`.

| Target | Skill directory |
| --- | --- |
| `opencode` | `~/.config/opencode/skills` |
| `codex` | `~/.codex/skills` |
| `claude` | `~/.claude/skills` |
| `project` | `.opencode/skills` under the checkout or `--project` directory |

Each install copies the entire skill directory. `--link` tries a directory symlink first and falls back to a copy if the system cannot create it. The installer reports `skipped-existing` for skills already present. Use `--force` to replace them. `--dry-run` previews those decisions without creating directories. `--json` prints an array with the target, skill, action, and destination path for each operation.
