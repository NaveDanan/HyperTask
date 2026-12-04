"""Install the repository's agent skills into local agent skill directories."""

import argparse
import json
import os
import shutil
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SKILLS_DIR = ROOT / "skills"
TARGETS = ("opencode", "codex", "claude", "project")


def selections(values: list[str]) -> list[str]:
    return list(dict.fromkeys(part.strip() for value in values for part in value.split(",")))


def target_directory(target: str, project: Path) -> Path:
    if target == "project":
        return project / ".opencode" / "skills"
    home = Path.home()
    if target == "opencode":
        return home / ".config" / "opencode" / "skills"
    return home / f".{target}" / "skills"


def populate(source: Path, destination: Path, link: bool) -> str:
    if link:
        try:
            destination.symlink_to(source, target_is_directory=True)
        except FileExistsError:
            raise
        except (NotImplementedError, OSError):
            pass
        else:
            return "link"

    destination.mkdir()
    try:
        shutil.copytree(source, destination, dirs_exist_ok=True, symlinks=True)
    except OSError:
        shutil.rmtree(destination)
        raise
    return "copy"


def replace_skill(source: Path, destination: Path, link: bool) -> str:
    stage = Path(tempfile.mkdtemp(prefix=f".{destination.name}-", dir=destination.parent))
    replacement = stage / "replacement"
    backup = stage / "previous"
    try:
        method = populate(source, replacement, link)
        destination.rename(backup)
        try:
            replacement.rename(destination)
        except OSError as error:
            try:
                if os.path.lexists(destination):
                    raise FileExistsError(destination)
                backup.rename(destination)
            except OSError as rollback_error:
                raise OSError(f"{error}. The previous skill is saved at {backup}") from rollback_error
            raise
        return method
    finally:
        # Keep the previous skill if publishing and restoring it both failed.
        if not os.path.lexists(backup) or not os.path.lexists(replacement):
            shutil.rmtree(stage)


def install(source: Path, destination: Path, *, force: bool, link: bool, dry_run: bool) -> str:
    exists = os.path.lexists(destination)
    if exists and not force:
        return "skipped-existing"
    if dry_run:
        method = "link" if link else "copy"
        return f"would-replace-{method}" if exists else f"would-{method}"

    destination.parent.mkdir(parents=True, exist_ok=True)
    if exists:
        return f"replaced-{replace_skill(source, destination, link)}"
    try:
        return populate(source, destination, link)
    except FileExistsError:
        if force:
            return f"replaced-{replace_skill(source, destination, link)}"
        return "skipped-existing"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", action="append", help="opencode (default), codex, claude, or project")
    parser.add_argument("--skills", default="all", help="all (default) or comma-separated skill names")
    parser.add_argument("--dry-run", action="store_true", help="show planned actions without installing")
    parser.add_argument("--force", action="store_true", help="replace skills that already exist")
    parser.add_argument("--link", action="store_true", help="try symlinks, falling back to copies")
    parser.add_argument("--project", type=Path, default=ROOT, help="project directory for the project target")
    parser.add_argument("--json", action="store_true", help="print actions as JSON")
    args = parser.parse_args()

    available = {
        path.parent.name: path.parent
        for path in sorted(SKILLS_DIR.glob("*/SKILL.md"))
        if path.parent.resolve() == path.parent and path.is_file() and not path.is_symlink()
    }
    skills = list(available) if args.skills.strip() == "all" else selections([args.skills])
    unknown_skills = [repr(name) for name in skills if name not in available]
    if unknown_skills:
        parser.error(f"unknown skills: {', '.join(unknown_skills)}")

    targets = selections(args.target or ["opencode"])
    unknown_targets = [repr(name) for name in targets if name not in TARGETS]
    if unknown_targets:
        parser.error(f"unknown targets: {', '.join(unknown_targets)}")

    directories = {target: target_directory(target, args.project).resolve() for target in targets}
    if any(directory.is_relative_to(SKILLS_DIR.resolve()) for directory in directories.values()):
        parser.error("installation targets must be outside the source skills directory")

    summary = []
    for target, directory in directories.items():
        for name in skills:
            destination = directory / name
            result = {"target": target, "skill": name, "path": str(destination)}
            try:
                result["action"] = install(
                    available[name], destination, force=args.force, link=args.link, dry_run=args.dry_run
                )
            except OSError as error:
                result.update(action="error", error=str(error))
            summary.append(result)

    if args.json:
        print(json.dumps(summary, indent=2, ensure_ascii=False))
    elif summary:
        for result in summary:
            line = "{target}: {skill}: {action} ({path})".format(**result)
            if "error" in result:
                print(f"{line}: {result['error']}", file=sys.stderr)
            else:
                print(line)
    else:
        print(f"No skills found in {SKILLS_DIR}.")
    return int(any(result["action"] == "error" for result in summary))


if __name__ == "__main__":
    raise SystemExit(main())
