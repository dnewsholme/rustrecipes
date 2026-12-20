# Security & SAST Report

| Scanner | Critical | High | Medium | Low / Info | Total |
|---|---:|---:|---:|---:|---:|
| **Gitleaks** (Secrets) | 0 | 0 | 0 | 0 | 0 |
| **Semgrep CE** (SAST) | 0 | 0 | 0 | 0 | 0 |
| **Trivy** (Dependencies) | 0 | 0 | 0 | 0 | 0 |
| **Trivy** (Misconfigurations) | 0 | 0 | 0 | 0 | 0 |
| **cargo-audit** (RustSec) | 0 | 2 | 0 | 0 | 2 |
| **Total** | 0 | 2 | 0 | 0 | 2 |

<details open>
<summary><strong>cargo-audit Advisories (RustSec)</strong> (2)</summary>

| Advisory | Package | Version | Title | Patched |
| --- | --- | --- | --- | --- |
| `RUSTSEC-2026-0194` | `quick-xml` | `0.37.5` | Quadratic run time when checking a start tag for duplicate attribute names | `>=0.41.0` |
| `RUSTSEC-2026-0195` | `quick-xml` | `0.37.5` | Unbounded namespace-declaration allocation in `NsReader` enables memory-exhaustion denial of service | `>=0.41.0` |

</details>
