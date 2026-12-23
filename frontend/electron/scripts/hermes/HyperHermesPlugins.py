"""Stage one disabled HyperTask extension in a fresh Hermes v1.0.8 profile."""

import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import subprocess
import sys


HERMES_COMMIT = "a6a705983d77be85fa50121eb5f7768f4f6c321d"  # v1.0.8, peeled
PINS = json.loads(Path(__file__).with_suffix(".lock.json").read_text("utf-8"))
OTEL = {
    "backends": [], "content_capture": "off", "capture_logs": False,
    "capture_tool_command": False, "capture_tool_target": False, "capture_error_message": False,
}


def routes(rows):
    """Render config only. model_map has no per-option context field in 1.3.0."""
    options, overrides = [], {}
    for name, provider, model, window in rows:
        if (not re.fullmatch(r"[a-z][a-z0-9_-]*", name)
                or provider == "auto" or not re.fullmatch(r"[a-z][a-z0-9_.:-]*", provider)
                or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.:/-]*", model)
                or any(option["name"] == name for option in options)):
            raise ValueError("Expected distinct route names and explicit provider and model IDs")
        if not re.fullmatch(r"[0-9]+", window) or int(window) < 120_000:
            raise ValueError("Every route needs a verified context window of at least 120000 tokens")
        models = overrides.setdefault(provider, {})
        if model.lower() in models:
            raise ValueError("Duplicate provider/model")
        models[model.lower()] = {"context_window": int(window)}
        options.append({"name": name, "description": f"Use the {name} route",
                        "provider": provider, "model": model, "fallback_providers": []})
    return {
        "model_overrides": overrides,
        "delegation": {"backend": "model_map", "backends": {
            "model_map": {"options": options, "default": options[0]["name"]},
        }},
    }


def settings(name):
    # JSON is also YAML. Compare exact files on verify, without loading third-party code.
    config = {
        "_config_version": 60,  # Hermes v1.0.8
        "auth": {"adopt_external_logins": False},
        "security": {"allow_lazy_installs": False},
        "plugins": {"enabled": [], "disabled": [name], "auto_apply": False,
                    "auto_update_check_hours": 0, "scan_on_install": True},
    }
    files = {"config.yaml": json.dumps(config, indent=2) + "\n"}
    if name == "hermes_otel":
        files["hermes_otel.yaml"] = json.dumps(OTEL, indent=2) + "\n"
    if name == "hermes-lcm-x":
        files[".env"] = ("LCM_EMBEDDINGS_ENABLED=false\nLCM_RERANK_ENABLED=false\n"
                         "LCM_SENDER_CAPTURE=0\nLCM_SENSITIVE_PATTERNS_ENABLED=true\n")
    return files


def environment(root, home, git):
    # No inherited PATH, user login, proxies, Git helpers, Python paths, exporters or plugin flags.
    env = {
        "HOME": str(root), "USERPROFILE": str(root), "HERMES_HOME": str(home),
        "HERMES_RUNTIME_DIR": str(root / ".hermes/tools"),
        "APPDATA": str(root / "roaming"), "LOCALAPPDATA": str(root / "local"),
        "TEMP": str(root), "TMP": str(root), "TMPDIR": str(root),
        "HERMES_DISABLE_LAZY_INSTALLS": "1", "HERMES_ENABLE_PROJECT_PLUGINS": "0",
        "GH_CONFIG_DIR": str(root / "gh"),
        "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull,
        "GIT_TERMINAL_PROMPT": "0", "GIT_ALLOW_PROTOCOL": "https",
        "GIT_CEILING_DIRECTORIES": str(root.parent),
        "PATH": str(git.parent),
    }
    if os.name == "nt":
        system = Path(os.environ["SystemRoot"])
        env.update(SYSTEMROOT=str(system), PATH=os.pathsep.join(map(str, [git.parent, system / "System32", system])))
    return env


def check_runtime(git, run):
    module = importlib.util.find_spec("hermes_cli")
    if not sys.flags.isolated or sys.prefix == sys.base_prefix or not module:
        raise ValueError("Use the dedicated Hermes v1.0.8 venv's python -I")
    checkout = Path(module.origin).resolve().parents[1]
    if (checkout / ".env").exists():
        raise ValueError("Hermes reads its checkout .env at startup. Use a clean checkout")
    if run(git, "-C", checkout, "rev-parse", "HEAD").strip() != HERMES_COMMIT:
        raise ValueError("Expected the upstream Hermes v1.0.8 commit")
    if run(git, "-C", checkout, "status", "--porcelain", "--untracked-files=normal").strip():
        raise ValueError("Expected a clean Hermes checkout")


def check_catalog(name, pin, results):
    matches = [entry for entry in results if entry["name"] == name]
    if (len(matches) != 1 or matches[0]["repo"] != pin["repo"]
            or matches[0]["subdir"] != pin["subdir"] or matches[0]["needs_newer_hermes"]):
        raise ValueError(f"{name}: missing, incompatible or changed catalog source")


def tree_digest(folder):
    # Subdirectory installs have no Git checkout. Cover every path and byte except Git
    # internals and Hermes's timestamped catalog receipt, independent of filesystem order.
    files = {}
    for directory, dirs, names in folder.walk(on_error=raise_error):
        for entry in dirs + names:
            path = directory / entry
            if path.is_symlink() or path.is_junction():
                raise ValueError("Link in plugin tree")
        if directory == folder and ".git" in dirs:
            dirs.remove(".git")
        for entry in names:
            path = directory / entry
            relative = path.relative_to(folder).as_posix()
            if not path.is_file():
                raise ValueError("Unexpected file type in plugin tree")
            if relative != ".hermes-catalog.json":
                with path.open("rb") as stream:
                    files[relative] = hashlib.file_digest(stream, "sha256").digest()
    digest = hashlib.sha256()
    for relative, value in sorted(files.items()):
        digest.update(relative.encode() + b"\0" + value)
    return digest.hexdigest()


def raise_error(error):
    raise error


def verify_files(home, name, pin):
    plugins = home / "plugins"
    folder = plugins / name
    if folder.resolve(strict=True) != folder:
        raise ValueError("Linked plugin path")
    config = settings(name)
    for filename in ("config.yaml", ".env", ".op.env", "auth.json", "../../auth.json", "hermes_otel.yaml"):
        path = home / filename
        if (path.is_symlink() or path.exists() != (filename in config)
                or filename in config and path.read_text("utf-8") != config[filename]):
            raise ValueError(f"{name}: {filename} changed")
    allowed = {name, ".install-metadata.json", ".install-metadata.json.lock"}
    if any(p.name not in allowed or p.is_symlink() or p.is_junction() for p in plugins.iterdir()):
        raise ValueError("Unexpected plugin or link")
    records = json.loads((plugins / ".install-metadata.json").read_text("utf-8-sig"))
    source = pin["repo"] + ("#" + pin["subdir"] if pin["subdir"] else "")
    record = records.get(name) if isinstance(records, dict) else None
    if (not isinstance(record, dict) or set(records) != {name}
            or record.get("source") != source or record.get("pinned") is not True
            or record.get("revision") != pin["sha"] or record.get("allow_removed")):
        raise ValueError(f"{name}: unexpected install provenance")
    if tree_digest(folder) != pin["treeSha256"]:
        raise ValueError(f"{name}: plugin contents differ from lock")
    if not pin["subdir"] and (folder / ".git/HEAD").read_text().strip() != pin["sha"]:
        raise ValueError(f"{name}: Git HEAD mismatch")


def stage(root, home, git, name, pin):
    if os.environ.get("HERMES_MANAGED_DIR") or (os.name != "nt" and Path("/etc/hermes").is_dir()):
        raise ValueError("Use a dedicated worker without a managed Hermes configuration")
    if not git.is_absolute() or git.name.lower() not in {"git", "git.exe"} or not git.is_file():
        raise ValueError("Provide the absolute path of a trusted Git executable")
    root.mkdir(mode=0o700)  # Fail on existing roots, even empty ones. Never update in place.
    home.mkdir(parents=True)
    for filename, content in settings(name).items():
        (home / filename).write_text(content, encoding="utf-8")
    env = environment(root, home, git)

    def run(*args):
        result = subprocess.run(args, cwd=root, env=env, stdin=subprocess.DEVNULL,
                                capture_output=True, timeout=600, check=True)
        return result.stdout.decode("utf-8")

    check_runtime(git, run)
    hermes = [sys.executable, "-I", "-B", "-X", "utf8", "-m", "hermes_cli.main"]
    # Catalog resolution retains Hermes's removal checks and reviewed scan findings.
    # --ref always wins over the refreshable catalog revision.
    catalog = json.loads(run(*hermes, "plugins", "search", name, "--json"))
    check_catalog(name, pin, catalog["results"])
    # In v1.0.8 even a disabled install needs PM. Its status command prepares and
    # starts the locked PM interpreter first, only with explicit --prepare-pm consent.
    run(*hermes, "pm", "status")
    run(*hermes, "plugins", "install", name, "--ref", pin["sha"], "--no-deps", "--no-enable")
    verify_files(home, name, pin)
    rows = json.loads(run(*hermes, "plugins", "list", "--user", "--json"))
    if (len(rows) != 1 or rows[0]["name"] != name or rows[0]["version"] != pin["version"]
            or rows[0]["status"] != "disabled" or rows[0]["removed"] is not None):
        raise ValueError(f"{name}: expected exactly one disabled, matching plugin")
    (root / "staged.json").write_text(json.dumps(pin), encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    commands.add_parser("list", help="print the lock offline")
    render = commands.add_parser("routes", help="print an Advanced Delegation config fragment")
    render.add_argument("--route", nargs=4, action="append", required=True,
                        metavar=("NAME", "PROVIDER", "MODEL", "CONTEXT"))
    for action, help_text in (("stage", "install disabled in a new root"), ("verify", "check staged files offline")):
        command = commands.add_parser(action, help=help_text)
        command.add_argument("name", choices=PINS)
        command.add_argument("--root", required=True, type=Path)
        if action == "stage":
            command.add_argument("--git", required=True, type=Path)
            command.add_argument("--prepare-pm", action="store_true", required=True,
                                 help="allow Hermes to provision its pinned Python, uv and PM in this trial root")
    args = parser.parse_args()
    if args.action in ("list", "routes"):
        print(json.dumps(PINS if args.action == "list" else routes(args.route), indent=2))
        return
    pin = PINS[args.name]
    if not args.root.is_absolute() or re.search(r"[$%\r\n]", str(args.root)):
        raise ValueError("Use a literal absolute staging path")
    root = args.root.parent.resolve(strict=True) / args.root.name
    home = root / ".hermes" / "profiles" / ("hyper-" + pin["role"])
    if args.action == "stage":
        stage(root, home, args.git, args.name, pin)
    if json.loads((root / "staged.json").read_text("utf-8")) != pin:
        raise ValueError("Missing or outdated staging receipt")
    verify_files(home, args.name, pin)
    result = {"plugin": args.name, "sha": pin["sha"], "version": pin["version"],
              "home": str(home), "status": "disabled"}
    if args.name == "hermes-workflows" and sys.platform == "win32":
        result["activation_warning"] = (
            "This version imports fcntl, which is unavailable on native Windows. "
            "Use an isolated Linux worker for activation."
        )
    print(json.dumps(result))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
        # Never relay arbitrary installer output. A failed root is not reusable.
        sys.exit(f"Provisioning failed: {error}")
