# Security & SAST Report

| Scanner | Critical | High | Medium | Low / Info | Total |
|---|---:|---:|---:|---:|---:|
| **Gitleaks** (Secrets) | 0 | 0 | 0 | 0 | 0 |
| **Semgrep CE** (SAST) | 0 | 0 | 0 | 0 | 0 |
| **Trivy** (Dependencies) | 0 | 1 | 0 | 0 | 1 |
| **Trivy** (Misconfigurations) | 0 | 0 | 0 | 0 | 0 |
| **cargo-audit** (RustSec) | 0 | 0 | 0 | 0 | 0 |
| **Total** | 0 | 1 | 0 | 0 | 1 |

<details open>
<summary><strong>Trivy Dependency Vulnerabilities (CVEs)</strong> (1)</summary>

| Severity | Target | CVE / ID | Package | Installed | Fixed |
| --- | --- | --- | --- | --- | --- |
| **HIGH** | `frontend/package-lock.json` | `CVE-2026-127056` | `papaparse` | `5.7.0` | `5.7.1` |

</details>
