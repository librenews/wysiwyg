# Changelog

All notable changes to `wysiwyg.md` are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and all publishable `@wysiwyg-md/*` packages adhere to lockstep [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-07

Initial MVP release and Phase 4.1 downstream integration readiness freeze.

### Added

- **`@wysiwyg-md/document-protocol` (`0.1.0`):**
  - Canonical v1 TypeScript interfaces (`MarkdownDocument`, `DocumentSummary`, `DocumentAdapter`, `SaveDocumentInput`, `DocumentErrorCode`), Draft 2020-12 JSON Schemas, and shared cross-language test fixtures (`v1-fixtures.json`).
  - Zero-`eval` runtime validators compatible with strict MCP Apps `default-src 'none'` Content Security Policy (verified for equivalence against `ajv`).
  - Reusable framework-agnostic `DocumentAdapter` conformance test suite (`@wysiwyg-md/document-protocol/conformance`).
- **`@wysiwyg-md/editor` (`0.1.0`):**
  - Backend-neutral visual Markdown editor built on `@milkdown/crepe` (`CrepeBuilder` with `preserveSource: true`) and raw Markdown Source Mode, preserving untouched Markdown bytes and CRLF/LF line endings.
  - AST preflight compatibility guard (`inspectMarkdownCompatibility`) routing YAML/TOML front matter, raw HTML, custom directives/MDX, and image embeds to Source Mode with zero silent data loss and zero outbound image fetches.
  - Optimistic revision concurrency state machine (`EditorStateMachine`) with debounced autosave, lossless in-flight typing queue, non-destructive conflict banner, accessible roving-tabindex formatting toolbar, native `<dialog>` confirmations compatible with `<iframe sandbox="allow-scripts">`, and selectable raw-Markdown clipboard fallback.
  - DOM/CSS-free headless subpath export (`@wysiwyg-md/editor/headless`) for native Node ESM consumers and tests.
- **`@wysiwyg-md/mcp-adapter` (`0.1.0`):**
  - `@modelcontextprotocol/ext-apps` (`SEP-1865`) bridge (`connectMcpEditorBridge`) and `McpDocumentAdapter` supporting host theme variables, display-mode fullscreen toggling, auto-resize, safe external link delegation, and best-effort teardown.
  - Downstream tool configuration hooks (`getToolName`, `updateToolName`, `idArgumentName`, `markdownArgumentName`, `expectedRevisionArgumentName`, `staticArguments`, `extractInitialRequest`, `buildLoadArguments`, `buildSaveArguments`, `extractDocument`, `extractError`) for integrating with existing MCP servers.
- **Single-File Static Bundles (`apps/mcp-editor`, `apps/standalone`):**
  - `apps/mcp-editor/dist/editor-v1.html` (`ui://wysiwyg/editor-v1.html`, `text/html;profile=mcp-app`) with zero external network dependencies and optional `window.__WYSIWYG_MD_MCP_CONFIG__` runtime configuration.
  - `apps/standalone/dist/index.html` offline `file://` browser demo.
- **Reference Hosted Service (`apps/rails`):**
  - Rails 8.1 + PostgreSQL multi-tenant document service with UUID primary keys, `CHECK` constraints, row-locked optimistic revision concurrency, and non-enumerating tenant isolation.
  - Account registration, single-use SHA-256 hashed email verification and password reset tokens, CSRF-protected sessions, and connected-client revocation UI (`/account/connections`).
  - Doorkeeper OAuth 2.1 Authorization Code + PKCE (`S256`), atomic single-use refresh token rotation, RFC 9728 Protected Resource Metadata, RFC 8414 AS Metadata, RFC 8707 canonical `/mcp` resource binding, RFC 9207 `iss` parameter, SSRF-hardened Client ID Metadata Documents (CIMD), pre-registered clients, and optional rate-limited legacy DCR.
  - Official Ruby `mcp` (`1.13.0`) stateless Streamable HTTP `/mcp` endpoint supporting both `2026-07-28` modern and `2025-11-25` handshake lifecycles across all 7 CRUD tools and `ui://wysiwyg/editor-v1.html`.
- **Downstream Examples, Packaging & Operations:**
  - Zero-Rails Node HTTP MCP server and custom downstream adapter conformance example (`examples/non-rails-integration/`).
  - External adjacent-checkout consumer verifier (`scripts/verify-downstream-consumption.mjs`) and package boundary verifier (`scripts/verify-boundaries.mjs`).
  - Multi-stage non-root `Dockerfile` (zero Node/compilers/Redis in runtime image), `docker-compose.yml`, `.env.example`, PostgreSQL `pg_dump`/`pg_restore` drill (`scripts/backup-restore-drill.sh`), HTTP smoke test (`scripts/smoke-test.sh`), and GitHub Actions CI workflow (`.github/workflows/ci.yml`).
