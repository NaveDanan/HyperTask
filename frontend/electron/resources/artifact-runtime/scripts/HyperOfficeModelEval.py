"""Run the opt-in legacy-model evaluation through HyperTask's actual bot runtime and file tools.

Credentials come from environment variables or an explicitly named local endpoint config.
Reports, transcripts, and private Office files remain in --outdir, outside the checkout.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import tomllib
from pathlib import Path

from HyperOfficeFidelity import package, select_text

from artifact_runtime.common.hyper_office_validation import hyper_validate_office_rewrite


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    input_source = parser.add_mutually_exclusive_group(required=True)
    input_source.add_argument("--report", type=Path)
    input_source.add_argument(
        "--cases", type=Path, help="Explicit private cases, including substantial rewrite requests."
    )
    parser.add_argument("--outdir", type=Path, required=True)
    config = parser.add_mutually_exclusive_group()
    config.add_argument("--endpoint-config", type=Path)
    config.add_argument("--codex-config", type=Path)
    parser.add_argument("--fixture", type=int, action="append")
    parser.add_argument("--language", choices=["en", "he"], default="en")
    parser.add_argument(
        "--model",
        choices=[
            "gpt-4",
            "gpt-4-0613",
            "gpt-4o",
            "gpt-4.1",
            "gpt-4.1-2025-04-14",
            "claude-haiku-4-5",
        ],
        default="gpt-4o",
    )
    args = parser.parse_args()
    root = args.outdir.expanduser().resolve()
    root.mkdir(parents=True, exist_ok=True)
    if args.cases:
        cases = json.loads(args.cases.read_text())
        if args.fixture:
            cases = [case for case in cases if case["fixture"] in args.fixture]
    else:
        source = json.loads(args.report.read_text())
        cases = []
        for fixture in source["fixtures"]:
            if args.fixture and fixture["fixture"] not in args.fixture:
                continue
            old, new = select_text(package(Path(fixture["input"])), fixture["format"])
            cases.append(
                {
                    "fixture": fixture["fixture"],
                    "input": fixture["input"],
                    "expected": fixture["edited_copy"],
                    "format": fixture["format"],
                    "oldText": old,
                    "newText": new,
                }
            )
    if not cases:
        parser.error("No fixture selected.")
    if any((root / f"fixture-{case['fixture']}" / "state.json").exists() for case in cases):
        parser.error("Use a new output directory for an independent live run.")
    endpoint = {
        "baseUrl": os.environ.get("HYPER_OFFICE_LIVE_BASE_URL", ""),
        "apiKey": os.environ.get("HYPER_OFFICE_LIVE_API_KEY", ""),
    }
    if args.endpoint_config:
        endpoint = json.loads(args.endpoint_config.read_text())
    if args.codex_config:
        codex = tomllib.loads(args.codex_config.read_text())
        provider = codex["model_providers"][codex["model_provider"]]
        endpoint = {
            "baseUrl": provider["base_url"],
            "apiKey": provider.get("experimental_bearer_token", ""),
        }
    if not endpoint.get("baseUrl"):
        parser.error(
            f"Provide a live {args.model} endpoint; no mocked or replacement model is used."
        )
    case_path = root / "cases.json"
    case_path.write_text(json.dumps(cases, indent=2, ensure_ascii=False) + "\n")
    env = dict(
        os.environ,
        HYPER_OFFICE_LIVE_BASE_URL=endpoint["baseUrl"],
        HYPER_OFFICE_LIVE_API_KEY=endpoint.get("apiKey", ""),
        HYPER_OFFICE_LIVE_CASES=str(case_path),
        HYPER_OFFICE_LIVE_RESULTS=str(root),
        HYPER_OFFICE_LIVE_LANGUAGE=args.language,
        HYPER_OFFICE_LIVE_MODEL=args.model,
        NODE_OPTIONS="--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
        VITE_CONFIG_NATIVE_IGNORE_WARNING="true",
    )
    app = Path(__file__).resolve().parents[3]
    result = subprocess.run(
        ["npm", "test", "--", "src/main/HyperBotArtifactModels.live.test.ts"],
        cwd=app,
        env=env,
        check=False,
    )
    reports = []
    rewrite_reports = []
    for case in cases:
        path = root / f"fixture-{case['fixture']}" / "model-report.json"
        reports.append(
            json.loads(path.read_text())
            if path.is_file()
            else {
                "ok": False,
                "fixture": case["fixture"],
                "error": "No live model result produced.",
            }
        )
        report = reports[-1]
        if case.get("validation") and report.get("generated"):
            generated = Path(report["generated"])
            if generated.is_file():
                rules = case["validation"]
                validation = hyper_validate_office_rewrite(
                    Path(case["input"]),
                    generated,
                    allowed_parts=case["targetParts"],
                    required_text=case.get("requiredText", []),
                    minimum_changed_paragraphs=rules["minChangedParagraphs"],
                    minimum_changed_letters=rules["minChangedLetters"],
                    target_paragraphs=case.get("targetParagraphs"),
                )
                validation["fixture"] = case["fixture"]
                validation_path = generated.parent / "rewrite-validation.json"
                validation_path.write_text(
                    json.dumps(validation, indent=2, ensure_ascii=False) + "\n"
                )
                rewrite_reports.append(validation)
                report["runtime_ok"] = report["ok"]
                report["rewrite_validation"] = str(validation_path)
                report["ok"] = report["ok"] and validation["ok"]
    if rewrite_reports:
        (root / "rewrite-validation.json").write_text(
            json.dumps(
                {
                    "ok": len(rewrite_reports) == len(cases)
                    and all(item["ok"] for item in rewrite_reports),
                    "model": args.model,
                    "fixtures": rewrite_reports,
                },
                indent=2,
                ensure_ascii=False,
            )
            + "\n"
        )
    summary = {
        "ok": result.returncode == 0 and all(report["ok"] for report in reports),
        "model": args.model,
        "language": args.language,
        "live_model_calls": any(report.get("modelCalls") for report in reports),
        "model_call_count": sum(len(report.get("modelCalls", [])) for report in reports),
        "production_bot_runtime": True,
        "owner_requests_per_fixture": 1,
        "corrective_owner_messages": 0,
        "post_generation_text_edits": 0,
        "fixture_count": len(cases),
        "returned_models": sorted(
            {
                call["returnedModel"]
                for report in reports
                for call in report.get("modelCalls", [])
                if call["returnedModel"]
            }
        ),
        "fixtures": reports,
    }
    summary_path = root / "report.json"
    summary_path.write_text(json.dumps(summary, indent=2, ensure_ascii=False) + "\n")
    print(f"Live {args.model} report: {summary_path}", flush=True)
    raise SystemExit(result.returncode or (0 if summary["ok"] else 1))


if __name__ == "__main__":
    main()
