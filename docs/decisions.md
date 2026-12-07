# Architectural & Technical Decisions (`wysiwyg.md` MVP)

## Pinned Runtime & Library Versions (Verified in Phase 0)

| Component | Pinned Version | Notes |
|---|---|---|
| Ruby | `3.4.13` | `.ruby-version` pinned |
| Rails | `8.1.4.1` | Hosted web account shell, Active Record + PostgreSQL |
| PostgreSQL | `17.x` (compatible `>= 14`) | `pg` gem `1.7.1`, UUID primary keys |
| Official Ruby MCP SDK | `mcp` `1.13.0` | Native `MCP::Apps` (SEP-1865), `MCP::Server::OAuth` (2026-07-28), `StreamableHTTPTransport` |
| OAuth Provider | `doorkeeper` `5.9.10` | PKCE S256, SHA-256 hashed secrets, refresh rotation, custom `resource` binding |
| Node (build/test only) | `>= 22` (verified on `26.13.1`) | Not required at runtime in production container or third-party MCP servers |
| TypeScript | `5.9.3` | Composite workspace builds (`strict: true`) |
| MCP Apps UI SDK | `@modelcontextprotocol/ext-apps` `2.0.4` | `App` + `AppBridge` (`allowUnsafeEval: false` jitless Zod) |
| Visual Markdown Engine | `@milkdown/crepe` `7.24.0` + `@milkdown/kit` `7.24.0` | `CrepeBuilder` with `preserveSource: true` |
| Bundler | `vite` `8.4.1` + `vite-plugin-singlefile` `2.3.4` | Produces single self-contained HTML artifact |
| Test Suites | Minitest, `vitest` `5.1.2`, `@playwright/test` `1.65.2` | Protocol, unit, fixture equivalence, and browser E2E |

---

## Decision Log

### ADR-001: Dual-Era Stateless MCP Streamable HTTP (`2026-07-28` + `2025-11-25`)
- **Context:** The official `mcp` Ruby gem (`1.13.0`) supports both the stateless modern lifecycle (`2026-07-28`, SEP-2575 `server/discover` + per-request `_meta` envelope) and the stateless handshake lifecycle (`2025-11-25` and earlier via `initialize`). Pinning `Configuration#protocol_version` in `mcp` `1.13.0` restricts only the legacy handshake and explicitly raises if set to `"2026-07-28"`.
- **Decision:** Run `MCP::Server::Transports::StreamableHTTPTransport` with `stateless: true`, `enable_json_response: true`, `serve_subscriptions_listen: false`, and leave `protocol_version` unpinned so the server transparently negotiates `"2026-07-28"` with modern hosts and `"2025-11-25"` (or earlier supported versions) with handshake hosts.
- **Verification:** Verified both `mode: :modern` (`2026-07-28`) and `protocol_version: "2025-11-25"` in `scripts/phase0-spike/run_protocol_spike.rb` (36 assertions passing).

### ADR-002: Zero-`eval` Runtime Schema Validation for Strict MCP App CSP
- **Context:** MCP Apps hosts render `ui://` HTML documents inside sandboxed iframes with strict CSP (`default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'`), forbidding `'unsafe-eval'`. JSON Schema compilers such as `ajv` use `new Function()` at runtime unless precompiled, which throws `EvalError` under strict CSP.
- **Decision:** Publish canonical Draft 2020-12 JSON Schemas in `packages/document-protocol/schemas/`, implement deterministic zero-`eval` TypeScript validators in `packages/document-protocol/src/validate.ts`, and verify 100% equivalence against `ajv` in `packages/document-protocol/test/protocol.test.ts`. Keep `@modelcontextprotocol/ext-apps` on its default `allowUnsafeEval: false` (jitless Zod).
- **Verification:** Verified zero CSP violations and zero page errors in Chromium `<iframe sandbox="allow-scripts">` (`tests/e2e/phase0-spike.spec.ts`).

### ADR-003: Explicit `Encoding::UTF_8` When Serving Bundled Single-File HTML
- **Context:** Phase 0 testing revealed that when Ruby executes in an environment without `LANG`/`LC_ALL` set to UTF-8 (common in minimal containers or subprocesses), `Encoding.default_external` defaults to `US-ASCII`. Calling `File.read` without an explicit encoding causes `JSON.generate` inside `MCP::Server` (`resources/read`) to fail with an internal encoding error on Unicode characters inside the bundled JS/CSS.
- **Decision:** Always read the compiled editor HTML bundle with `File.read(path, encoding: Encoding::UTF_8)` and set `LANG=C.UTF-8` in the runtime `Dockerfile`.

### ADR-004: Milkdown Crepe Feature Selection & Markdown Fidelity Safeguards
- **Context:** Untouched documents must preserve exact original bytes, and unsupported Markdown constructs (YAML/TOML front matter, raw HTML tags, MDX/custom directives, or external image embeds that would trigger automatic network fetches) must never be silently stripped or cause external requests.
- **Decision:**
  1. Construct the visual editor via `CrepeBuilder` (`@milkdown/crepe/builder`) with `preserveSource: true` and explicitly register only `cursor`, `listItem`, `linkTooltip`, `placeholder`, `toolbar`, `codeMirror`, and `table`. Exclude `imageBlock`, `latex`, and `ai`, and override `uploadConfig` to a no-op uploader.
  2. Run a preflight AST/source inspection (`remark-parse` + `remark-gfm`) before mounting visual mode. When unsupported constructs (front matter, raw HTML, custom directives/MDX, or image nodes) are present, preserve exact source bytes and open in Source Mode with a clear banner explaining why Visual Mode is disabled for that document until the unsupported syntax is removed or edited as raw Markdown.
  3. Ignore initial editor mount state when tracking dirty status; only human edits mark the state machine dirty or normalize modified blocks.

### ADR-005: OAuth 2.1, PKCE S256, Resource Binding (RFC 8707), and Client Registration (CIMD + Pre-Registration + Legacy DCR)
- **Context:** The July 2026 MCP authorization specification (`2026-07-28`) requires OAuth 2.1 Authorization Code + PKCE (`S256`), RFC 9728 Protected Resource Metadata (`/.well-known/oauth-protected-resource/mcp`), RFC 8414 Authorization Server Metadata (`/.well-known/oauth-authorization-server`), RFC 8707 `resource` binding to the canonical `/mcp` URL, and prefers Client ID Metadata Documents (CIMD) while deprecating Dynamic Client Registration (DCR).
- **Decision:**
  - Use Doorkeeper `5.9.10` for core OAuth 2.1 grants/tokens with `grant_flows %w[authorization_code]`, `use_refresh_token`, `force_pkce` (`S256` only), SHA-256 hashed token/application secrets, and `resource` column binding on `oauth_access_grants` and `oauth_access_tokens`.
  - Publish RFC 9728 Protected Resource Metadata using `MCP::Server::OAuth::ProtectedResourceMetadataMiddleware` and enforce bearer verification via a custom `MCP::Server::OAuth::TokenVerifier` checking revocation, expiry, user existence, and exact canonical `resource` match.
  - Enforce `documents:read` for read/UI resource calls and `documents:write` for mutating calls, with explicit deletion warning on the consent screen.
  - Support three client registration mechanisms:
    1. **CIMD (`client_id_metadata_document_supported: true`)**: SSRF-hardened HTTPS fetcher (HTTPS-only, DNS resolution check rejecting loopback/private/link-local/CGNAT IPs, no redirects, 3s connect/read timeout, 32 KiB max payload, exact `client_id` match and `redirect_uris` validation) that materializes/updates a non-confidential Doorkeeper application record keyed by the CIMD URL.
    2. **Pre-registered OAuth applications**: Operator or user-managed client registrations.
    3. **Legacy DCR (`POST /oauth/register`)**: Rate-limited public client registration endpoint enabled by configuration for hosts that have not yet migrated to CIMD, explicitly documented as deprecated.

### ADR-006: Native `<dialog>` Confirmation Controls Inside `<iframe sandbox="allow-scripts">`
- **Context:** MCP Apps hosts render `ui://` widgets inside `<iframe sandbox="allow-scripts">` without `allow-forms`. Phase 3 Chromium E2E testing revealed that `<form method="dialog">` button submissions are blocked by the HTML iframe sandbox form-browsing-context flag when `allow-forms` is omitted.
- **Decision:** Render `<button type="button">` actions inside `<dialog>` that invoke `HTMLDialogElement.prototype.close(choice)` directly while preserving native `Escape` dismissal (`returnValue === ""`), ensuring modal confirmation dialogs operate reliably inside `<iframe sandbox="allow-scripts">` without requiring `allow-forms`.

### ADR-007: Independently Consumable Lockstep TypeScript Packages, Headless Subpath Export, and Configurable MCP Tool Mapping
- **Context:** Independent downstream applications (such as separate Rails 8 or non-Ruby repositories with their own authentication, persistence, and MCP tool naming conventions) need to consume `@wysiwyg-md/document-protocol`, `@wysiwyg-md/editor`, and `@wysiwyg-md/mcp-adapter` via npm packages or adjacent `file:` checkouts without taking any dependency on `apps/rails`, and need to run adapter conformance tests in both bundled browser builds and unbundled Node ESM test runners.
- **Decision:**
  1. Emit compiled ES2023 ESM `.js`, `.d.ts`, `.d.ts.map`, and `.js.map` outputs in `packages/{document-protocol,editor,mcp-adapter}/dist` under lockstep SemVer (`0.1.0`) with explicit `exports` maps.
  2. Expose `@wysiwyg-md/editor/headless` (`EditorStateMachine`, `InMemoryDocumentAdapter`, `inspectMarkdownCompatibility`) free of DOM/CSS imports so native Node ESM test runners (`node --test`) never fail on `.css` extensions, while setting `"sideEffects": ["**/*.css"]` on `@wysiwyg-md/editor` so downstream bundlers preserve Milkdown Crepe theme CSS.
  3. Ship `@wysiwyg-md/document-protocol/conformance` (`runDocumentAdapterConformanceSuite`, `registerDocumentAdapterConformanceTests`) and configurable tool/argument/context/result/error mapping hooks in `@wysiwyg-md/mcp-adapter` (`McpDocumentAdapterOptions` and `McpEditorBridgeOptions`), enforcing `validateMarkdownDocument` and expected-ID verification on all custom extractors.

---

## Phase 0 Gate Verification Summary

- **Changed/Created Files:**
  - `package.json`, `package-lock.json`, `tsconfig.base.json`, `vitest.config.ts`, `playwright.config.ts`, `.gitignore`, `.ruby-version`, `LICENSE`
  - `scripts/verify-boundaries.mjs`
  - `scripts/phase0-spike/ui/{index.html,main.ts,vite.config.ts}`, `scripts/phase0-spike/host-harness.ts`
  - `scripts/phase0-spike/spike_server.rb`, `scripts/phase0-spike/run_protocol_spike.rb`
  - `tests/e2e/phase0-spike.spec.ts`
  - `packages/document-protocol/{package.json,tsconfig.json,schemas/*,fixtures/*,src/*,test/protocol.test.ts}`
- **Commands Run & Actual Results:**
  - `npx vite build --config scripts/phase0-spike/ui/vite.config.ts` -> **PASS** (`scripts/phase0-spike/dist/index.html`, 2,872.20 kB single-file bundle, 0 external assets)
  - `ruby scripts/phase0-spike/run_protocol_spike.rb` -> **PASS** (`4 runs, 36 assertions, 0 failures, 0 errors`)
  - `npx playwright test tests/e2e/phase0-spike.spec.ts` -> **PASS** (`1 passed` — Chromium `<iframe sandbox="allow-scripts">` + `@modelcontextprotocol/ext-apps` `AppBridge` + OAuth PKCE S256 + Crepe visual save + untouched byte fidelity + dark theme + resize + clipboard fallback + teardown)
  - `npm test && npm run verify:boundaries` -> **PASS** (`8 passed`, boundaries verified)
- **Known Limitations / Unverified Items at Phase 0:**
  - Live interactive testing against external proprietary SaaS MCP Apps hosts (Claude.ai, ChatGPT web, remote cloud OAuth clients) cannot be executed inside this local offline/loopback build environment without operator-deployed public HTTPS DNS and third-party user accounts. Recorded as **Unverified** in `docs/host-compatibility.md`.

---

## Phase 1 Gate Verification Summary

- **Changed/Created Files:**
  - `packages/editor/src/{fidelity.ts,state-machine.ts,in-memory-adapter.ts,crepe-surface.ts,editor-widget.ts,styles.ts,index.ts}`
  - `packages/editor/test/{fidelity.test.ts,state-machine.test.ts,crepe-roundtrip.test.ts}`
  - `packages/mcp-adapter/src/index.ts`, `packages/mcp-adapter/test/mcp-adapter.test.ts`
  - `apps/standalone/{index.html,vite.config.ts,src/main.ts}` -> builds `apps/standalone/dist/index.html` (2,690.93 kB single-file static demo)
  - `apps/mcp-editor/{index.html,vite.config.ts,src/main.ts}` -> builds `apps/mcp-editor/dist/editor-v1.html` (2,923.13 kB single-file MCP UI bundle)
  - `examples/non-rails-integration/{mock-mcp-server.mjs,README.md}`
  - `tests/e2e/phase1-standalone.spec.ts`
  - `docs/{document-protocol-v1.md,security.md,oauth.md}`
- **Technical Notes Caught & Resolved in Phase 1:**
  - Added `.wmd-shell [hidden]:not([hidden="until-found"]) { display: none !important; }` so author flex button rules never override HTML `hidden`.
  - Added `.wmd-tabpanel[hidden="until-found"] { pointer-events: none; }` so inactive tab panels sharing `grid-area: 1 / 1` remain searchable by browser find-in-page without intercepting pointer clicks on the active visual editor.
  - Preserved CRLF (`\r\n`) vs LF (`\n`) line-ending conventions across `<textarea>` round-trips in Source Mode (`detectLineEndingStyle` / `applyLineEndingStyle`).
- **Commands Run & Actual Results:**
  - `npm run typecheck` -> **PASS** (0 errors across all 5 TypeScript workspaces)
  - `npm run build` -> **PASS** (`apps/mcp-editor/dist/editor-v1.html` and `apps/standalone/dist/index.html` compiled)
  - `npm run verify:boundaries` -> **PASS** (zero Rails/OAuth/MCP imports in `@wysiwyg-md/editor` or `apps/standalone`; zero external `<script src>`, stylesheet links, or CDN/font URLs in `editor-v1.html`)
  - `npm test` -> **PASS** (`5 passed` test files, `25 passed` tests)
  - `npx playwright test tests/e2e/phase1-standalone.spec.ts` -> **PASS** (`1 passed` offline over `file://` with 0 external HTTP requests and 0 page errors)

---

## Phase 2 Gate Verification Summary

- **Changed/Created Files:**
  - `apps/rails/config/{application.rb,database.yml,routes.rb}` and `apps/rails/config/environments/production.rb`
  - `apps/rails/config/initializers/{wysiwyg_config.rb,filter_parameter_logging.rb,content_security_policy.rb,doorkeeper.rb,rack_attack.rb}`
  - `apps/rails/lib/wysiwyg_protected_resource_middleware.rb`
  - `apps/rails/db/migrate/{20261207000100_enable_pgcrypto.rb,20261207000200_create_users_sessions_and_account_tokens.rb,20261207000300_create_doorkeeper_tables.rb,20261207000400_create_documents.rb}` and `apps/rails/db/schema.rb`
  - `apps/rails/app/models/{current.rb,user.rb,session.rb,account_token.rb,document.rb}`
  - `apps/rails/app/services/{document_service.rb,oauth/cimd_resolver.rb,oauth/token_verifier.rb,mcp/server_factory.rb,mcp/rack_endpoint.rb}`
  - `apps/rails/app/controllers/**/*` and accessible ERB templates in `apps/rails/app/views/**/*` + `apps/rails/app/assets/stylesheets/application.css`
  - `apps/rails/test/services/{document_service_test.rb,cimd_resolver_test.rb}`
  - `apps/rails/test/integration/{account_flows_test.rb,oauth_and_resource_protection_test.rb}`
- **Technical Notes Caught & Resolved in Phase 2:**
  - Omitted Doorkeeper's `previous_refresh_token` column on `oauth_access_tokens` so refresh token requests execute atomic row-locked immediate revocation (`refresh_token.with_lock { refresh_token.revoke; create_access_token }`), enforcing strict single-use refresh token rotation for public OAuth 2.1 clients.
  - Hardened `Oauth::CimdResolver` so URL scheme, literal private-host checks, and DNS resolution IP-range validation run unconditionally before any HTTP fetch (including test fetchers).
  - Stabilized per-request CSP script nonces in `request.env["wysiwyg.csp_nonce"]` so session rotation during sign-in/sign-out never desynchronizes inline script nonces.
- **Commands Run & Actual Results:**
  - `ruby apps/rails/bin/rails db:migrate:reset` & `db:test:prepare` -> **PASS** (PostgreSQL `wysiwyg_md_development` and `wysiwyg_md_test` migrated with `pgcrypto`, UUID PKs, functional email index, and `CHECK` constraints)
  - `ruby apps/rails/bin/rails test` -> **PASS** (`21 runs, 310 assertions, 0 failures, 0 errors, 0 skips`, including shared cross-language fixture verification against `packages/document-protocol/fixtures/v1-fixtures.json`)

---

## Phase 3 Gate Verification Summary

- **Changed/Created Files:**
  - `apps/rails/app/services/mcp/server_factory.rb` (qualified `Mcp::ServerFactory.with_scoped_service` inside `MCP::Server#define_tool` subclass blocks)
  - `apps/rails/app/controllers/oauth/authorizations_controller.rb` (applied accessible `layout "application"` to OAuth consent screen)
  - `apps/rails/app/views/{registrations/new.html.erb,sessions/new.html.erb,password_resets/edit.html.erb}` (exact `<label for>` association with password inputs)
  - `packages/editor/src/editor-widget.ts` (`HTMLDialogElement#close(returnValue)` buttons working inside `<iframe sandbox="allow-scripts">` without `allow-forms`)
  - `apps/rails/test/integration/mcp_crud_protocol_test.rb`
  - `tests/e2e/helpers/{mcp-host-harness.ts,boot_rails_e2e.rb}`
  - `tests/e2e/phase3-mcp-integration.spec.ts`
- **Technical Notes Caught & Resolved in Phase 3:**
  - Fixed `NoMethodError` inside `MCP::Server#define_tool` blocks (where `self` is an anonymous `MCP::Tool` subclass) by qualifying `Mcp::ServerFactory.with_scoped_service`.
  - Discovered and resolved `<form method="dialog">` blocking inside `<iframe sandbox="allow-scripts">` (recorded in ADR-006).
  - Verified rapid typing while `update_document` is artificially delayed in flight (`350ms`) retains every keystroke and settles via debounced follow-up autosave without data loss.
- **Commands Run & Actual Results:**
  - `ruby apps/rails/bin/rails test` -> **PASS** (`23 runs, 398 assertions, 0 failures, 0 errors, 0 skips` across both `2026-07-28` modern and `2025-11-25` handshake modes via official `MCP::Client::HTTP` + `MCP::Client::OAuth::Provider`)
  - `npm run build && npm run typecheck && npm run verify:boundaries && npm test` -> **PASS** (`25 passed` Vitest tests, 0 type errors, architecture boundaries clean)
  - `npx playwright test tests/e2e/phase3-mcp-integration.spec.ts` -> **PASS** (`2 passed` — Scenario A full Rails 8 + OAuth 2.1 + sandboxed `editor-v1.html` under strict `default-src 'none'` CSP; Scenario B identical unmodified `editor-v1.html` against pure-Node non-Rails `examples/non-rails-integration/mock-mcp-server.mjs`)

---

## Phase 4 & Release Gate (`v0.1.0`) Verification Summary

- **Changed/Created Files:**
  - `apps/rails/app/controllers/health_controller.rb` (`/healthz` reporting `{ "status": "ok", "database": "ok" }`)
  - `apps/rails/test/integration/security_hardening_test.rb` (CSP & defensive headers, CORS default-deny + explicit allowlist scoping, `413` oversized `/mcp` body enforcement, `Rack::Attack` `429` + `Retry-After` rate limiting, and log parameter redaction of credentials, tokens, and Markdown bodies)
  - `Dockerfile` (3-stage build: `node:22-bookworm-slim` UI builder -> `ruby:3.4.13-slim-bookworm` gem builder -> minimal `ruby:3.4.13-slim-bookworm` non-root UID `1000` runtime with `LANG=C.UTF-8`, zero Node.js, zero compilers, and zero Redis), `.dockerignore`, `apps/rails/bin/docker-entrypoint`, `docker-compose.yml`, `.env.example`
  - `scripts/{build-release.sh,backup-restore-drill.sh,smoke-test.sh}`
  - `.github/workflows/ci.yml`
  - `THIRD_PARTY_NOTICES.md`, `README.md`
- **Commands Run & Actual Results:**
  - `./scripts/build-release.sh` -> **PASS** (byte-reproducible single-file builds verified across consecutive runs: `editor-v1.html` SHA-256 `65b5733d65c96ff62e5aec45038b983018e888333fa038ea0e327dfb5ff19d80`, `standalone/dist/index.html` SHA-256 `390d73a3217fbb9e79ced2035a228d7163ebc5605e6ce45dd9c65fb95960c21e`; `verify:boundaries` clean)
  - `npm test` -> **PASS** (`5 passed` files, `25 passed` tests)
  - `ruby apps/rails/bin/rails test` -> **PASS** (`29 runs, 461 assertions, 0 failures, 0 errors, 0 skips`)
  - `bundle exec --gemfile=apps/rails/Gemfile bundler-audit check apps/rails` -> **PASS** (`No vulnerabilities found`)
  - `./scripts/backup-restore-drill.sh` -> **PASS** (`BACKUP_RESTORE_DRILL_OK` — PostgreSQL 17 `pg_dump` -> clean database `pg_restore` verified exact UTF-8 Markdown byte & revision preservation)
  - `./scripts/smoke-test.sh` -> **PASS** (`SMOKE_TEST_OK` — `/healthz`, RFC 9728 PRM, RFC 8414 AS metadata, and `/mcp` `401` `WWW-Authenticate` verified over HTTP)
  - `docker compose --env-file .env.example config -q` -> **PASS** (Compose specification validated; note: local Docker Desktop daemon socket was not running during verification, so live container image execution `docker build` is unverified locally and configured to run on Linux CI)
  - `npx playwright test` -> **PASS** (`4 passed` across all Chromium E2E suites)
- **Known Limitations & Unverified External Targets at Release Gate:**
  - Live interactive sessions against external proprietary SaaS MCP Apps hosts (Claude.ai, ChatGPT web, Claude Desktop, VS Code Copilot) require public HTTPS DNS deployment and third-party accounts and remain documented as **Unverified** in `docs/host-compatibility.md`.
  - Local `docker build` image execution was not run because the local Docker Desktop daemon was stopped (`docker.sock` unavailable); `docker compose config` syntax validation and `.github/workflows/ci.yml` Linux build steps are in place.

---

## Phase 4.1 Gate Verification Summary (Downstream Integration Readiness & `v0.1.0` Scope Freeze)

- **Changed/Created Files:**
  - `tsconfig.base.json`, `package.json`, `package-lock.json`
  - `packages/document-protocol/{package.json,README.md,src/conformance.ts}` (`@wysiwyg-md/document-protocol@0.1.0` + `./conformance` reusable adapter conformance suite)
  - `packages/editor/{package.json,README.md,src/headless.ts,src/in-memory-adapter.ts,test/conformance.test.ts}` (`@wysiwyg-md/editor@0.1.0` + `./headless` Node ESM subpath + `"sideEffects": ["**/*.css"]`)
  - `packages/mcp-adapter/{package.json,README.md,src/index.ts,test/mcp-adapter.test.ts}` (`@wysiwyg-md/mcp-adapter@0.1.0` configurable tool/argument/context/result/error mapping)
  - `apps/mcp-editor/src/main.ts` (`window.__WYSIWYG_MD_MCP_CONFIG__` runtime configuration support)
  - `examples/non-rails-integration/{mock-mcp-server.mjs,custom-adapter-example.mjs,README.md}`
  - `scripts/{verify-boundaries.mjs,verify-downstream-consumption.mjs,build-release.sh}` and `.github/workflows/ci.yml`
  - `docs/downstream-integration.md`, `CONTRIBUTING.md`, `CHANGELOG.md`, `README.md`, `docs/document-protocol-v1.md`
- **Commands Run & Actual Results:**
  - `./scripts/build-release.sh` -> **PASS** (`tsc -b`, single-file MCP & standalone bundles, `verify:boundaries`, and `verify:downstream` external adjacent-checkout `NodeNext` typecheck + native Node ESM 8/8 conformance + Vite UI bundle verification)
  - `npm test` -> **PASS** (`6 passed` files, `42 passed` tests)
  - `node --test examples/non-rails-integration/custom-adapter-example.mjs` -> **PASS** (`8/8` conformance tests passing against non-Rails HTTP MCP server with custom downstream tool names and schemas)
  - `ruby apps/rails/bin/rails test` -> **PASS** (`29 runs, 461 assertions, 0 failures, 0 errors, 0 skips`)
  - `npx playwright test` -> **PASS** (`4 passed` across all Chromium E2E suites)
- **Feature Scope Freeze:**
  - Initial MVP + Phase 4.1 feature scope frozen at tag `v0.1.0`. Future upstream changes restricted to bug fixes, security updates, and general-purpose integration improvements per `CONTRIBUTING.md`.





