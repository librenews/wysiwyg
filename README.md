# `wysiwyg.md`

**Portable visual Markdown editor for MCP Apps (`SEP-1865`) + hosted Rails 8 & OAuth 2.1 reference workspace.**

`wysiwyg.md` enables AI agents and humans to create, inspect, and visually edit private UTF-8 Markdown documents directly inside MCP-compatible hosts, while keeping the visual editor and MCP UI bundle 100% portable and backend-neutral.

---

## Architecture & Strict Layer Separation

```mermaid
flowchart LR
  subgraph Host["MCP Host / Browser"]
    UI["@wysiwyg-md/editor\n(Milkdown Crepe + Source Mode)"]
    Adapter["@wysiwyg-md/mcp-adapter\n(ext-apps AppBridge)"]
    Proto["@wysiwyg-md/document-protocol\n(Schemas + Zero-eval Validators)"]
    UI --> Proto
    Adapter --> Proto
  end

  subgraph Artifacts["Single-File Static Artifacts"]
    McpHtml["apps/mcp-editor/dist/editor-v1.html\n(ui://wysiwyg/editor-v1.html)"]
    StandaloneHtml["apps/standalone/dist/index.html\n(Offline file:// Demo)"]
  end

  UI --> StandaloneHtml
  UI --> McpHtml
  Adapter --> McpHtml

  subgraph Backend["apps/rails (Reference Hosted Backend)"]
    Auth["Account Auth + Doorkeeper OAuth 2.1\n(PKCE S256, CIMD, RFC 9728/8414/8707/9207)"]
    McpSrv["Official Ruby mcp 1.13.0 (/mcp)\n(2026-07-28 & 2025-11-25 Streamable HTTP)"]
    DocSvc["DocumentService\n(Optimistic Revision Concurrency)"]
    PG[("PostgreSQL\nUUID + UTF-8 Markdown")]
    Auth --> McpSrv --> DocSvc --> PG
  end

  Adapter -- "Host-mediated tools/call\n(get_document, update_document)" --> McpSrv
  McpSrv -- "resources/read" --> McpHtml
```

### Monorepo Layout

| Path | Responsibility | Runtime Dependencies |
|---|---|---|
| `packages/document-protocol` | Versioned v1 TypeScript types, JSON Schemas (`Draft 2020-12`), zero-`eval` validators, and shared cross-language fixtures | Zero MCP/Rails dependencies |
| `packages/editor` | Reusable visual (`@milkdown/crepe` with `preserveSource: true`) + raw Markdown Source editor, fidelity preflight guard, autosave/conflict state machine, accessible toolbar & `<dialog>` confirmations | `@wysiwyg-md/document-protocol` only (`npm run verify:boundaries` blocks any MCP/Rails/OAuth import) |
| `packages/mcp-adapter` | Thin `@modelcontextprotocol/ext-apps` (`SEP-1865`) bridge mapping `DocumentAdapter` to `get_document` / `update_document`, theme/display-mode sync, resize, and teardown | `@wysiwyg-md/document-protocol`, `@modelcontextprotocol/ext-apps` |
| `apps/standalone` | Offline single-file HTML demo (`apps/standalone/dist/index.html`) runnable directly via `file://` without any server | `@wysiwyg-md/editor` |
| `apps/mcp-editor` | Single-file MCP Apps UI bundle (`apps/mcp-editor/dist/editor-v1.html`) served as `ui://wysiwyg/editor-v1.html` (`text/html;profile=mcp-app`) | `@wysiwyg-md/editor`, `@wysiwyg-md/mcp-adapter` |
| `apps/rails` | Reference multi-tenant Rails 8 + PostgreSQL web & MCP resource server with account verification, OAuth 2.1 + PKCE `S256`, SSRF-hardened CIMD, connected-client revocation UI, and all 7 CRUD MCP tools | Ruby `3.4.13`, PostgreSQL `>= 14` (no Node or Redis at runtime) |
| `examples/non-rails-integration` | Pure Node stdlib mock MCP server demonstrating serving `editor-v1.html` unchanged without Ruby or Rails | Node `>= 22` stdlib only |

---

## Local Development Quickstart

### Prerequisites

- **Ruby:** `3.4.13`
- **PostgreSQL:** `>= 14` (verified on PostgreSQL `17`)
- **Node.js & npm:** `>= 22` (used only at build/test time to compile the static HTML bundles and run Vitest/Playwright)

### 1. Build the Portable Editor Bundles

```bash
npm ci
./scripts/build-release.sh
```

This compiles and verifies:
- `apps/mcp-editor/dist/editor-v1.html` (MCP Apps single-file resource)
- `apps/standalone/dist/index.html` (offline browser demo — open directly in any browser)

### 2. Setup and Start the Rails Reference Server

```bash
cd apps/rails
bundle install
bin/rails db:prepare
APP_BASE_URL=http://127.0.0.1:3000 bin/rails server -b 127.0.0.1 -p 3000
```

Visit `http://127.0.0.1:3000` to create an account, inspect your MCP endpoint (`http://127.0.0.1:3000/mcp`), and manage connected OAuth clients.

---

## Using the Standalone & Non-Rails Portable Bundles

### Standalone Static HTML (Zero Ruby, Zero Node, Zero Server)

Open `apps/standalone/dist/index.html` directly over `file://` (or serve from any static file host). It runs the exact `@wysiwyg-md/editor` package backed by `InMemoryDocumentAdapter`, including sample documents for testing visual editing, untouched Markdown preservation, conflict simulation, and Source-Only safeguards for front matter / raw HTML / external images.

### Non-Rails MCP Server Integration

Any MCP server in Python, Go, Node, or Rust can serve `apps/mcp-editor/dist/editor-v1.html` as `ui://wysiwyg/editor-v1.html` (`text/html;profile=mcp-app`) and implement the v1 tool schemas in [`docs/document-protocol-v1.md`](./docs/document-protocol-v1.md). Run the zero-Rails reference server locally with:

```bash
node examples/non-rails-integration/mock-mcp-server.mjs
```

---

## Connecting an MCP Host & Sample Prompts

1. Register an account at `https://<your-domain>/registration/new` and click the single-use email verification link.
2. Add the remote Streamable HTTP MCP server URL in your MCP host:
   ```text
   https://<your-domain>/mcp
   ```
3. Your MCP host discovers `/.well-known/oauth-protected-resource/mcp` (RFC 9728) and `/.well-known/oauth-authorization-server` (RFC 8414), registers via **Client ID Metadata Document (CIMD)** (or pre-registered client ID / optional legacy DCR), and opens the browser consent screen using OAuth 2.1 + PKCE (`S256`).
4. Approve access (`documents:read` and optionally `documents:write`). You can revoke any client immediately at `https://<your-domain>/account/connections`.

### Sample Prompts

- *"Create a new Markdown document titled 'Q3 Product RFC' with sections for Context, Proposal, and Open Questions, then open it in the visual editor."*
- *"List my recent Markdown documents."*
- *"Read my 'Q3 Product RFC' document, add a GFM comparison table under Proposal, and save the update."* *(If the document is already open in a widget, click **Refresh** in the editor toolbar or ask the agent to call `open_document` again.)*
- *"Rename 'Q3 Product RFC' to 'Q3 Product RFC (Approved)'."*

---

## Configuration Reference (`.env.example`)

| Variable | Default | Description |
|---|---|---|
| `APP_BASE_URL` | *(Required in prod)* | Canonical HTTPS origin without trailing slash (e.g. `https://wysiwyg.example.com`). Governs OAuth issuer, RFC 9728 PRM, and RFC 8707 `/mcp` resource audience binding. |
| `SECRET_KEY_BASE` | *(Required in prod)* | 64-byte hex Rails secret (`ruby -rsecurerandom -e 'puts SecureRandom.hex(64)'`). |
| `DATABASE_URL` | local socket | PostgreSQL connection URL (`postgres://user:pass@host:5432/dbname`). |
| `FORCE_SSL` | `true` in prod | Enforces HTTPS redirects, HSTS, and `Secure` session cookies behind TLS reverse proxies. |
| `MCP_EDITOR_BUNDLE_PATH` | `apps/mcp-editor/dist/editor-v1.html` | Path to compiled single-file MCP editor HTML (`/app/ui/editor-v1.html` in Docker). |
| `ALLOW_CIMD` | `true` | Enables SSRF-hardened HTTPS Client ID Metadata Document resolution (`2026-07-28` MCP OAuth). |
| `ALLOW_LEGACY_DCR` | `true` | Enables rate-limited `POST /oauth/register` for legacy MCP clients without CIMD support. |
| `REQUIRE_VERIFIED_EMAIL_FOR_OAUTH` | `true` | Requires verified account email before `/oauth/authorize` grants OAuth client tokens. |
| `MCP_ALLOWED_CORS_ORIGINS` | `""` (deny all) | Comma-separated browser origins allowed to call `/mcp` cross-origin. Leave empty unless serving a browser-direct MCP host. |
| `MAX_MARKDOWN_BYTES` | `262144` (256 KiB) | Maximum UTF-8 byte length per document. |
| `MAX_TITLE_CHARS` | `200` | Maximum character length of trimmed document titles. |
| `MAX_MCP_REQUEST_BYTES` | `1048576` (1 MiB) | Maximum HTTP request payload accepted on `/mcp`. |
| `MAILER_FROM_ADDRESS` / `SMTP_*` | `noreply@wysiwyg.md` | Outbound transactional email settings for verification and password reset links. |

---

## Production Deployment, TLS & PostgreSQL Backups

### Multi-Stage Docker & Docker Compose

The root [`Dockerfile`](./Dockerfile) compiles the static single-file HTML bundles in `node:22-bookworm-slim`, compiles Ruby gems in an isolated builder stage, and produces a minimal `ruby:3.4.13-slim-bookworm` runtime image running as non-root UID `1000` with **zero Node.js, zero compilers, and zero Redis**.

```bash
cp .env.example .env
# Populate APP_BASE_URL, SECRET_KEY_BASE, POSTGRES_PASSWORD, and SMTP_* in .env
docker compose up -d --build
SMOKE_BASE_URL=https://wysiwyg.example.com ./scripts/smoke-test.sh
```

### Reverse-Proxy & TLS Notes

- Terminate TLS 1.2+ at your reverse proxy / load balancer (Caddy, Nginx, Cloudflare, AWS ALB, Fly.io, Railway) and forward `Host` and `X-Forwarded-Proto: https`.
- Ensure `APP_BASE_URL` exactly matches the public `https://` scheme and host seen by MCP clients so RFC 9728 Protected Resource Metadata (`resource: "${APP_BASE_URL}/mcp"`) and RFC 8707 token audience validation match byte-for-byte.

### PostgreSQL Backup, Restore & Retention

All persistent state lives in PostgreSQL (`users`, `sessions`, `account_tokens`, `oauth_applications`, `oauth_access_grants`, `oauth_access_tokens`, `documents`).

- **Backup:**
  ```bash
  pg_dump --format=custom --no-owner --no-privileges --file=wysiwyg-$(date -u +%Y%m%dT%H%M%SZ).dump "$DATABASE_URL"
  ```
- **Restore into a clean database:**
  ```bash
  pg_restore --no-owner --no-privileges --dbname="$RESTORE_DATABASE_URL" wysiwyg-YYYYMMDDTHHMMSSZ.dump
  ```
- **Automated Backup/Restore Drill:** Run `./scripts/backup-restore-drill.sh` to execute a full migration -> UTF-8 multi-revision seed -> `pg_dump` -> clean DB `pg_restore` -> byte-level verification drill.
- **Retention & Cleanup:** `delete_document` performs immediate permanent row deletion (`DELETE FROM documents`). Account deletion cascades via PostgreSQL foreign keys across documents, sessions, account tokens, and OAuth grants/tokens. Recommended backup retention for production operators is 14–30 daily encrypted snapshots.

---

## Verification & Testing Commands

```bash
# 1. TypeScript composite typecheck, Vitest unit/fidelity/state-machine tests, and boundary checks
npm run typecheck
npm test
npm run verify:boundaries

# 2. Deterministic single-file HTML bundle build & external downstream consumption check
./scripts/build-release.sh
node --test examples/non-rails-integration/custom-adapter-example.mjs

# 3. Rails Minitest suite (domain, SSRF/CIMD, account auth, OAuth 2.1, dual-era MCP CRUD, security hardening)
ruby apps/rails/bin/rails test

# 4. Ruby dependency vulnerability audit
bundle exec --gemfile=apps/rails/Gemfile bundler-audit check apps/rails

# 5. PostgreSQL pg_dump / pg_restore verification drill & live HTTP smoke test
./scripts/backup-restore-drill.sh
./scripts/smoke-test.sh

# 6. Full Playwright Chromium E2E suite (offline standalone file://, Rails + OAuth + sandboxed MCP UI, non-Rails mock server)
npx playwright test
```

---

## Documentation Index & Known Limitations

- [`docs/document-protocol-v1.md`](./docs/document-protocol-v1.md) — Portable v1 JSON schemas, tool contracts, optimistic concurrency rules, and non-Rails server walkthrough
- [`docs/downstream-integration.md`](./docs/downstream-integration.md) — Consuming `@wysiwyg-md/*` from an independent repository, custom MCP tool mapping, reusable adapter conformance suite, adjacent-checkout development, and SemVer release policy
- [`docs/oauth.md`](./docs/oauth.md) — OAuth 2.1 Authorization Code + PKCE `S256`, RFC 9728/8414/8707/9207, CIMD, and account verification
- [`docs/security.md`](./docs/security.md) — Sandbox/CSP model, XSS & tracking-pixel defenses, SSRF protections, rate limits, and log redaction
- [`docs/host-compatibility.md`](./docs/host-compatibility.md) — Tested vs. unverified MCP hosts and capability fallbacks
- [`docs/decisions.md`](./docs/decisions.md) — Pinned versions, Architecture Decision Records (ADR-001 through ADR-007), and phase gate verification logs
- [`CONTRIBUTING.md`](./CONTRIBUTING.md) — Feature scope freeze policy and upstream bug-fix workflow
- [`CHANGELOG.md`](./CHANGELOG.md) — Release history (`v0.1.0`)
- [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md) — Open-source license inventory

### Known MVP Limitations

1. **Single-User Optimistic Concurrency (No Real-Time CRDT Co-Editing):** Concurrent edits across sessions use `expected_revision` checks (`conflict` banner + preserved local draft + explicit reload) rather than character-level real-time Operational Transform or CRDT merging.
2. **Explicit Refresh for External Agent Edits:** When an agent updates a document via `update_document` while an editor widget is already open, the open widget does not poll or open background WebSockets; clicking **Refresh** (with dirty-draft confirmation) or calling `open_document` loads the new revision.
3. **Source-Only Safeguard for Non-Standard Markdown & External Images:** Documents containing YAML/TOML front matter, raw HTML tags, MDX/custom directives, or image embeds (`![alt](url)`) open in raw Markdown Source Mode so bytes are never silently stripped and external tracking images are never automatically fetched.
4. **External Commercial Host Verification:** Automated E2E verification covers the official Ruby `MCP::Client::HTTP` (`2026-07-28` and `2025-11-25`) and `@modelcontextprotocol/ext-apps` `AppBridge` inside Chromium `<iframe sandbox="allow-scripts">` under strict `default-src 'none'` CSP. Live interactive sessions against external SaaS hosts (Claude.ai, ChatGPT web, Claude Desktop, VS Code) require public HTTPS deployment and third-party accounts and are documented honestly as **Unverified** in [`docs/host-compatibility.md`](./docs/host-compatibility.md).
