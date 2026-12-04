"""Generate the original, text-free pickup handoff illustration."""

from pathlib import Path

from PIL import Image, ImageDraw

WIDTH, HEIGHT = 1600, 900
SCALE = 2
NAVY = "#172554"
BLUE = "#1D4ED8"
TEAL = "#0F766E"
ICE = "#DBEAFE"
MINT = "#99F6E4"
WHITE = "#F8FAFC"


def main() -> None:
    output = Path(__file__).resolve().parent / "assets" / "hero.png"
    output.parent.mkdir(parents=True, exist_ok=True)
    image = Image.new("RGB", (WIDTH * SCALE, HEIGHT * SCALE), NAVY)
    draw = ImageDraw.Draw(image)

    draw.polygon(
        [(0, 0), (970, 0), (210, HEIGHT * SCALE), (0, HEIGHT * SCALE)],
        fill="#1E3A8A",
    )
    draw.polygon(
        [(2490, 0), (WIDTH * SCALE, 0), (WIDTH * SCALE, HEIGHT * SCALE), (1730, 1800)],
        fill="#163B4A",
    )
    for x in range(80, WIDTH, 80):
        for y in range(50, HEIGHT, 80):
            cx, cy = x * SCALE, y * SCALE
            draw.ellipse((cx - 2, cy - 2, cx + 2, cy + 2), fill="#5776A1")

    centers = [(490, 474), (800, 408), (1110, 474)]
    colors = [(BLUE, ICE), (TEAL, MINT), (BLUE, ICE)]
    for (x, y), (fill, outline) in zip(centers, colors, strict=True):
        draw.ellipse(
            tuple(value * SCALE for value in (x - 207, y - 207, x + 207, y + 207)),
            fill=fill,
            outline=outline,
            width=3 * SCALE,
        )
        draw.ellipse(
            tuple(value * SCALE for value in (x - 176, y - 176, x + 176, y + 176)),
            outline=outline,
            width=SCALE,
        )

    draw.line([(x * SCALE, y * SCALE) for x, y in centers], fill=WHITE, width=6 * SCALE)
    for x, y in centers:
        draw.ellipse(
            tuple(value * SCALE for value in (x - 18, y - 18, x + 18, y + 18)),
            fill=NAVY,
            outline=WHITE,
            width=5 * SCALE,
        )

    image.resize((WIDTH, HEIGHT), Image.Resampling.LANCZOS).save(output, optimize=True)


if __name__ == "__main__":
    main()
