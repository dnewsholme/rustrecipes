#!/usr/bin/env python3
"""Parse `cargo llvm-cov report --summary-only` output and generate an SVG coverage badge."""

import json
import re
import sys
from pathlib import Path


def parse_line_coverage(summary_text: str) -> float:
    lines = [line.strip() for line in summary_text.splitlines() if line.strip()]
    total_line = next((line for line in reversed(lines) if line.startswith("TOTAL")), None)
    if not total_line:
        raise ValueError("Could not find TOTAL line in coverage summary")

    percentages = re.findall(r"(\d+(?:\.\d+)?)%", total_line)
    if not percentages:
        raise ValueError(f"Could not find percentage values in TOTAL line: {total_line}")

    # `cargo llvm-cov report --summary-only` columns are:
    # Regions, Missed Regions, Cover, Functions, Missed Functions, Executed, Lines, Missed Lines, Cover[, Branches...]
    # Line coverage is the 3rd percentage when present, otherwise the last percentage.
    if len(percentages) >= 3:
        return float(percentages[2])
    return float(percentages[-1])


def pick_color(pct: float) -> str:
    if pct >= 85.0:
        return "#10b981"
    if pct >= 75.0:
        return "#22c55e"
    if pct >= 60.0:
        return "#f59e0b"
    return "#ef4444"


def render_svg(pct: float) -> str:
    label = "COVERAGE"
    value = f"{pct:.1f}%"
    color = pick_color(pct)

    # Approximate character widths for 10px/11px uppercase bold Verdana (for-the-badge style, height 28)
    label_width = len(label) * 8 + 20
    value_width = len(value) * 8 + 20
    total_width = label_width + value_width

    label_x = label_width / 2.0
    value_x = label_width + value_width / 2.0

    return f"""<svg xmlns="http://www.w3.org/2000/svg" width="{total_width}" height="28" role="img" aria-label="{label}: {value}">
  <title>{label}: {value}</title>
  <g shape-rendering="crispEdges">
    <rect width="{label_width}" height="28" fill="#555555"/>
    <rect x="{label_width}" width="{value_width}" height="28" fill="{color}"/>
  </g>
  <g fill="#ffffff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" text-rendering="geometricPrecision" font-size="100">
    <text transform="scale(.1)" x="{int(label_x * 10)}" y="175" textLength="{int((label_width - 20) * 10)}" fill="#ffffff" font-weight="bold">{label}</text>
    <text transform="scale(.1)" x="{int(value_x * 10)}" y="175" textLength="{int((value_width - 20) * 10)}" fill="#ffffff" font-weight="bold">{value}</text>
  </g>
</svg>
"""


def main() -> int:
    if len(sys.argv) < 3:
        print(f"Usage: {sys.argv[0]} <summary.txt> <out-dir>", file=sys.stderr)
        return 1

    summary_path = Path(sys.argv[1])
    out_dir = Path(sys.argv[2])
    out_dir.mkdir(parents=True, exist_ok=True)

    pct = parse_line_coverage(summary_path.read_text(encoding="utf-8"))
    svg = render_svg(pct)
    (out_dir / "coverage.svg").write_text(svg, encoding="utf-8")
    (out_dir / "coverage.json").write_text(
        json.dumps(
            {
                "schemaVersion": 1,
                "label": "coverage",
                "message": f"{pct:.1f}%",
                "color": pick_color(pct).lstrip("#"),
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    print(f"Generated coverage badge: {pct:.1f}% -> {out_dir / 'coverage.svg'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
