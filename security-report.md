# Security & SAST Report

| Scanner | Critical | High | Medium | Low / Info | Total |
|---|---:|---:|---:|---:|---:|
| **Gitleaks** (Secrets) | 0 | 0 | 0 | 0 | 0 |
| **Semgrep CE** (SAST) | 0 | 0 | 0 | 0 | 0 |
| **Trivy** (Dependencies) | 1 | 3 | 1 | 0 | 5 |
| **Trivy** (Misconfigurations) | 4 | 6 | 0 | 3 | 13 |
| **cargo-audit** (RustSec) | 0 | 11 | 0 | 0 | 11 |
| **Total** | 5 | 20 | 1 | 3 | 29 |

<details open>
<summary><strong>Trivy Dependency Vulnerabilities (CVEs)</strong> (5)</summary>

| Severity | Target | CVE / ID | Package | Installed | Fixed |
| --- | --- | --- | --- | --- | --- |
| **CRITICAL** | `Cargo.lock` | `CVE-2026-115905` | `zip` | `8.6.0` | `9.0.5` |
| **HIGH** | `Cargo.lock` | `CVE-2026-115907` | `zip` | `8.6.0` | `9.0.0` |
| **HIGH** | `Cargo.lock` | `CVE-2026-115908` | `zip` | `8.6.0` | `9.0.0` |
| **HIGH** | `Cargo.lock` | `CVE-2026-115909` | `zip` | `8.6.0` | `9.0.0` |
| **MEDIUM** | `Cargo.lock` | `CVE-2026-115906` | `zip` | `8.6.0` | `9.0.0` |

</details>

<details open>
<summary><strong>Trivy Misconfigurations</strong> (13)</summary>

| Severity | Target | ID | Title |
| --- | --- | --- | --- |
| **CRITICAL** | `Dockerfile.test` | `DS-0031` | Secrets passed via `build-args` or envs or copied secret files |
| **CRITICAL** | `Dockerfile.test` | `DS-0031` | Secrets passed via `build-args` or envs or copied secret files |
| **CRITICAL** | `Dockerfile.test` | `DS-0031` | Secrets passed via `build-args` or envs or copied secret files |
| **CRITICAL** | `Dockerfile.test` | `DS-0031` | Secrets passed via `build-args` or envs or copied secret files |
| **HIGH** | `Dockerfile` | `DS-0002` | Image user should not be 'root' |
| **HIGH** | `Dockerfile` | `DS-0029` | 'apt-get' missing '--no-install-recommends' |
| **HIGH** | `Dockerfile` | `DS-0029` | 'apt-get' missing '--no-install-recommends' |
| **HIGH** | `Dockerfile.test` | `DS-0002` | Image user should not be 'root' |
| **HIGH** | `Dockerfile.test` | `DS-0029` | 'apt-get' missing '--no-install-recommends' |
| **HIGH** | `android-twa/Dockerfile.twa` | `DS-0002` | Image user should not be 'root' |
| **LOW** | `Dockerfile` | `DS-0026` | No HEALTHCHECK defined |
| **LOW** | `Dockerfile.test` | `DS-0026` | No HEALTHCHECK defined |
| **LOW** | `android-twa/Dockerfile.twa` | `DS-0026` | No HEALTHCHECK defined |

</details>

<details open>
<summary><strong>cargo-audit Advisories (RustSec)</strong> (11)</summary>

| Advisory | Package | Version | Title | Patched |
| --- | --- | --- | --- | --- |
| `RUSTSEC-2026-0459` | `libsqlite3-sys` | `0.30.1` | `libsqlite3-sys` via C SQLite CVE-2026-119375 | `>=0.39.0` |
| `RUSTSEC-2026-0194` | `quick-xml` | `0.37.5` | Quadratic run time when checking a start tag for duplicate attribute names | `>=0.41.0` |
| `RUSTSEC-2026-0195` | `quick-xml` | `0.37.5` | Unbounded namespace-declaration allocation in `NsReader` enables memory-exhaustion denial of service | `>=0.41.0` |
| `RUSTSEC-2026-0547` | `zip` | `8.6.0` | Legacy Shrink, Reduce and Implode decoders preallocate the declared uncompressed size | `>=9.0.0` |
| `RUSTSEC-2026-0548` | `zip` | `8.6.0` | `ZipStreamReader` extracts entries under local-header names that can differ from the central directory | `>=9.0.5` |
| `RUSTSEC-2026-0367` | `zip` | `8.6.0` | Insecure Preservation of SUID/SGID Bits during ZIP Extraction Leading to Potential Privilege Escalation | `>=9.0.0` |
| `RUSTSEC-2026-0368` | `zip` | `8.6.0` | zip: `ZipArchive::extract` creates symbolic links whose attacker-controlled targets are outside the destination directo… | `>=9.0.0` |
| `RUSTSEC-2026-0369` | `zip` | `8.6.0` | ZipStreamReader::extract() and ZipArchive::extract() apply Unix permissions through symlinks without confining the targ… | `>=9.0.0` |
| `RUSTSEC-2026-0429` | `zip` | `8.6.0` | zip: `ZipArchive::extract` aborts the process on a symlink entry with a large declared size | `>=9.0.0` |
| `RUSTSEC-2026-0545` | `zip` | `8.6.0` | AES entries returned without checking their authentication code when the data ends early or is empty | `>=9.0.0` |
| `RUSTSEC-2026-0546` | `zip` | `8.6.0` | `ZipArchive::extract` can write outside the destination through absolute or chained symlink targets | `>=9.0.0` |

</details>
