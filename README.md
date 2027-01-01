# Rust Recipe Manager

A fast, self-hosted recipe manager built with Rust, Axum, and React. Designed for home cooks, sourdough bakers, and BBQ enthusiasts.

![Theme](https://img.shields.io/badge/Theme-Modern_Slate_Kitchen-amber?style=flat-square)
![Built with Rust](https://img.shields.io/badge/Built_with-Rust-black?style=flat-square&logo=rust)
![MCP](https://img.shields.io/badge/MCP-OAuth_2.1_%7C_38_Tools-10b981?style=flat-square)
![Rust Coverage](docs/coverage.svg)
![Playwright UI Coverage](docs/playwright-coverage.svg)

## 📸 Preview

<table style="width: 100%; border-collapse: collapse;">
  <tr>
    <td style="width: 50%; vertical-align: top;">
      <strong>Recipe Cards List</strong><br/>
      <img src="docs/img/home_desktop.png" alt="Recipe Cards List" style="width: 100%; border-radius: 8px;"/>
    </td>
    <td style="width: 50%; vertical-align: top;">
      <strong>Recipe Overview</strong><br/>
      <img src="docs/img/recipe_desktop.png" alt="Recipe Overview" style="width: 100%; border-radius: 8px;"/>
    </td>
  </tr>
</table>

## ✨ Features

- **Default Modern React SPA & PWA** — High-performance single page application with a sticky left sidebar (desktop), Modern Slate Kitchen theme, Featured starred-recipe hero, instant search, collapsible tag filters, dark/light mode, offline shell caching, and full browser back/forward history navigation.
- **Mobile-Responsive Design** — Tailored mobile experience with bottom navigation, touch-friendly tabbed recipe views (Ingredients, Directions, Graphs, Fermentation, Notes), responsive forms, and safe-area insets.
- **Wake Lock Control** — Dedicated screen wake lock button (`#wakelock-btn`) powered by the Screen Wake Lock API to prevent devices from sleeping while cooking.
- **Cooking Timer** — Quick-access floating timer with smart suggestions extracted from recipe cook times, sound/vibration alerts, and browser notifications.
- **Cooking Temperatures & USDA Log 7** — Built-in meat temp reference and an interactive hold-time calculator for safe poultry lethality at lower temps.
- **Print-Friendly Recipe View** — Built-in **Print** button and `@media print` stylesheet that hides navigation/controls for clean 1–2 page printing.
- **Multi-Tag Filtering** — Apply multiple tags with AND logic; collapsible tag panel dynamically updates to show active and matching tags.
- **Favorites & Cook Log ("Made It")** — Star favorites, set optional recipe desired cook & pull temperatures, and log every cook with a 1–5 star rating, **Cook Source**, **Cook Temp**, and quick note.
- **Private Recipe Share Links** — Generate expiring, revocable read-only share links (`/share/{token}`) for private recipes without making them public.
- **Ingredient Scaling & Unit Conversion** — Scale yields (0.5x–2x) and convert between Original, Metric, and Imperial inline with highlighted conversion text.
- **Baker's Percentage Mode** — Auto-activates for `bread`/`dough` tagged recipes, showing hydration and ratios relative to flour weight.
- **Cooking History & Insights** — Dedicated `/history` page showing all past cooks (Meal Plan, Recipe logs, and Combustion probe cooks, including unassigned) with `All | With Probe | Unassigned` and **Outcome** filters, color-coded **Outcome** (`Best Yet`, `Spot On`, `Slightly Under`, `Slightly Over`, `Too Dry`, `Needs Tweaking`) and **Cook Source · Set Temp** badges, **Cut Weight / Thickness**, manual **Cook Time**, **Wood / Fuel / Smoke Setup**, clickable **Cook Photos** with lightbox viewer (protected from orphan upload cleanup), manual **Rest Start Temp** editing (auto-recalculating carryover and updating the chart marker live), one-click **Set Recipe Temps** to push a cook's rest start & peak/final temps back to its recipe, inline editing, search across fields, CSV export columns, **Insights & Fun Stats** (streaks, favorite day/time, peak temp/carryover records, **Cook Methods Breakdown** & **Cook Outcomes Breakdown** charts, weekday/month charts, rating distribution, and per-serving **Nutrition Snapshot**), plus an hourly **Auto-Link Probe Cooks** scheduled job that merges unassigned probe cooks with matching Meal Plan logs.
- **Tabbed Settings & Customizable Navigation** — Segmented Settings tabs (`General | Layout | Household | Security`) with server-synced sidebar show/hide toggles, drag-and-drop / `↑`/`↓` reordering, customizable mobile bottom bar shortcuts, and one-tap layout reset.
- **Combustion Inc. Integration** — Dedicated `/combustion` live probe page with GATT-first Web Bluetooth (automatic Passive BLE fallback on Android), **MeatNet Booster/Display best-signal roaming & GATT tunneling** (both native Android BLE and Web Bluetooth), Scan Nearby MeatNet discovery (Android/experimental desktop), automatic recipe **Pull Temp & SafeCook** push on connect, **Display alarm dismissal sync** (`SILENCE_ALARMS`), Prediction & SafeCook config + chart marker, automatic historic log catch-up (`0x03`/`0x04`), binary battery & overheating sensor alerts, Probe #/Color/Device Info/Session ID, phone-as-relay live streaming, multi-probe picker, quick `°C`/`°F` toggle, Wake Lock, stale-reading/visibility recovery, tab-title live temp, `sessionStorage` persistence, cook source/temp capture on save, unassigned cook history with move-to-recipe linking, and inline cook note/rating/pull-temp editing.
- **Fermentation Calculator** — Estimates proofing times based on yeast/starter amounts and kitchen temperature.
- **Smart Import** — Scrape recipes from URLs (LD+JSON or Gemini AI fallback), import Paprika archives, or snap a photo of a cookbook page with AI Vision. External recipe images are automatically cached locally.
- **YouTube Import** — Paste a YouTube URL to generate a recipe from the transcript via Gemini AI, with an embedded player for follow-along.
- **Meal Planning & Household Sharing** — Drag-and-drop weekly planner with **Suggest Week** auto-fill, daily & weekly nutrition totals (`kcal`, Protein, Carbs, Fat), **Shop Unchecked** / **Shop All** shopping list sync, **Clear Done**, and shared household support.
- **Shopping Lists & Aisle Grouping** — Select multiple recipes, scale portions, and generate a combined ingredient list auto-grouped by supermarket aisle (Produce, Meat & Fish, Dairy & Eggs, Bakery, Pantry, Spices & Herbs, Frozen, Drinks, Other) with a toggleable flat/grouped view.
- **Shared Households** — Create or join a household via invite code to share a single weekly meal plan and shopping list across family accounts.
- **Multi-User & Access Control** — Self-service registration, bcrypt passwords, WebAuthn Passkeys, OpenID Connect (OIDC / Pocket ID), Google OAuth 2.0, per-user recipe ownership, personal API tokens, and public/private visibility toggles.
- **Admin Dashboard** — Unified `/admin` console covering Overview, Users, OIDC Settings, Application Logs & Audit Trail, Backups & Exports, Scheduled Jobs (24h SQLite backup + 3h thumbnail backfill), **MCP Server** (Connected OAuth Apps & Activity Feed), and **About** (component versions).
- **User Data Export** — One-click backup of all user data (`/export` or `/api/v1/user/export`), downloading a comprehensive JSON archive containing owned recipes, ingredients, instructions, notes, meal plans, shopping list, favorites, cook logs (with Combustion telemetry & unassigned cooks), cook stats, preferences (including navigation layout), and collections.
- **Fast Media & Compression** — SQLite WAL mode, gzip/brotli HTTP compression, immutable cache headers, and automatic 480px WebP thumbnails for recipe cards (preserving full-res originals for recipe pages and the featured hero).
- **Structured Logging & Security** — `tracing_subscriber` ring buffer powering the live Admin Logs UI (`RUST_LOG`), strict CSP (no `'unsafe-inline'` in `script-src`), rate limiting, and non-root hardened Docker image with read-only root filesystem support.
- **REST API & OAuth 2.1 MCP Server** — Full CRUD + bulk-update REST API (`/api/v1`), interactive Swagger UI at `/api/docs`, OpenAPI 3.0 spec at `/api/v1/openapi.json`, and a Streamable HTTP MCP server (`/mcp`) with full OAuth 2.1 + PKCE (`S256`) support for Gemini and other MCP clients.

---

## 🔌 API

**Base URL**: `/api/v1` — [Interactive Swagger UI at `/api/docs`](/api/docs) • [OpenAPI 3.0 Specification at `/api/v1/openapi.json`](/api/v1/openapi.json) • [Interactive Playground at `/api`](/api)

| Endpoint | Method | Description |
| :--- | :--- | :--- |
| `/openapi.json` | `GET` | OpenAPI 3.0.3 specification JSON. |
| `/auth/me` | `GET` | Current user identity and admin status. |
| `/auth/login` | `POST` | Authenticate with email/password and establish session. |
| `/auth/logout` | `POST` | Terminate session and clear cookie. |
| `/user/export` | `GET` | Download full user data export (recipes, notes, meal plans, shopping list, favorites) as JSON. |
| `/recipes` | `GET` | List recipes with search, tag filtering, and pagination. |
| `/recipes` | `POST` | Create a recipe (normalized into relational SQLite tables). |
| `/recipes/bulk-update` | `POST`, `PUT`, `PATCH` | Partially update up to 100 recipes in one request (supports `add_tags` / `remove_tags`). |
| `/recipes/{id}` | `GET` | Get recipe with server-side conversion (`scale`, `unit`, `temp`, `bakers`). |
| `/recipes/{id}` | `PUT` | Update a recipe. |
| `/recipes/{id}` | `DELETE` | Delete a recipe. |
| `/recipes/{id}/notes` | `GET`, `POST` | Read or save per-user private recipe notes. |
| `/recipes/{id}/shares` | `GET`, `POST` | List or create expiring read-only share links for a recipe. |
| `/recipes/{id}/shares/{share_id}` | `DELETE` | Revoke a recipe share link. |
| `/share/{token}` | `GET` | Public read-only fetch of a shared private recipe. |
| `/recipes/{id}/cook-log` | `GET`, `POST` | List or add "Made It" cook log entries with optional rating (1–5), note, `cook_source`, `cook_temp_c`, `cook_duration_sec`, `outcome`, `cut_weight`, `fuel_setup`, `cook_photo`, and `pull_temp_c`. |
| `/recipes/{id}/cook-log/{log_id}` | `PUT`, `PATCH`, `DELETE` | Update rating, note, `cook_source`, `cook_temp_c`, `cook_duration_sec`, `outcome`, `cut_weight`, `fuel_setup`, `cook_photo`, `pull_temp_c`, or date, or delete a cook log entry. |
| `/combustion/live` | `GET`, `POST` | Long-poll active live probe readings or ingest/clear/archive a live session. |
| `/household` | `GET`, `POST` | View current shared household or create a new one with an invite code. |
| `/household/join` | `POST` | Join an existing household using an invite code. |
| `/household/leave` | `POST` | Leave the current household. |
| `/shopping-list` | `GET` | Retrieve saved shopping list items and checked state (household-scoped when joined). |
| `/shopping-list` | `POST` | Generate consolidated list from recipe IDs and portions. |
| `/shopping-list` | `PUT` | Save/update shopping list items and checked state. |
| `/shopping-list` | `DELETE` | Clear the saved shopping list. |
| `/meal-plan` | `GET` | Weekly meal planner schedule (household-scoped when joined). |
| `/meal-plan` | `POST` | Schedule recipe or custom meal entry. |
| `/meal-plan/assign` | `POST`, `PUT` | Assign a meal plan entry to a day of the week. |
| `/meal-plan/{id}` | `DELETE` | Remove meal plan item. |
| `/meal-plan/toggle` | `POST` | Quick toggle recipe on meal planner. |
| `/auth/tokens` | `GET`, `POST` | List or generate personal API tokens scoped to the current user. |
| `/auth/tokens/{id}` | `DELETE` | Revoke a personal API token. |
| `/auth/oauth/grants` | `GET` | List the current user's active OAuth MCP grants. |
| `/auth/oauth/grants/{id}` | `DELETE` | Revoke one of the current user's OAuth MCP grants. |
| `/admin/oauth/clients` | `GET` | List registered OAuth MCP clients with active token counts (admin). |
| `/admin/oauth/clients/{id}` | `DELETE` | Revoke a registered OAuth MCP client and its tokens (admin). |
| `/admin/mcp/activity` | `GET` | Recent persistent MCP tool-call activity feed (admin). |
| `/admin/jobs` | `GET` | List scheduled background jobs (admin). |
| `/admin/jobs/{id}/run` | `POST` | Trigger a scheduled job immediately; accepts `?force=true` to recalculate all recipes on `recipe_nutrition_backfill` (admin). |
| `/temps` | `GET` | Internal meat doneness temperature reference. |
| `/spices` | `GET` | Common kitchen pantry spices list. |
| `/log7` | `GET` | USDA Log 7 poultry pasteurization hold-time calculator. |
| `/ferment` | `GET` | Sourdough starter and yeast dough fermentation estimator. |
| `/import` | `POST` | Scrape recipe from URL or photo via AI. |
| `/about` | `GET` | Build and component version metadata. |

Bearer token authentication (`Authorization: Bearer <token>`) — supporting personal `rm_...` API tokens, OAuth 2.1 `rm_oa_...` access tokens, and `API_TOKEN` — or active browser session cookies are supported across all endpoints.

---

## 🤖 MCP Server & OAuth 2.1 (Gemini / AI Clients)

Recipe Manager ships a built-in **Streamable HTTP MCP server** (JSON-RPC 2.0) at `POST /mcp` (and `POST /api/v1/mcp`) with **38 tools**:

- **Recipes**: `list_recipes`, `get_recipe`, `create_recipe`, `update_recipe`, `bulk_update_recipes`, `delete_recipe`, `toggle_favorite`, `get_recipe_notes`, `save_recipe_notes`, `import_recipe_from_url`, `list_collections`
- **Tags & Pantry**: `search_by_ingredients`, `get_tags`, `rename_tag`, `delete_tag`
- **Planning & History**: `get_meal_plan`, `add_to_meal_plan`, `remove_from_meal_plan`, `suggest_meal_plan`, `get_shopping_list`, `generate_shopping_list`, `log_recipe_cooked`, `get_cook_history`, `update_cook_log`, `get_cook_stats`, `delete_cook_log`, `get_user_preferences`
- **Combustion Live & History**: `get_combustion_live`, `push_combustion_reading`, `clear_combustion_live`, `archive_combustion_live`, `get_combustion_history`
- **Reference & Admin**: `get_cooking_temps`, `get_spices`, `get_system_info` (admin), `get_application_logs` (admin), `list_admin_jobs` (admin), `run_admin_job` (admin)

### OAuth 2.1 Discovery & Endpoints
Unauthenticated `POST /mcp` requests return `401 Unauthorized` with a `WWW-Authenticate: Bearer resource_metadata="..."` challenge so OAuth-only MCP connectors (such as **Gemini**) can connect automatically:

- `GET /.well-known/oauth-protected-resource` (RFC 9728)
- `GET /.well-known/oauth-authorization-server` (RFC 8414)
- `POST /oauth/register` (RFC 7591 Dynamic Client Registration)
- `GET/POST /oauth/authorize` (PKCE `S256`, plain-HTML consent screen; redirects to `/login` if signed out)
- `POST /oauth/token` (`authorization_code` and `refresh_token` rotation)
- `POST /oauth/revoke` (RFC 7009)

All MCP events (`initialize`, `tools/list`, `tools/call`, errors, and OAuth token events) are logged under target `mcp` in **Admin Panel → Logs**, and tool calls are recorded persistently in **Admin Panel → MCP Server → Recent MCP Activity**.

---

## 🔐 Generating an Admin Password Hash

```bash
# With Rust installed locally
cargo run --bin hash_password "my_secure_password"

# Or via Docker
docker run --rm dnewsholme/recipemanager:latest ./hash_password "my_secure_password"
```

Copy the output (e.g., `$2y$12$...`) and use it as `ADMIN_PASSWORD_HASH`.

---

## 🚀 Running Locally

**Environment Variables**:

| Variable | Required | Description |
| :--- | :--- | :--- |
| `ADMIN_EMAIL` | **Yes*** | Email address of the default admin account (*optional when OIDC is configured). |
| `ADMIN_PASSWORD_HASH` | **Yes*** | Bcrypt hash for admin login (*optional when OIDC is configured; defaults to password `"admin"` if `ADMIN_EMAIL` is set without a hash). |
| `SESSION_SECRET` | Recommended | Signs session cookies. Sessions reset on restart if omitted. |
| `GEMINI_API_KEY` | No | Enables AI photo/video/URL import via [Google AI Studio](https://aistudio.google.com/app/apikey). |
| `OIDC_ISSUER_URL` | No | OIDC base issuer URL (e.g., `https://id.example.com`). Fetches `/.well-known/openid-configuration` auto-discovery. |
| `OIDC_CLIENT_ID` | No | OIDC Client ID. |
| `OIDC_CLIENT_SECRET` | No | OIDC Client Secret. |
| `OIDC_REDIRECT_URI` | No | OIDC callback URL (defaults to `<app_base>/login/oidc/callback`). Back-channel logout webhook is available at `<app_base>/logout/oidc/backchannel` (and `/oidc/backchannel-logout`). |
| `OIDC_PROVIDER_NAME` | No | Display name on the login button (defaults to "OIDC"; e.g. "Pocket ID"). |
| `OIDC_ADMIN_GROUP` | No | OIDC group name whose members are granted administrator privileges in the app (also accepts `OIDC_ADMINS_GROUP`; defaults to `admins`). |
| `OIDC_AUTH_URL` | No | Manual authorization endpoint override. |
| `OIDC_TOKEN_URL` | No | Manual token endpoint override. |
| `OIDC_USERINFO_URL` | No | Manual userinfo endpoint override. |
| `OIDC_SCOPES` | No | Custom OIDC scopes requested (defaults to `openid email profile groups`). |
| `GOOGLE_CLIENT_ID` | No | Google OAuth 2.0 Client ID. |
| `GOOGLE_CLIENT_SECRET` | No | Google OAuth 2.0 Client Secret. |
| `GOOGLE_REDIRECT_URI` | No | OAuth callback URL (defaults to `<app_base>/login/google/callback`). |
| `APP_BASE` | No | Subpath prefix for reverse proxy setups (e.g., `/recipes`). |
| `RUST_LOG` | No | Logging filter string (defaults to `recipemanager=info,tower_http=info`). |

```bash
git clone https://github.com/dnewsholme/recipemanager.git
cd recipemanager

# Optional: Build the modern SPA frontend (prebuilt assets are also bundled)
cd frontend && npm install && npm run build && cd ..

# Launch server
export ADMIN_EMAIL='admin@example.com'
export ADMIN_PASSWORD_HASH='<your_generated_hash>'
export API_TOKEN='your_api_token_here'
export SESSION_SECRET='your_random_secret_string'
cargo run
```

Available at `http://localhost:3000` (Modern React SPA default UI) and `http://localhost:3000/app/`.

---

## 🐳 Docker

```bash
docker run -d \
  --name recipemanager \
  -p 3000:3000 \
  -e ADMIN_PASSWORD_HASH='<your_generated_hash>' \
  -e API_TOKEN='your_api_token_here' \
  -e SESSION_SECRET='your_random_secret_string' \
  -v /path/to/your/data:/app/data \
  dnewsholme/recipemanager:latest
```

### Data Directory (`/app/data`)
- `recipes.db` — SQLite database (WAL mode: users, recipes, cook logs, shares, households, meal plans, shopping lists, OAuth clients/tokens, MCP activity log).
- `uploads/` — Cover images, auto-generated `480px` WebP thumbnails, cached external images, and Combustion CSV files.
- `backups/` — Scheduled SQLite backups (default 24h interval, `0600` permissions, retention pruned).
- `recipes/` — (Legacy) Place old `.md` files here; they'll be auto-migrated on startup.

---