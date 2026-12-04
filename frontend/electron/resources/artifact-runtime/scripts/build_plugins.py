"""Build the Codex plugin bundles from the repository's agent skills."""

import argparse
import json
import re
import stat
import sys
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SKILLS_DIR = ROOT / "skills"
VERSION = "0.1.0"
REPOSITORY = "https://github.com/OWNER/artifact-runtime"
JUNCTION_TAG = 0xA0000003


@dataclass(frozen=True)
class Bundle:
    title: str
    description: str
    skills: tuple[str, ...]
    keywords: tuple[str, ...]
    prompts: tuple[str, ...]
    mark: str


BUNDLES = {
    "documents": Bundle(
        "Documents",
        "Create, edit, and verify Word documents.",
        ("documents",),
        ("docx", "word"),
        ("Turn these notes into a Word report.", "Apply these edits to the attached Word document."),
        '<path d="M20 12h20l12 12v28H20z M40 12v12h12 M28 32h16 M28 40h16"/>',
    ),
    "pdf": Bundle(
        "PDF",
        "Build, inspect, and check PDF files.",
        ("pdf",),
        ("pdf", "rendering"),
        ("Build a two-page PDF from this outline.", "Check the attached PDF for clipped text."),
        '<path d="M14 23l18-9 18 9-18 9z M14 32l18 9 18-9 M14 41l18 9 18-9"/>',
    ),
    "presentations": Bundle(
        "Presentations",
        "Create, edit, and verify slide decks.",
        ("presentations",),
        ("powerpoint", "pptx", "slides"),
        ("Make a five-slide PowerPoint deck from this brief.", "Check this deck for text overflow."),
        '<path d="M14 16h36v26H14z M32 42v9 M26 51h12 M22 34l7-7 6 4 7-9"/>',
    ),
    "spreadsheets": Bundle(
        "Spreadsheets",
        "Build and inspect spreadsheets, including work in a connected Excel session.",
        ("spreadsheets", "excel-live-control"),
        ("excel", "formulas", "xlsx"),
        ("Build a budget workbook with monthly totals.", "Update the totals in my active Excel workbook."),
        '<path d="M15 16h34v32H15z M15 27h34 M15 37h34 M27 16v32 M38 16v32"/>',
    ),
    "template-creator": Bundle(
        "Template Creator",
        "Turn a reference artifact into a reusable template skill.",
        ("template-creator",),
        ("artifacts", "skills", "templates"),
        ("Make a reusable template skill from this report.", "Update my template skill to match this example."),
        '<path d="M16 16h32v32H16z M16 27h32 M27 27v21"/><circle cx="38" cy="37" r="4"/>',
    ),
}


@dataclass(frozen=True)
class Skill:
    directory: Path
    description: str


def scalar(lines: list[str]) -> str:
    first, *continuation = lines
    if re.fullmatch(r"[|>](?:[+-][1-9]?|[1-9][+-]?)?(?:\s+#.*)?", first):
        return " ".join(line.strip() for line in continuation if line.strip())

    value = " ".join(line.strip() for line in lines if line.strip())
    if value.startswith("'"):
        match = re.fullmatch(r"'((?:[^']|'')*)'(?:\s+#.*)?", value)
        if not match:
            raise ValueError("invalid single-quoted frontmatter value")
        return match[1].replace("''", "'").strip()
    if value.startswith('"'):
        decoded, end = json.JSONDecoder().raw_decode(value)
        if value[end:] and not re.fullmatch(r"\s+#.*", value[end:]):
            raise ValueError("unexpected text after a quoted frontmatter value")
        return decoded.strip()
    return re.split(r"(?:^|\s+)#", value, maxsplit=1)[0].strip()


def frontmatter(path: Path) -> tuple[str, str]:
    lines = path.read_text(encoding="utf-8-sig").splitlines()
    if not lines or lines[0].rstrip() != "---":
        raise ValueError("missing YAML frontmatter")

    fields: dict[str, list[str]] = {}
    active = None
    for line in lines[1:]:
        if line.rstrip() in {"---", "..."}:
            break
        if line[:1].isspace() and active:
            fields[active].append(line)
        elif line and not line[0].isspace() and not line.startswith("#"):
            key, separator, value = line.partition(":")
            active = key if separator and key in {"name", "description"} else None
            if active:
                fields[active] = [value.strip()]
    else:
        raise ValueError("unterminated YAML frontmatter")

    name = scalar(fields.get("name", [""]))
    description = scalar(fields.get("description", [""]))
    if not name or not description:
        raise ValueError("frontmatter needs a name and description")
    return name, description


def tree(path: Path, relative: Path) -> Iterator[tuple[Path, str]]:
    """List entries without traversing symbolic links or Windows junctions."""
    try:
        info = path.lstat()
    except FileNotFoundError:
        return
    if getattr(info, "st_reparse_tag", None) == JUNCTION_TAG:
        yield relative, "junction"
    elif stat.S_ISLNK(info.st_mode):
        yield relative, "link"
    elif stat.S_ISDIR(info.st_mode):
        yield relative, "directory"
        for child in sorted(path.iterdir()):
            yield from tree(child, relative / child.name)
    elif stat.S_ISREG(info.st_mode):
        yield relative, "file"
    else:
        yield relative, "other"


def discover_skills() -> dict[str, Skill]:
    skills = {}
    for path in sorted(SKILLS_DIR.glob("*/SKILL.md")):
        try:
            if path.is_symlink() or path.parent.resolve() != path.parent:
                raise ValueError("skill files must be inside the source directory")
            name, description = frontmatter(path)
            if name in skills:
                raise ValueError(f"duplicate skill name {name!r}")
            skills[name] = Skill(path.parent, description)
        except (OSError, ValueError) as error:
            print(f"warning: {path.relative_to(ROOT)}: {error}", file=sys.stderr)
    return skills


def json_bytes(value: object) -> bytes:
    return (json.dumps(value, ensure_ascii=False, indent=2, sort_keys=True) + "\n").encode("utf-8")


def plugin_manifest(name: str, bundle: Bundle) -> bytes:
    return json_bytes({
        "name": name,
        "version": VERSION,
        "description": bundle.description,
        "author": {"name": "Artifact Runtime Contributors"},
        "license": "MIT",
        "homepage": REPOSITORY,
        "repository": REPOSITORY,
        "keywords": ["artifact-runtime", *bundle.keywords],
        "skills": "./skills/",
        "interface": {
            "display_name": bundle.title,
            "short_description": bundle.description,
            "default_prompt": bundle.prompts[0],
        },
    })


def bundle_readme(bundle: Bundle, skills: dict[str, Skill]) -> bytes:
    names = ",".join(skills)
    lines = [f"# {bundle.title}", "", bundle.description, "", "## Included skills", ""]
    lines.extend(
        f"- [`{name}`](skills/{name}/SKILL.md) {skill.description}"
        for name, skill in skills.items()
    )
    lines.extend([
        "", "## Install", "",
        "From the Artifact Runtime checkout, run the following command to install the skills in Codex.",
        "", "```sh", f"uv run python scripts/install_skills.py --target codex --skills {names}",
        "```", "", "## Example prompts", "",
    ])
    lines.extend(f"- {prompt}" for prompt in bundle.prompts)
    return ("\n".join(lines) + "\n").encode("utf-8")


def svg(mark: str, size: int) -> bytes:
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 64 64">\n'
        '  <rect width="64" height="64" rx="13" fill="#183444"/>\n'
        '  <g fill="none" stroke="#B4F0D8" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">\n'
        f"    {mark}\n"
        "  </g>\n"
        "</svg>\n"
    ).encode()


def display_path(path: Path) -> str:
    return (path.relative_to(ROOT) if path.is_relative_to(ROOT) else path).as_posix()


def expected_outputs(output: Path) -> tuple[dict[Path, bytes | None], bytes]:
    discovered = discover_skills()
    files: dict[Path, bytes | None] = {}
    mapping = {}
    for name, bundle in BUNDLES.items():
        included = {}
        for skill in bundle.skills:
            if skill in discovered:
                included[skill] = discovered[skill]
            else:
                print(f"warning: bundle {name}: missing skill {skill}", file=sys.stderr)
        if not included:
            continue

        base = Path(name)
        files.update({
            base: None,
            base / ".codex-plugin": None,
            base / ".codex-plugin/plugin.json": plugin_manifest(name, bundle),
            base / "README.md": bundle_readme(bundle, included),
            base / "assets": None,
            base / "assets/icon.svg": svg(bundle.mark, 64),
            base / "assets/logo.svg": svg(bundle.mark, 256),
            base / "skills": None,
        })
        for skill_name, skill in included.items():
            destination = base / "skills" / skill_name
            files[destination] = None
            for part in ("SKILL.md", "agents", "references", "assets"):
                for relative, kind in tree(skill.directory / part, Path(part)):
                    if kind == "file":
                        files[destination / relative] = (skill.directory / relative).read_bytes()
                    elif kind == "directory":
                        files[destination / relative] = None
                    else:
                        print(f"warning: skipping non-regular skill entry {skill.directory / relative}", file=sys.stderr)

        mapping[name] = {
            "description": bundle.description,
            "plugin": display_path(output / base),
            "skills": list(included),
        }
        print(f"{name}: {', '.join(included)}")

    return files, json_bytes({"version": VERSION, "bundles": mapping})


def sync_outputs(output: Path, expected: dict[Path, bytes | None], check: bool) -> list[Path]:
    actual = {
        relative: kind
        for name in BUNDLES
        for relative, kind in tree(output / name, Path(name))
    }
    remove = set(actual) - set(expected)
    write = {}
    for relative, contents in expected.items():
        kind = actual.get(relative)
        expected_kind = "directory" if contents is None else "file"
        if kind != expected_kind:
            if kind is not None:
                remove.add(relative)
            write[relative] = contents
        elif contents is not None and (output / relative).read_bytes() != contents:
            write[relative] = contents

    if not check:
        for relative in sorted(remove, key=lambda path: (-len(path.parts), path)):
            path = output / relative
            if actual[relative] in {"directory", "junction"}:
                path.rmdir()
            else:
                path.unlink()
        for relative, contents in write.items():
            path = output / relative
            if contents is None:
                path.mkdir(parents=True, exist_ok=True)
            else:
                path.write_bytes(contents)

    return [output / relative for relative in sorted(remove | write.keys())]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=ROOT / "plugins", help="plugin output directory")
    parser.add_argument("--check", action="store_true", help="report differences without writing files")
    arguments = parser.parse_args()
    output = arguments.out.resolve()
    source = SKILLS_DIR.resolve()
    if output.is_relative_to(source):
        parser.error("--out must be outside the source skills directory")
    if any(source.is_relative_to(output / name) for name in BUNDLES):
        parser.error("--out would replace the source skills directory")

    try:
        expected, mapping = expected_outputs(output)
        mapping_path = ROOT / "mapping.json"
        if not mapping_path.is_symlink() and mapping_path.exists() and not mapping_path.is_file():
            raise OSError(f"expected a regular file at {mapping_path}")
        mapping_changed = (
            mapping_path.is_symlink()
            or not mapping_path.is_file()
            or mapping_path.read_bytes() != mapping
        )
        changed = sync_outputs(output, expected, arguments.check)
        if mapping_changed:
            changed.append(mapping_path)
            if not arguments.check:
                if mapping_path.is_symlink():
                    mapping_path.unlink()
                mapping_path.write_bytes(mapping)
    except OSError as error:
        print(f"error: {error}", file=sys.stderr)
        return 1

    if arguments.check and changed:
        for path in changed:
            print(f"out of date: {display_path(path)}", file=sys.stderr)
        return 1
    if arguments.check:
        print("Generated output is up to date.")
    else:
        print(f"Updated {len(changed)} generated paths.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
