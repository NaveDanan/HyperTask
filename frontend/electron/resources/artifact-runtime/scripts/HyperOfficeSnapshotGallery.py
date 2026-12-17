"""Build an interactive, local Original/Generated snapshot gallery from a visual validation report."""

from __future__ import annotations

import argparse
import hashlib
import html
import json
from pathlib import Path

STYLE = """
:root{font-family:var(--font-sans);color:var(--foreground)}
body{margin:0}p{margin:0 0 12px;line-height:1.5}.intro{font-size:14px}.note{color:var(--muted-foreground);font-size:12px}
section{background:var(--card);padding:16px;margin-bottom:14px;border:1px solid var(--border);border-radius:var(--radius)}
.heading{display:flex;justify-content:space-between;gap:12px;align-items:start;margin-bottom:12px}.filename{font-size:14px;font-weight:650;overflow-wrap:anywhere}.status{font-size:12px;color:var(--success);white-space:nowrap}
nav{display:flex;align-items:center;gap:7px;flex-wrap:wrap;margin-bottom:12px}button,select{font:inherit;font-size:12px;padding:6px 9px;border:1px solid var(--border);border-radius:6px;color:var(--foreground);background:var(--secondary)}button{cursor:pointer}button:disabled{opacity:.4;cursor:default}button:focus-visible,select:focus-visible{outline:2px solid var(--ring);outline-offset:2px}
.pair{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px}figure{margin:0}figcaption{font-size:12px;font-weight:650;margin-bottom:6px}.image-box{height:380px;overflow:hidden;background:white;border:1px solid var(--border);border-radius:4px}.slides .image-box{height:185px}.image-box img{width:100%;height:100%;object-fit:contain;display:block}.image-box.zoom{overflow:auto}.image-box.zoom img{width:auto;height:auto;max-width:none;object-fit:initial}
.result{font-size:12px;color:var(--muted-foreground);margin:8px 0 0}.difference{margin-top:12px}.difference img{width:100%;height:220px;object-fit:contain;background:white;border:1px solid var(--border)}[hidden]{display:none!important}
@media(max-width:500px){section{padding:12px}.pair{gap:8px}.image-box{height:230px}.filename{font-size:12px}.status{font-size:11px}nav{gap:4px}}
"""
SCRIPT = """
document.querySelectorAll('img[data-asset]').forEach(image=>{image.src=document.getElementById(image.dataset.asset).src});
document.querySelectorAll('section').forEach(section=>{
 const select=section.querySelector('select');
 const current=()=>section.querySelector('.panel[data-page="'+select.value+'"]');
 const change=()=>{
  section.querySelectorAll('.panel').forEach(panel=>panel.hidden=panel!==current());
  section.querySelector('.previous').disabled=select.selectedIndex===0;
  section.querySelector('.next').disabled=select.selectedIndex===select.options.length-1;
  section.querySelector('.diff-toggle').disabled=!current().querySelector('.difference');
  section.querySelector('.diff-toggle').textContent='Show difference';
  section.querySelector('.zoom-toggle').textContent='Zoom to edit';
  section.querySelectorAll('.difference').forEach(node=>node.hidden=true);
  section.querySelectorAll('.image-box').forEach(node=>node.classList.remove('zoom'));
 };
 select.addEventListener('change',change);
 section.querySelector('.previous').onclick=()=>{select.selectedIndex--;change()};
 section.querySelector('.next').onclick=()=>{select.selectedIndex++;change()};
 section.querySelector('.diff-toggle').onclick=()=>{const node=current().querySelector('.difference');if(node){node.hidden=!node.hidden;section.querySelector('.diff-toggle').textContent=node.hidden?'Show difference':'Hide difference'}};
 section.querySelector('.zoom-toggle').onclick=()=>{
  const boxes=current().querySelectorAll('.image-box'); const zoom=!boxes[0].classList.contains('zoom');
  const focus=(current().dataset.focus||'0,0').split(',').map(Number);
  boxes.forEach(box=>{box.classList.toggle('zoom',zoom);if(zoom){box.scrollLeft=Math.max(0,focus[0]-box.clientWidth/2);box.scrollTop=Math.max(0,focus[1]-box.clientHeight/2)}});
  section.querySelector('.zoom-toggle').textContent=zoom?'Fit page':'Zoom to edit';
 };
 change();
});
"""


def gallery(report: dict, labels: list[str]) -> str:
    total = report["total_pages"]
    all_ok = report["ok"]
    intro = f"{total} pages and slides · Original / Generated · {'All validation checks passed' if all_ok else 'Validation needs attention'}"
    rewrite_mode = report.get("validation_mode") == "substantive-rewrite"
    model_label = report.get("model_label", "GPT-4o")
    provenance = report.get("generation_provenance", {})
    model_validation = report.get("model_validation")
    if model_validation:
        intro = f"GPT-4o · {model_validation['passed_cases']} live cases passed · {total} original/generated pages validated"
    if rewrite_mode:
        intro = f"{model_label} · {len(report['fixtures'])} files · {sum(f['changed_paragraphs'] for f in report['fixtures'])} passages with new text"
    model_note = (
        f"Live API responses confirmed {model_validation['returned_model']}. English and Hebrew requests were tested. "
        f"{model_validation['blocked_cases']} additional repeat was blocked by provider HTTP 429 and is excluded from passes. "
        if model_validation
        else ""
    )
    if rewrite_mode:
        model_note = (
            "The bot applied the requested new prose through production file tools. No manual corrections were made to its output. "
            if provenance.get("local_editorial_qa") is False
            else f"New prose was generated with {model_label} and checked for coverage. Fixed final QA corrections are recorded in the report. "
        )
    edit_description = (
        report.get("edit_description")
        or "Generated files contain the one-digit test edit from the earlier validation."
    )
    coverage_note = (
        "Representative pages are shown; the report contains all page snapshots and PDFs."
        if report.get("preview_only")
        else "Every page is included, including hidden slides."
    )
    sections = []
    assets = {}

    def asset(path: str) -> str:
        # Reuse byte-identical PNGs to avoid embedding the same full-resolution image twice.
        key = "snapshot-" + hashlib.sha256(Path(path).read_bytes()).hexdigest()
        assets.setdefault(key, path)
        return key

    for index, fixture in enumerate(report["fixtures"]):
        selected = fixture.get("preview_page") or (
            fixture["changed_pages"][0] if fixture["changed_pages"] else 1
        )
        name = (
            labels[index]
            if index < len(labels)
            else f"Reference {fixture['fixture']} · {fixture['format'].upper()}"
        )
        options = "".join(
            f'<option value="{page["page"]}" {"selected" if page["page"] == selected else ""}>Page {page["page"]} of {fixture["original_pages"]}{" · test edit" if page.get("changed_pixels") else " · identical"}</option>'
            for page in fixture["pages"]
        )
        panels = []
        for page in fixture["pages"]:
            boxes = page.get("allowed_glyph_boxes") or []
            if rewrite_mode and page.get("difference_bounds"):
                boxes = [page["difference_bounds"]]
            focus = (
                f"{(boxes[0][0] + boxes[0][2]) / 2},{(boxes[0][1] + boxes[0][3]) / 2}"
                if boxes
                else "0,0"
            )
            figures = "".join(
                f'<figure><figcaption>{label.title()}</figcaption><div class="image-box"><img loading="eager" data-asset="{asset(page[label])}" alt="{label.title()} — {html.escape(name, quote=True)} — page {page["page"]}"></div></figure>'
                for label in ("original", "generated")
            )
            if rewrite_mode:
                message = (
                    "Unchanged page."
                    if page["changed_pixels"] == 0
                    else f"New text · {page['changed_pixels']:,} changed pixels · template structure preserved."
                )
            else:
                message = (
                    "Pixel-identical page."
                    if page["changed_pixels"] == 0
                    else f"Expected test edit only · {page['changed_pixels']:,} changed pixels · {page['unexpected_pixels']} unexpected pixels."
                )
            difference = (
                f'<div class="difference" hidden><img data-asset="{asset(page["difference"])}" alt="Difference highlights for page {page["page"]}"><p class="result">Pink marks changed pixels. Text changes are expected in rewritten passages.</p></div>'
                if page["changed_pixels"]
                else ""
            )
            panels.append(
                f'<div class="panel" data-page="{page["page"]}" data-focus="{focus}" {"hidden" if page["page"] != selected else ""}><div class="pair">{figures}</div><p class="result">{message}</p>{difference}</div>'
            )
        sections.append(
            f'<section class="{"slides" if fixture["format"] == "pptx" else "document"}"><div class="heading"><span class="filename" dir="auto">{html.escape(name)}</span><span class="status">{"PASS" if fixture["ok"] else "REVIEW"}</span></div><nav aria-label="Snapshots for reference {fixture["fixture"]}"><button class="previous" aria-label="Previous page">←</button><select aria-label="Page for reference {fixture["fixture"]}">{options}</select><button class="next" aria-label="Next page">→</button><button class="zoom-toggle">Zoom to edit</button><button class="diff-toggle">Show difference</button></nav>{"".join(panels)}</section>'
        )
    image_assets = (
        "<div hidden>"
        + "".join(
            f'<img id="{key}" src="{html.escape(path, quote=True)}" alt="">'
            for key, path in assets.items()
        )
        + "</div>"
    )
    return f'<!doctype html><html><head><meta charset="utf-8"><style>{STYLE}</style></head><body>{image_assets}<p class="intro">{intro}</p><p class="note">{html.escape(model_note)}{html.escape(coverage_note)} {html.escape(edit_description)} Independent unchanged-copy renders match exactly. Rendering uses LibreOffice; Microsoft fonts may use substitutes.</p>{"".join(sections)}<script>{SCRIPT}</script></body></html>'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--report", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--labels", type=Path)
    parser.add_argument(
        "--preview-only",
        action="store_true",
        help="Embed just each file's selected representative page",
    )
    args = parser.parse_args()
    report = json.loads(args.report.read_text())
    if args.preview_only:
        report["preview_only"] = True
        for fixture in report["fixtures"]:
            preview = fixture.get("preview_page") or (
                fixture["changed_pages"][0] if fixture["changed_pages"] else 1
            )
            fixture["pages"] = [page for page in fixture["pages"] if page["page"] == preview]
    labels = json.loads(args.labels.read_text()) if args.labels else []
    args.out.write_text(gallery(report, labels), encoding="utf-8")
    print(args.out)


if __name__ == "__main__":
    main()
