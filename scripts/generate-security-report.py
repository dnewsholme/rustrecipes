#!/usr/bin/env python3
"""Aggregate Gitleaks, Semgrep, Trivy, and cargo-audit reports into a Markdown report and SVG badge."""

import json
import sys
from collections import Counter
from pathlib import Path

SEVERITY_ORDER = {"CRITICAL": 0, "HIGH": 1, "MEDIUM": 2, "LOW": 3, "INFO": 4, "UNKNOWN": 5}
MAX_ROWS = 50


def load_json(path: Path, default):
    if not path.exists():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default


def md_cell(value: object, max_len: int = 120) -> str:
    """Escape Markdown table delimiters and collapse newlines/whitespace."""
    text = " ".join(str(value or "").split())
    if len(text) > max_len:
        text = text[: max_len - 1] + "…"
    return text.replace("|", "\\|")


def normalize_semgrep_severity(raw: str) -> str:
    sev = (raw or "INFO").upper()
    if sev == "ERROR":
        return "HIGH"
    if sev == "WARNING":
        return "MEDIUM"
    if sev == "INFO":
        return "LOW"
    return sev if sev in SEVERITY_ORDER else "INFO"


def normalize_trivy_severity(raw: str) -> str:
    sev = (raw or "UNKNOWN").upper()
    return sev if sev in SEVERITY_ORDER else "UNKNOWN"


def count_severities(items: list[str]) -> dict[str, int]:
    counts: Counter[str] = Counter(items)
    return {
        "CRITICAL": counts["CRITICAL"],
        "HIGH": counts["HIGH"],
        "MEDIUM": counts["MEDIUM"],
        "LOW": counts["LOW"] + counts["INFO"] + counts["UNKNOWN"],
        "TOTAL": len(items),
    }


def format_summary_row(label: str, counts: dict[str, int]) -> str:
    return (
        f"| {label} | {counts['CRITICAL']} | {counts['HIGH']} | "
        f"{counts['MEDIUM']} | {counts['LOW']} | {counts['TOTAL']} |"
    )


def append_collapsible_table(
    md: list[str],
    title: str,
    total_count: int,
    headers: list[str],
    rows: list[list[str]],
    open_by_default: bool = False,
) -> None:
    if not rows:
        return
    open_attr = " open" if open_by_default else ""
    md.append(f"<details{open_attr}>")
    md.append(f"<summary><strong>{title}</strong> ({total_count})</summary>")
    md.append("")
    md.append("| " + " | ".join(headers) + " |")
    md.append("| " + " | ".join("---" for _ in headers) + " |")
    for row in rows[:MAX_ROWS]:
        md.append("| " + " | ".join(row) + " |")
    if total_count > MAX_ROWS:
        md.append("")
        md.append(
            f"> Showing top {MAX_ROWS} of {total_count} findings (sorted by severity). "
            "Download the `security-reports` workflow artifact for the complete JSON."
        )
    md.append("")
    md.append("</details>")
    md.append("")


def render_svg(secrets: int, critical: int, high: int, total: int) -> str:
    label = "SECURITY"
    if secrets > 0 or critical > 0:
        value = f"{secrets} SECRETS · {critical} CRIT"
        color = "#ef4444"
    elif high > 0:
        value = f"{high} HIGH · {total} TOTAL"
        color = "#f59e0b"
    else:
        value = f"0 CRIT/HIGH ({total} INFO)"
        color = "#10b981"

    label_width = len(label) * 8 + 20
    label = label.lower()
    # Match shields.io `flat-square` style (height 20, crisp edges, 11px Verdana)
    label_width = round(len(label) * 6.8 + 14)
    value_width = round(len(value) * 7.2 + 12)
    total_width = label_width + value_width
    label_x = label_width / 2.0
    value_x = label_width + value_width / 2.0

    return f"""<svg xmlns="http://www.w3.org/2000/svg" width="{total_width}" height="20" role="img" aria-label="{label}: {value}">
  <title>{label}: {value}</title>
  <g shape-rendering="crispEdges">
    <rect width="{label_width}" height="20" fill="#555"/>
    <rect x="{label_width}" width="{value_width}" height="20" fill="{color}"/>
  </g>
  <g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" text-rendering="geometricPrecision" font-size="110">
    <text x="{int(label_x * 10)}" y="140" transform="scale(.1)" fill="#fff">{label}</text>
    <text x="{int(value_x * 10)}" y="140" transform="scale(.1)" fill="#fff">{value}</text>
  </g>
</svg>
"""


def main() -> int:
    if len(sys.argv) < 3:
        print(f"Usage: {sys.argv[0]} <reports-dir> <out-dir>", file=sys.stderr)
        return 1

    reports_dir = Path(sys.argv[1])
    out_dir = Path(sys.argv[2])
    out_dir.mkdir(parents=True, exist_ok=True)

    gitleaks = load_json(reports_dir / "gitleaks.json", [])
    if not isinstance(gitleaks, list):
        gitleaks = []

    semgrep = load_json(reports_dir / "semgrep.json", {}).get("results", [])
    trivy_results = load_json(reports_dir / "trivy.json", {}).get("Results", [])
    audit = load_json(reports_dir / "cargo-audit.json", {}).get("vulnerabilities", {}).get("list", [])

    trivy_vulns = []
    trivy_misconf = []
    for r in trivy_results:
        target = r.get("Target", "")
        for v in r.get("Vulnerabilities") or []:
            trivy_vulns.append((target, v))
        for m in r.get("Misconfigurations") or []:
            trivy_misconf.append((target, m))

    gitleaks_sevs = ["CRITICAL"] * len(gitleaks)
    semgrep_sevs = [normalize_semgrep_severity(r.get("extra", {}).get("severity")) for r in semgrep]
    trivy_vuln_sevs = [normalize_trivy_severity(v.get("Severity")) for _, v in trivy_vulns]
    trivy_misconf_sevs = [normalize_trivy_severity(m.get("Severity")) for _, m in trivy_misconf]
    audit_sevs = ["HIGH"] * len(audit)

    gitleaks_counts = count_severities(gitleaks_sevs)
    semgrep_counts = count_severities(semgrep_sevs)
    trivy_vuln_counts = count_severities(trivy_vuln_sevs)
    trivy_misconf_counts = count_severities(trivy_misconf_sevs)
    audit_counts = count_severities(audit_sevs)

    all_counts = {
        k: (
            gitleaks_counts[k]
            + semgrep_counts[k]
            + trivy_vuln_counts[k]
            + trivy_misconf_counts[k]
            + audit_counts[k]
        )
        for k in ("CRITICAL", "HIGH", "MEDIUM", "LOW", "TOTAL")
    }

    # Badge metrics exclude gitleaks from `critical` since secrets are reported separately.
    critical = trivy_vuln_counts["CRITICAL"] + trivy_misconf_counts["CRITICAL"]
    high = (
        semgrep_counts["HIGH"]
        + trivy_vuln_counts["HIGH"]
        + trivy_misconf_counts["HIGH"]
        + audit_counts["HIGH"]
    )
    total = all_counts["TOTAL"]

    (out_dir / "security.svg").write_text(render_svg(len(gitleaks), critical, high, total), encoding="utf-8")
    (out_dir / "security.json").write_text(
        json.dumps(
            {
                "schemaVersion": 1,
                "label": "security",
                "message": f"{len(gitleaks)} secrets, {critical} critical, {high} high, {total} total",
                "color": "ef4444" if (gitleaks or critical) else ("f59e0b" if high else "10b981"),
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )

    md = [
        "# Security & SAST Report",
        "",
        "| Scanner | Critical | High | Medium | Low / Info | Total |",
        "|---|---:|---:|---:|---:|---:|",
        format_summary_row("**Gitleaks** (Secrets)", gitleaks_counts),
        format_summary_row("**Semgrep CE** (SAST)", semgrep_counts),
        format_summary_row("**Trivy** (Dependencies)", trivy_vuln_counts),
        format_summary_row("**Trivy** (Misconfigurations)", trivy_misconf_counts),
        format_summary_row("**cargo-audit** (RustSec)", audit_counts),
        format_summary_row("**Total**", all_counts),
        "",
    ]

    if total == 0:
        md.append("No security findings or vulnerabilities detected across all scanners.")
        md.append("")

    if gitleaks:
        gitleaks_rows = [
            [
                f"`{md_cell(g.get('File'))}:{g.get('StartLine', '?')}`",
                f"`{md_cell(g.get('RuleID'))}`",
                md_cell(g.get("Description") or "Secret detected"),
            ]
            for g in gitleaks
        ]
        append_collapsible_table(
            md,
            "Gitleaks Secrets",
            len(gitleaks),
            ["Location", "Rule", "Description"],
            gitleaks_rows,
            open_by_default=True,
        )

    if semgrep:
        semgrep_sorted = sorted(
            semgrep,
            key=lambda s: (
                SEVERITY_ORDER.get(normalize_semgrep_severity(s.get("extra", {}).get("severity")), 99),
                str(s.get("path") or ""),
                int(s.get("start", {}).get("line") or 0),
            ),
        )
        semgrep_rows = [
            [
                f"**{normalize_semgrep_severity(s.get('extra', {}).get('severity'))}**",
                f"`{md_cell(s.get('check_id'), 80)}`",
                f"`{md_cell(s.get('path'), 80)}:{s.get('start', {}).get('line', '?')}`",
                md_cell((s.get("extra", {}).get("message") or "").splitlines()[0] if s.get("extra", {}).get("message") else ""),
            ]
            for s in semgrep_sorted
        ]
        append_collapsible_table(
            md,
            "Semgrep CE (SAST) Findings",
            len(semgrep),
            ["Severity", "Rule", "Location", "Message"],
            semgrep_rows,
            open_by_default=True,
        )

    if trivy_vulns:
        vulns_sorted = sorted(
            trivy_vulns,
            key=lambda item: (
                SEVERITY_ORDER.get(normalize_trivy_severity(item[1].get("Severity")), 99),
                str(item[0]),
                str(item[1].get("PkgName") or ""),
            ),
        )
        vuln_rows = [
            [
                f"**{normalize_trivy_severity(v.get('Severity'))}**",
                f"`{md_cell(target, 60)}`",
                f"`{md_cell(v.get('VulnerabilityID'), 40)}`",
                f"`{md_cell(v.get('PkgName'), 50)}`",
                f"`{md_cell(v.get('InstalledVersion'), 30)}`",
                f"`{md_cell(v.get('FixedVersion') or 'n/a', 30)}`",
            ]
            for target, v in vulns_sorted
        ]
        append_collapsible_table(
            md,
            "Trivy Dependency Vulnerabilities (CVEs)",
            len(trivy_vulns),
            ["Severity", "Target", "CVE / ID", "Package", "Installed", "Fixed"],
            vuln_rows,
            open_by_default=critical > 0 or trivy_vuln_counts["HIGH"] > 0,
        )

    if trivy_misconf:
        misconf_sorted = sorted(
            trivy_misconf,
            key=lambda item: (
                SEVERITY_ORDER.get(normalize_trivy_severity(item[1].get("Severity")), 99),
                str(item[0]),
                str(item[1].get("ID") or ""),
            ),
        )
        misconf_rows = [
            [
                f"**{normalize_trivy_severity(m.get('Severity'))}**",
                f"`{md_cell(target, 60)}`",
                f"`{md_cell(m.get('ID'), 40)}`",
                md_cell(m.get("Title") or m.get("Message")),
            ]
            for target, m in misconf_sorted
        ]
        append_collapsible_table(
            md,
            "Trivy Misconfigurations",
            len(trivy_misconf),
            ["Severity", "Target", "ID", "Title"],
            misconf_rows,
            open_by_default=trivy_misconf_counts["CRITICAL"] > 0 or trivy_misconf_counts["HIGH"] > 0,
        )

    if audit:
        audit_rows = []
        for a in audit:
            adv = a.get("advisory", {})
            pkg = a.get("package", {})
            versions = a.get("versions", {})
            patched = ", ".join(versions.get("patched") or []) or "n/a"
            audit_rows.append(
                [
                    f"`{md_cell(adv.get('id'), 40)}`",
                    f"`{md_cell(adv.get('package') or pkg.get('name'), 40)}`",
                    f"`{md_cell(pkg.get('version') or 'n/a', 30)}`",
                    md_cell(adv.get("title")),
                    f"`{md_cell(patched, 30)}`",
                ]
            )
        append_collapsible_table(
            md,
            "cargo-audit Advisories (RustSec)",
            len(audit),
            ["Advisory", "Package", "Version", "Title", "Patched"],
            audit_rows,
            open_by_default=True,
        )

    (out_dir / "security-report.md").write_text("\n".join(md), encoding="utf-8")
    print(f"Generated security report & badge: {len(gitleaks)} secrets, {critical} critical, {high} high, {total} total")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
