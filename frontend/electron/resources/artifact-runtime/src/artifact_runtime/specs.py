from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Annotated, Any, Literal

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    ValidationError,
    field_validator,
    model_validator,
)

from artifact_runtime.common.colors import normalize_hex
from artifact_runtime.errors import SpecError


def _hex(value: str) -> str:
    if not re.fullmatch(r"#?[0-9A-Fa-f]{6}", value.strip()):
        raise ValueError("must be a six-digit hex color such as #2563EB")
    return normalize_hex(value)


HexColor = Annotated[str, AfterValidator(_hex)]
PageSize = Literal["letter", "a4", "legal"]
Align = Literal["left", "center", "right"]
CellScalar = bool | int | float | str | None


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True, str_strip_whitespace=True)


class Theme(Strict):
    font: str | None = None
    heading_font: str | None = None
    mono_font: str = "Consolas"
    body_size_pt: float = Field(11.0, ge=6, le=36)
    accent: HexColor = "#2563EB"
    accent2: HexColor | None = None
    text: HexColor = "#111827"
    muted: HexColor = "#6B7280"
    background: HexColor = "#FFFFFF"
    page_size: PageSize = "letter"
    margins_in: tuple[float, float, float, float] = (1.0, 1.0, 1.0, 1.0)

    @field_validator("margins_in")
    @classmethod
    def _margins(cls, value: tuple[float, float, float, float]):
        if len(value) != 4:
            raise ValueError("margins_in must contain four values: top, right, bottom, left")
        if any(v < 0.2 or v > 2.0 for v in value):
            raise ValueError("each margin must be between 0.2 and 2.0 inches")
        return value


class HeaderFooter(Strict):
    text: str = ""
    page_number: bool = False
    align: Align = "left"


class HeadingBlock(Strict):
    type: Literal["heading"] = "heading"
    text: str = Field(min_length=1)
    level: int = Field(1, ge=1, le=6)
    page_break_before: bool = False


class ParagraphBlock(Strict):
    type: Literal["paragraph"] = "paragraph"
    text: str = Field(min_length=1)
    bold_prefix: str | None = None
    lead: bool = False
    align: Align = "left"


class BulletsBlock(Strict):
    type: Literal["bullets"] = "bullets"
    items: list[str] = Field(min_length=1)
    level: int = Field(0, ge=0, le=4)


class NumberedBlock(Strict):
    type: Literal["numbered"] = "numbered"
    items: list[str] = Field(min_length=1)
    level: int = Field(0, ge=0, le=4)


class TableBlock(Strict):
    type: Literal["table"] = "table"
    header: list[str] | None = None
    rows: list[list[CellScalar]] = Field(default_factory=list)
    widths_in: list[float] | None = None
    header_fill: HexColor = "#1F2937"
    header_color: HexColor = "#FFFFFF"
    zebra: bool = True
    caption: str | None = None
    font_size_pt: float = Field(9.5, ge=7, le=18)
    align: list[Align] | None = None

    @model_validator(mode="after")
    def _shape(self):
        if not self.header and not self.rows:
            raise ValueError("table needs a header or at least one row")
        columns = len(self.header) if self.header else len(self.rows[0])
        if any(len(row) != columns for row in self.rows):
            raise ValueError(f"every table row must have {columns} cells")
        if self.widths_in and len(self.widths_in) != columns:
            raise ValueError(f"widths_in must have {columns} values")
        if self.align and len(self.align) != columns:
            raise ValueError(f"align must have {columns} values")
        return self


class ImageBlock(Strict):
    type: Literal["image"] = "image"
    path: str = Field(min_length=1)
    width_in: float = Field(5.5, gt=0.1, le=9)
    caption: str | None = None
    alt: str | None = None


class PageBreakBlock(Strict):
    type: Literal["page_break"] = "page_break"


class QuoteBlock(Strict):
    type: Literal["quote"] = "quote"
    text: str = Field(min_length=1)
    attribution: str | None = None


class CodeBlock(Strict):
    type: Literal["code"] = "code"
    text: str = Field(min_length=1)
    language: str | None = None
    caption: str | None = None


class KeyValue(Strict):
    label: str
    value: str


class KeyValueBlock(Strict):
    type: Literal["keyvalue"] = "keyvalue"
    items: list[KeyValue] = Field(min_length=1)
    columns: int = Field(2, ge=1, le=2)


class SpacerBlock(Strict):
    type: Literal["spacer"] = "spacer"
    height_pt: float = Field(12, ge=1, le=144)


Block = Annotated[
    HeadingBlock | ParagraphBlock | BulletsBlock | NumberedBlock | TableBlock | ImageBlock | PageBreakBlock | QuoteBlock | CodeBlock | KeyValueBlock | SpacerBlock,
    Field(discriminator="type"),
]


class DocumentSpec(Strict):
    title: str = Field(min_length=1)
    subtitle: str | None = Field(
        None,
        description="Shown only on the cover page. Without cover, put it in a paragraph block.",
    )
    author: str | None = None
    date: str | None = Field(
        None,
        description="Shown on the cover page; without cover it opens the body unless a block already shows it.",
    )
    subject: str | None = None
    keywords: list[str] = Field(default_factory=list)
    theme: Theme = Field(default_factory=Theme)
    cover: bool = False
    toc: bool = False
    header: HeaderFooter | None = None
    footer: HeaderFooter | None = None
    blocks: list[Block] = Field(default_factory=list)


class Bullet(Strict):
    text: str = Field(min_length=1)
    level: int = Field(0, ge=0, le=4)


class Series(Strict):
    name: str = Field(min_length=1)
    values: list[float | None] = Field(min_length=1)


class ChartData(Strict):
    type: Literal["bar", "column", "line", "pie"] = "column"
    categories: list[str] = Field(min_length=1)
    series: list[Series] = Field(min_length=1)
    number_format: str = "#,##0"
    legend: bool = True
    title: str | None = None

    @model_validator(mode="after")
    def _series_lengths(self):
        for item in self.series:
            if len(item.values) != len(self.categories):
                raise ValueError(
                    f"series '{item.name}' has {len(item.values)} values but there are "
                    f"{len(self.categories)} categories"
                )
        return self


class SlideTable(Strict):
    header: list[str] = Field(min_length=1)
    rows: list[list[CellScalar]] = Field(default_factory=list)
    widths_in: list[float] | None = None
    font_size_pt: float = Field(12, ge=8, le=20)
    header_fill: HexColor | None = None
    header_color: HexColor | None = None
    caption: str | None = None

    @model_validator(mode="after")
    def _shape(self):
        columns = len(self.header)
        if any(len(row) != columns for row in self.rows):
            raise ValueError(f"every table row must have {columns} cells")
        if self.widths_in and len(self.widths_in) != columns:
            raise ValueError(f"widths_in must have {columns} values")
        return self


class SlideImage(Strict):
    path: str = Field(min_length=1)
    caption: str | None = None
    alt: str | None = None


class SlideSpec(Strict):
    layout: Literal[
        "title", "section", "bullets", "two_column", "table", "chart", "image", "quote"
    ]
    title: str | None = None
    subtitle: str | None = None
    kicker: str | None = None
    bullets: list[Bullet] = Field(default_factory=list)
    left_title: str | None = None
    right_title: str | None = None
    left: list[Bullet] = Field(default_factory=list)
    right: list[Bullet] = Field(default_factory=list)
    table: SlideTable | None = None
    chart: ChartData | None = None
    image: SlideImage | None = None
    quote: str | None = None
    attribution: str | None = None
    notes: str | None = None
    background: HexColor | None = None

    @model_validator(mode="after")
    def _required_content(self):
        required: dict[str, tuple[str, ...]] = {
            "title": ("title",),
            "section": ("title",),
            "bullets": ("title", "bullets"),
            "two_column": ("title", "left", "right"),
            "table": ("title", "table"),
            "chart": ("title", "chart"),
            "image": ("title", "image"),
            "quote": ("quote",),
        }
        names = required[self.layout]
        for name in names:
            value = getattr(self, name)
            if not value:
                raise ValueError(f"layout '{self.layout}' requires '{name}'")
        return self


class DeckTheme(Theme):
    body_size_pt: float = Field(16.0, ge=8, le=32)
    slide_width_in: float = Field(13.333, gt=5, le=20)
    slide_height_in: float = Field(7.5, gt=3, le=12)
    title_size_pt: float = Field(30.0, ge=16, le=54)


class PresentationSpec(Strict):
    title: str = Field(min_length=1)
    subtitle: str | None = None
    author: str | None = None
    date: str | None = None
    subject: str | None = None
    keywords: list[str] = Field(default_factory=list)
    theme: DeckTheme = Field(default_factory=DeckTheme)
    slides: list[SlideSpec] = Field(default_factory=list)


class CellStyle(Strict):
    bold: bool = False
    italic: bool = False
    underline: bool = False
    color: HexColor | None = None
    fill: HexColor | None = None
    font: str | None = None
    size_pt: float | None = Field(None, ge=6, le=36)
    number_format: str | None = None
    align: Align | None = None
    wrap: bool | None = None


class SpreadsheetCell(Strict):
    value: CellScalar = None
    formula: str | None = None
    style: CellStyle | None = None

    @model_validator(mode="after")
    def _one_source(self):
        if self.formula is not None:
            self.formula = self.formula.strip().lstrip("=")
            if not self.formula:
                raise ValueError("formula cannot be empty")
        return self


SpreadsheetCellValue = SpreadsheetCell | bool | int | float | str | None


class Column(Strict):
    header: str = Field(min_length=1)
    width: float | None = Field(None, ge=4, le=60)
    number_format: str | None = None
    align: Align | None = None


class SheetChart(Strict):
    type: Literal["bar", "column", "line", "pie"] = "column"
    title: str | None = None
    data_range: str = Field(min_length=1)
    anchor: str = Field("H2", pattern=r"^[A-Z]{1,3}[0-9]{1,7}$")
    width_cm: float = Field(15.0, ge=4, le=40)
    height_cm: float = Field(8.0, ge=3, le=30)


class ConditionalFormat(Strict):
    range: str = Field(min_length=1)
    type: Literal["cell", "color_scale", "data_bar", "formula"] = "cell"
    operator: Literal[
        "greaterThan", "lessThan", "equal", "notEqual", "between", "greaterThanOrEqual",
        "lessThanOrEqual",
    ] = "greaterThan"
    formula: str | list[str] | None = None
    fill: HexColor | None = None
    color: HexColor | None = None
    font_color: HexColor | None = None


class DataValidation(Strict):
    range: str = Field(min_length=1)
    type: Literal["list", "whole", "decimal", "date", "textLength"] = "list"
    values: list[str] = Field(default_factory=list)
    formula: str | None = None
    allow_blank: bool = True
    prompt: str | None = None


class SheetSpec(Strict):
    name: str = Field(min_length=1, max_length=31)
    title: str | None = None
    columns: list[Column] = Field(min_length=1)
    rows: list[list[SpreadsheetCellValue]] = Field(default_factory=list)
    header: bool = True
    header_fill: HexColor = "#1F2937"
    header_color: HexColor = "#FFFFFF"
    zebra: bool = True
    freeze: str | None = None
    autofilter: bool = False
    merged: list[str] = Field(default_factory=list)
    row_heights: dict[str, float] = Field(default_factory=dict)
    tab_color: HexColor | None = None
    show_gridlines: bool = True
    charts: list[SheetChart] = Field(default_factory=list)
    conditional_formats: list[ConditionalFormat] = Field(default_factory=list)
    data_validations: list[DataValidation] = Field(default_factory=list)

    @field_validator("name")
    @classmethod
    def _sheet_name(cls, value: str) -> str:
        if re.search(r"[\[\]:*?/\\]", value):
            raise ValueError(r"sheet names cannot contain [ ] : * ? / \ characters")
        return value

    @model_validator(mode="after")
    def _rows_fit(self):
        columns = len(self.columns)
        for index, row in enumerate(self.rows, start=1):
            if len(row) > columns:
                raise ValueError(
                    f"row {index} has {len(row)} cells but the sheet defines {columns} columns"
                )
        return self


class WorkbookSpec(Strict):
    title: str = Field(min_length=1)
    subject: str | None = None
    author: str | None = None
    keywords: list[str] = Field(default_factory=list)
    theme: Theme = Field(default_factory=Theme)
    sheets: list[SheetSpec] = Field(min_length=1)

    @model_validator(mode="after")
    def _unique_sheet_names(self):
        names = [sheet.name.lower() for sheet in self.sheets]
        if len(names) != len(set(names)):
            raise ValueError("sheet names must be unique (Excel ignores case)")
        return self


class PdfSpec(Strict):
    title: str = Field(min_length=1)
    subtitle: str | None = None
    author: str | None = None
    date: str | None = None
    subject: str | None = None
    keywords: list[str] = Field(default_factory=list)
    theme: Theme = Field(default_factory=Theme)
    cover: bool = False
    header: HeaderFooter | None = None
    footer: HeaderFooter | None = None
    blocks: list[Block] = Field(default_factory=list)


SPEC_MODELS = {
    "document": DocumentSpec,
    "presentation": PresentationSpec,
    "spreadsheet": WorkbookSpec,
    "pdf": PdfSpec,
}


def load_spec(path: Path, model: type[BaseModel] | str) -> BaseModel:
    if isinstance(model, str):
        try:
            model = SPEC_MODELS[model]
        except KeyError as exc:
            raise SpecError(f"Unknown spec model: {model}") from exc
    path = path.expanduser().resolve()
    if not path.exists():
        raise SpecError(f"Spec not found: {path}")
    try:
        payload: Any = json.loads(path.read_text(encoding="utf-8-sig"))
    except json.JSONDecodeError as exc:
        raise SpecError(
            f"Invalid JSON in {path}: {exc.msg} at line {exc.lineno}, column {exc.colno}"
        ) from exc
    try:
        return model.model_validate(payload)
    except ValidationError as exc:
        errors = []
        for item in exc.errors():
            location = ".".join(str(part) for part in item["loc"])
            errors.append({"path": location, "message": item["msg"]})
        raise SpecError(f"Spec validation failed for {path.name}", details=errors) from exc


def schema_for(model: type[BaseModel]) -> dict[str, Any]:
    return model.model_json_schema()


def write_schemas(outdir: Path) -> list[Path]:
    outdir.mkdir(parents=True, exist_ok=True)
    written = []
    for name, model in SPEC_MODELS.items():
        path = outdir / f"{name}.schema.json"
        path.write_text(json.dumps(model.model_json_schema(), indent=2) + "\n", encoding="utf-8")
        written.append(path)
    return written
