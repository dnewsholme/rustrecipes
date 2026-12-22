import * as fs from 'fs';
import * as path from 'path';

const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, 'coverage-playwright');
const RAW_DIR = path.join(OUT_DIR, 'raw');

function findJsonFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...findJsonFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.json')) {
      out.push(full);
    }
  }
  return out;
}

function mergeIntervals(intervals) {
  if (intervals.length === 0) return [];
  intervals.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [intervals[0]];
  for (let i = 1; i < intervals.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = intervals[i];
    if (curr[0] <= prev[1]) {
      if (curr[1] > prev[1]) prev[1] = curr[1];
    } else {
      merged.push(curr);
    }
  }
  return merged;
}

const files = findJsonFiles(RAW_DIR);
if (files.length === 0) {
  console.log('No Playwright V8 coverage files found in', RAW_DIR);
  process.exit(0);
}

/** @type {Map<string, { total: number, ranges: Array<[number, number]> }>} */
const byAsset = new Map();

/**
 * Computes exact V8 byte coverage for a script entry using the innermost range
 * rule across all functions in the script: nested ranges with count=0 override
 * enclosing top-level module evaluation ranges (count=1).
 */
function executedRangesForEntry(entry) {
  const allRanges = [];
  for (const fn of entry.functions || []) {
    for (const r of fn.ranges || []) {
      if (r.endOffset > r.startOffset) {
        allRanges.push(r);
      }
    }
  }
  if (allRanges.length === 0) return [];
  const pts = new Set();
  for (const r of allRanges) {
    pts.add(r.startOffset);
    pts.add(r.endOffset);
  }
  const sorted = [...pts].sort((a, b) => a - b);
  const exec = [];
  for (let i = 0; i < sorted.length - 1; i++) {
    const segStart = sorted[i];
    const segEnd = sorted[i + 1];
    if (segEnd <= segStart) continue;
    let bestLen = Infinity;
    let bestCount = 0;
    for (const r of allRanges) {
      if (r.startOffset <= segStart && r.endOffset >= segEnd) {
        const len = r.endOffset - r.startOffset;
        if (len < bestLen) {
          bestLen = len;
          bestCount = r.count;
        }
      }
    }
    if (bestCount > 0) exec.push([segStart, segEnd]);
  }
  return exec;
}

for (const file of files) {
  let entries;
  try {
    entries = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    continue;
  }
  if (!Array.isArray(entries)) continue;
  for (const entry of entries) {
    if (!entry?.url || !Array.isArray(entry.functions)) continue;
    let key = entry.url;
    try {
      key = new URL(entry.url).pathname;
    } catch {
      // keep raw url
    }
    if (!byAsset.has(key)) {
      byAsset.set(key, { total: 0, ranges: [] });
    }
    const bucket = byAsset.get(key);
    let maxEnd = entry.sourceLength || 0;
    for (const fn of entry.functions) {
      for (const r of fn.ranges || []) {
        if (r.endOffset > maxEnd) maxEnd = r.endOffset;
      }
    }
    for (const seg of executedRangesForEntry(entry)) {
      bucket.ranges.push(seg);
    }
    if (maxEnd > bucket.total) bucket.total = maxEnd;
  }
}

const rows = [];
let grandCovered = 0;
let grandTotal = 0;

for (const [asset, bucket] of [...byAsset.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
  const merged = mergeIntervals(bucket.ranges);
  const covered = merged.reduce((sum, [s, e]) => sum + (e - s), 0);
  const total = Math.max(bucket.total, covered);
  const pct = total > 0 ? (covered / total) * 100 : 0;
  grandCovered += covered;
  grandTotal += total;
  rows.push({ asset, covered, total, pct });
}

const grandPct = grandTotal > 0 ? (grandCovered / grandTotal) * 100 : 0;

const lines = [
  '### Playwright UI JS Coverage Report (V8)',
  '',
  '| Bundle | Covered | Total | Coverage |',
  '| --- | ---: | ---: | ---: |',
  ...rows.map(
    (r) => `| \`${r.asset}\` | ${r.covered.toLocaleString()} B | ${r.total.toLocaleString()} B | ${r.pct.toFixed(1)}% |`
  ),
  `| **Total** | **${grandCovered.toLocaleString()} B** | **${grandTotal.toLocaleString()} B** | **${grandPct.toFixed(1)}%** |`,
  '',
];

const markdown = lines.join('\n');
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, 'summary.md'), markdown);
fs.writeFileSync(
  path.join(OUT_DIR, 'summary.json'),
  JSON.stringify({ totalBytes: grandTotal, coveredBytes: grandCovered, coveragePct: Number(grandPct.toFixed(2)), files: rows }, null, 2)
);

console.log(markdown);
if (process.env.GITHUB_STEP_SUMMARY) {
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n${markdown}\n`);
}

// Generate SVG & JSON badge matching scripts/generate-coverage-badge.py style
const badgeDir = path.join(ROOT, 'docs');
fs.mkdirSync(badgeDir, { recursive: true });
const badgeColor =
  grandPct >= 85 ? '#10b981' : grandPct >= 70 ? '#f59e0b' : '#ef4444';
const label = 'ui coverage';
const value = `${grandPct.toFixed(1)}%`;
const labelWidth = Math.max(82, Math.round(label.length * 7.2) + 18);
const valueWidth = Math.max(54, Math.round(value.length * 7.5) + 16);
const totalWidth = labelWidth + valueWidth;
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="28" role="img" aria-label="${label}: ${value}">
  <linearGradient id="s" x2="0" y2="100%">
    <stop offset="0" stop-color="#fff" stop-opacity=".1"/>
    <stop offset="1" stop-opacity=".1"/>
  </linearGradient>
  <clipPath id="r"><rect width="${totalWidth}" height="28" rx="4" fill="#fff"/></clipPath>
  <g clip-path="url(#r)">
    <rect width="${labelWidth}" height="28" fill="#1e293b"/>
    <rect x="${labelWidth}" width="${valueWidth}" height="28" fill="${badgeColor}"/>
    <rect width="${totalWidth}" height="28" fill="url(#s)"/>
  </g>
  <g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11">
    <text x="${labelWidth / 2}" y="18">${label}</text>
    <text x="${labelWidth + valueWidth / 2}" y="18" font-weight="bold">${value}</text>
  </g>
</svg>
`;
fs.writeFileSync(path.join(badgeDir, 'playwright-coverage.svg'), svg, 'utf8');
fs.writeFileSync(
  path.join(badgeDir, 'playwright-coverage.json'),
  JSON.stringify({ schemaVersion: 1, label, message: value, color: badgeColor }, null, 2),
  'utf8'
);
console.log(`Generated Playwright coverage badge: ${value} -> docs/playwright-coverage.svg`);
