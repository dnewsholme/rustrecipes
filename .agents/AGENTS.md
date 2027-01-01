# AI Agent Steering Document: Recipe Manager (`recipemanager`)

This document defines mandatory guidelines, architecture blueprints, build/test execution matrix, security guardrails, and coding conventions for AI agents operating in this repository.

---

## 📚 Detailed Guides & References

- 🎨 **Coding Style & Architecture Guide**: [.agents/coding_style.md](file:///home/daryl/git/recipemanager/.agents/coding_style.md)
- 🧪 **Testing & Verification Guide**: [.agents/testing_guide.md](file:///home/daryl/git/recipemanager/.agents/testing_guide.md)
- 📐 **Design Principles Guide**: [.agents/design_principles.md](file:///home/daryl/git/recipemanager/.agents/design_principles.md)

---

## 🎯 Role & Operational Principles

1. **Verification-Driven**: Never declare success or mark a task complete without running the appropriate build and test commands (`cargo test`, `cargo fmt`, `npx playwright test`).
2. **No Unvalidated Assumptions**: Inspect authoritative source code (`src/`, `Cargo.toml`, `templates/`) before inferring data structures, function signatures, database schemas, or API endpoints.
3. **Secret & Privacy Security**:
   - Never hardcode, display, or commit API keys, actual passwords, personal emails, or session secrets.
   - Always load credentials dynamically from environment variables (`ADMIN_EMAIL`, `ADMIN_PASSWORD`, `GEMINI_API_KEY`, `SESSION_SECRET`).
   - Use generic placeholder emails (`admin@example.com`, `user@example.com`) for tests and local development.
4. **Log Inspection First**: When an error or test failure occurs, fetch and read the complete error traceback before diagnosing the failure. Do not guess root causes blindly.
5. **Contract & API Preservation**: Maintain existing function signatures, database schemas, Askama template structures, and API routes unless explicitly instructed to perform a breaking refactor.

---

## 🛠️ Tech Stack & Architecture

- **Backend Framework**: [Axum 0.8](file:///home/daryl/git/recipemanager/Cargo.toml#L9) running on [Tokio](file:///home/daryl/git/recipemanager/Cargo.toml#L23) async engine.
- **Database Layer**: SQLite managed via `rusqlite` (bundled edition) with connection pooling, migrations, and local storage in `data/recipes.db`.
- **SPA & PWA Frontend**: Vite + React 18 TypeScript application in [frontend/](file:///home/daryl/git/recipemanager/frontend/) served as the default application UI at `/` and `/app/`, installable as a mobile/desktop PWA with offline caching via Service Worker.
- **OpenAPI / Swagger**: OpenAPI 3.0 specification generated in [src/openapi.rs](file:///home/daryl/git/recipemanager/src/openapi.rs) served at `/api/v1/openapi.json` and interactive Swagger UI at `/api/docs`.
- **Sanitization & Security**: [Ammonia 4.0](file:///home/daryl/git/recipemanager/Cargo.toml#L7) HTML XSS sanitizer; custom CSRF & SSRF verification middleware.
- **Authentication**: WebAuthn / Passkeys ([webauthn-rs 0.5](file:///home/daryl/git/recipemanager/Cargo.toml#L38)) in [src/passkeys.rs](file:///home/daryl/git/recipemanager/src/passkeys.rs), OpenID Connect (OIDC / Pocket ID) and Google OAuth in [src/main.rs](file:///home/daryl/git/recipemanager/src/main.rs) + persistent session cookies (`admin_session`).
- **E2E Testing**: [Playwright](https://playwright.dev/) TypeScript suite in [tests/ui/](file:///home/daryl/git/recipemanager/tests/ui/).

---

## 📂 Repository Layout & Module Blueprint

- [src/main.rs](file:///home/daryl/git/recipemanager/src/main.rs): App entry point, Tokio runtime, Axum router initialization, static asset mounting (`/static`, `/assets`, `/app`), `AppState` setup, data export handler, and HTML page route handlers.
- [src/api.rs](file:///home/daryl/git/recipemanager/src/api.rs): RESTful JSON API routes (`/recipes`, `/ferment`, `/temps`, `/spices`, `/log7`, `/import`, `/shopping-list`, `/meal-plan`, `/user/export`, `/combustion/live`) and bearer token auth middleware (`require_api_token`).
- [src/live_probe.rs](file:///home/daryl/git/recipemanager/src/live_probe.rs): In-memory `LiveProbeHub` with `tokio::sync::Notify` long-polling for real-time Combustion Inc. probe streaming, clearing, and CSV archival.
- [src/mcp.rs](file:///home/daryl/git/recipemanager/src/mcp.rs): Streamable HTTP JSON-RPC 2.0 MCP server (`POST /mcp`, `POST /api/v1/mcp`) with 38 tools including full Combustion live probe & cook-log controls.
- [src/openapi.rs](file:///home/daryl/git/recipemanager/src/openapi.rs): OpenAPI 3.0 specification definition and Swagger UI HTML renderer.
- [src/storage.rs](file:///home/daryl/git/recipemanager/src/storage.rs): DB migration, initialization, prepared statement CRUD operations (`save_recipe`, `get_recipe`, user/passkey models, meal planning, shopping list, `export_user_data`).
- [src/models.rs](file:///home/daryl/git/recipemanager/src/models.rs): Core database entity structs (`Recipe`, `User`, `UserPasskey`, `ShoppingListItem`, `MealPlanItem`, `UserDataExport`).
- [src/conversions.rs](file:///home/daryl/git/recipemanager/src/conversions.rs): Unit conversion engine (imperial/metric, weight, volume, fraction parsing, sourdough baker's percentage).
- [src/importer.rs](file:///home/daryl/git/recipemanager/src/importer.rs): External recipe web scraper & importer with SSRF IP validation defenses.
- [src/passkeys.rs](file:///home/daryl/git/recipemanager/src/passkeys.rs): WebAuthn passkey registration & authentication endpoints and challenge storage.
- [src/bin/hash_password.rs](file:///home/daryl/git/recipemanager/src/bin/hash_password.rs): Utility CLI binary to hash passwords using bcrypt.
- [frontend/](file:///home/daryl/git/recipemanager/frontend/): Vite + React single page app with instant search, unit conversion, and passkeys integration.
- [templates/](file:///home/daryl/git/recipemanager/templates/): Askama HTML templates extending [templates/base.html](file:///home/daryl/git/recipemanager/templates/base.html).
- [static/](file:///home/daryl/git/recipemanager/static/): Cascading stylesheets ([static/styles.css](file:///home/daryl/git/recipemanager/static/styles.css)) and static images/assets.
- [tests/ui/](file:///home/daryl/git/recipemanager/tests/ui/): Integration and E2E Playwright tests.

---

## 🚀 Commands & Execution Matrix

### 1. Launching Local Dev Server
The app panics if `ADMIN_EMAIL` is not set:
```bash
ADMIN_EMAIL=admin@example.com cargo run --bin recipemanager
```

### 2. Running Rust Unit & Integration Tests
```bash
cargo test
```

### 3. Running Playwright E2E UI Tests
Playwright tests utilize CDP virtual authenticators, which require Chromium:
```bash
# Run full E2E test suite (sequential worker to avoid SQLite database locks)
npx playwright test --project=chromium --workers=1

# Run specific E2E test file
npx playwright test tests/ui/passkeys.spec.ts --project=chromium --workers=1
```

### 4. Code Formatting Verification
```bash
cargo fmt --all -- --check
```

---

## 🔒 Security & Safety Guardrails

### 1. WebAuthn Secure Origin Constraints
- WebAuthn mandates a secure origin. During local testing, use `http://localhost:3000` exclusively.
- Do NOT use raw IP addresses (e.g. `http://127.0.0.1:3000`), as RP ID mismatch will trigger `SecurityError`.

### 2. SQL Injection Prevention
- All queries in [src/storage.rs](file:///home/daryl/git/recipemanager/src/storage.rs) must execute via prepared statements with `rusqlite` parameters (e.g. `params![...]`). Never format dynamic query strings.

### 3. XSS Sanitization
- All HTML/Markdown content rendered from user recipes or external imports must be sanitized via `ammonia::Builder::default().sanitize(html)` prior to rendering/storage.

### 4. CSRF & SSRF Protections
- Mutating endpoints (`POST`, `PUT`, `DELETE`) enforce `csrf_header_check` middleware validating `Origin`/`Referer` headers.
- External recipe imports resolve hostnames using `tokio::net::lookup_host` and reject private/loopback ranges (127.0.0.0/8, 10.0.0.0/8, 192.168.0.0/16, 172.16.0.0/12).

### 5. Session Management
- Cookies (`admin_session`) use `HttpOnly` and persistent 30-day max age (`max_age(time::Duration::days(30))`).

---

## 🎨 Coding Conventions & Best Practices

Detailed standards are available in [.agents/coding_style.md](file:///home/daryl/git/recipemanager/.agents/coding_style.md), [.agents/testing_guide.md](file:///home/daryl/git/recipemanager/.agents/testing_guide.md), and [.agents/design_principles.md](file:///home/daryl/git/recipemanager/.agents/design_principles.md).

1. **Axum Handlers**: State is passed as `State(state): State<AppState>`. Routes return Axum `IntoResponse` or `Result<impl IntoResponse, (StatusCode, String)>`.
2. **Askama Template Rules**: Templates derive `#[derive(Template)]` with specified `#[template(path = "...")]`. Layout inheritance is anchored in `templates/base.html`.
3. **Playwright E2E Stability**:
   - Always run tests with `--workers=1` to prevent database locks on SQLite.
   - Call `await page.waitForLoadState('load')` after navigations or redirects before interacting with elements.
   - Use strict selector scoping (e.g., `locator.first().click()`) to avoid multi-match errors.
4. **Always Update Tests Alongside Code & UI Changes**:
   - Whenever adding, removing, renaming, or restructuring UI elements, DOM IDs/classes/tags, routes, or API/MCP behavior, grep `tests/ui/` and Rust unit tests for affected selectors/assertions and update them in the same change before finishing.
   - When changing list markup or layout (e.g., wrapping items in aisle groups or moving a panel to its own route), preserve semantic selectors or update Playwright specs immediately to prevent CI regressions.
5. **Combustion Inc. BLE & Live Probe Conventions**:
   - Dedicated probe UI lives at `/combustion` (`CombustionPageView.tsx`) using `LiveProbePanel.tsx` (also embedded on recipe detail pages).
   - Default to **GATT** on all platforms (`handleConnectBle(false)`), with automatic **Passive BLE** (`watchAdvertisements()`, `optionalManufacturerData: [0x09C7]`) fallback on Android if GATT fails. Decode only Product Type `0x01` (Probe) and `0x02` (MeatNet Repeater) frames while skipping `0x03–0x06` metadata packets, and keep a stable `Probe <serial>` status label.
   - Support official GATT UART commands: Set Prediction (`0x05`), Configure/Reset SafeCook (`0x07`/`0x08`), Read Session Info (`0x03`), and Read Logs (`0x04`) for automatic historic log catch-up after gaps (`>=20s` or `>5` seq records).
   - Decode and surface SafeCook status (offset `40`, with chart star marker), binary battery status (`bit 0` of VS byte), overheating sensors (`T1–T8`), Probe # / Color ID / Error mode, Device Info (`0x180A`), and Session ID / Sample Period.
   - Direct UART/GATT settings writes and log sync are browser-only via Web Bluetooth; the Kubernetes host (`nuc`) has no Bluetooth adapter.
   - Keep `#probe-settings-panel` organized into `Cook Config` and `Connection & Info` tabs (GATT connect/reconnect, Sync Logs, MeatNet toggle, Device Info). Do not re-add the inline API snippet button to `#live-probe-panel` (documented on `/api`).
   - **Recipe Target Temps**: Recipes support optional `desired_cook_temp_c` and `pull_temp_c` (displayed in UI as **Rest Start Temp**) fields; selecting a recipe on `/combustion` automatically pushes Rest Start Temp (`0x05`) and SafeCook (`0x07`) to the connected probe (and pushes automatically upon GATT connect). Cook history entries and Combustion charts include a one-click **Set Recipe Temps** / **Use as Recipe Temps** action to save a cook's rest start & peak/final temperatures back to the linked recipe.
   - **MeatNet Roaming & Alarm Sync (Android + Web Bluetooth)**: `includeMeatNet` defaults to `true`. Both native Android BLE and Web Bluetooth prefer the strongest MeatNet Booster/Display (`0x02`) or direct Probe (`0x01`) via RSSI and tunnel `0x45` UART telemetry/commands. Handle `SILENCE_ALARMS` (`0x0C`) to sync Combustion Display alarm dismissal to phone/web. Web Bluetooth roaming lives in `frontend/src/utils/webBleRoaming.ts` (reconnect rotation, `watchAdvertisements` RSSI roaming, stale-read poll, `visibilitychange` refresh).
   - **Cook History Fields & Editing**: Saving with no recipe selected stores an `unassigned` cook history entry; linking a cook moves it (deletes the old row) instead of duplicating. `recipe_cook_log` supports optional `cook_source` (`TEXT`, ≤ 64 chars, grouped presets in `frontend/src/utils/cookSources.ts`), `cook_temp_c` (`REAL`, `0–600 °C`), `cook_duration_sec` (`INTEGER`, `0–604800`), `outcome` (`TEXT`, ≤ 40 chars, presets in `COOK_OUTCOMES`), `cut_weight` (`TEXT`, ≤ 48 chars), `fuel_setup` (`TEXT`, ≤ 80 chars), `cook_photo` (`TEXT`, validated via `is_safe_upload_image_path` as same-origin `/uploads/*.{jpg,jpeg,png,webp,gif}` and preserved by `cleanup_orphaned_uploads`), and manual `pull_temp_c` editing (`0–300 °C`, auto-recalculating `carryover_c = max(0, peak_temp_c - pull_temp_c)`). Cook entries are editable via `PUT`/`PATCH /api/v1/recipes/{id}/cook-log/{log_id}` (`storage::CookLogUpdate`) and MCP `update_cook_log`.
   - **BLE UI Test Cleanup**: `tests/ui/combustion-ble-reliability.spec.ts` clears relayed mock probes (`action: 'clear'`) in `afterEach` so `LiveProbeHub`'s `MAX_PROBES_PER_SCOPE = 10` cap is not hit across sequential `--workers=1` runs.
   - Run `cargo fmt --all` before committing Rust changes (`src/mcp.rs`, `src/live_probe.rs`, etc.).
6. **Keep MCP Server & Documentation Up to Date**:
   - Whenever adding, removing, or changing REST API endpoints or core features, add/update the corresponding MCP tools in `src/mcp.rs` (with unit test coverage in `mcp::tests`) and update the `mcpTools` list in `frontend/src/components/AdminDashboardView.tsx` so the Admin MCP page tool count stays accurate.
   - Keep `README.md`, `.agents/AGENTS.md`, and the relevant `wiki/` pages up to date in the same change whenever user-facing features, API/MCP endpoints, scheduled jobs, or conventions change.
7. **Android Companion App (`rustrecipes-android`)**:
   - **Repository:** Separate repo at `https://github.com/dnewsholme/rustrecipes-android` (local checkout: `/home/daryl/git/rustrecipes-android`). Distributed as signed APKs via GitHub Releases (compatible with **Obtainium** and the built-in `UpdateChecker`).
   - **Architecture:** Lightweight native Kotlin WebView shell that loads the user-configured self-hosted server URL directly, while exposing pure native Android `BluetoothGatt` / `BluetoothLeScanner` via `window.RustRecipesNativeBle` (bypassing Chromium's Android 17 / Chrome 159–161 `BluetoothGattCharacteristicWrapper.a` NPE) and an Android 16+ **Live Updates** foreground service (`CookTrackingService`).
   - **Frontend Bridge:** `frontend/src/utils/nativeBle.ts` detects `window.RustRecipesNativeBle` automatically in `LiveProbePanel.tsx` for **Bluetooth (GATT / Passive)**, **Scan Nearby**, **Connection & Info** (Server URL / Check Update controls), and live notification pill updates (`updateLiveCook` / `stopLiveCook`). Always keep non-Android / PWA fallback paths intact.
   - **Mobile SSO / Passkeys:** `MainActivity` intercepts `/login/oidc` and `/login/google`, appends `?mobile=1`, and opens the flow in a **Chrome Custom Tab** (native passkeys work with Pocket ID without `android:apk-key-hash` errors). Backend `src/main.rs` (`finish_sso_login_or_mfa`) redirects to `rustrecipes://auth/callback?code=...`, which `MainActivity` exchanges via `/login/mobile-exchange` into WebView's `CookieManager`.
   - **Native BLE Roaming & Alarms:** `CombustionCandidateSelector.kt` handles best-signal MeatNet roaming (via `setTargetProbeSerial()` and `reconnect()`), `CombustionAlarmSignalParser.kt` detects Display `SILENCE_ALARMS (0x0C)` to stop the phone alarm, and notification shade `ACTION_MARK_PULLED` silences any active alarm and immediately transitions the notification/widget to `Resting`.
   - **When to trigger a new Android APK release (`git tag vX.Y.Z`):**
     - **Do NOT** cut a new APK release for frontend/UI, recipe, chart, API, or BLE packet-decoding changes — the WebView loads the live server bundle automatically.
     - **DO** cut a new APK release **only** when native Android code changes in `rustrecipes-android`: Kotlin bridge APIs (`NativeBleBridge.kt`), `CookTrackingService.kt` / Live Updates, `MainActivity.kt` (WebView/insets/Custom Tabs/Share intents), `UpdateChecker.kt`, `AndroidManifest.xml` permissions, launcher icons, Gradle dependencies, or `targetSdk`/`minSdk`.
     - If changing the `window.RustRecipesNativeBle` JS bridge contract, keep it backward-compatible with older APKs or guard new calls on the frontend with feature detection.
