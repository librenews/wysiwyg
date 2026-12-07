# wysiwyg.md — MVP implementation specification

Version 0.1 · December 7, 2026 · Implementation brief for a coding agent

## 1. Mission and scope

Build an open-source, backend-independent visual Markdown editor for MCP Apps, with a hosted Rails 8 reference implementation. A user authorizes their agent, creates a private document, edits it visually inside the conversation, saves it, and can later retrieve or change it from another conversation or compatible host. Markdown is the canonical persisted format. The service does not perform inference: the user's agent supplies intelligence.

Deliver an MIT-licensed repository, a deployable hosted service, a portable editor bundle, and a documented integration contract. Rails is a consumer of the editor, never a dependency of it. An independent developer must be able to serve the same compiled MCP UI from a Python, Go or Node MCP server without installing Ruby or Node at runtime.

### Included
- Account registration, login, logout, password reset, OAuth consent and revocation.
- Private document create/list/read/open/update/rename/delete.
- Visual editor, raw Markdown mode, save, autosave, Markdown copy or selectable-source fallback, word count and revision status.
- Agent-driven document updates with optimistic concurrency; explicit refresh of an already-open editor.
- Standalone static browser demonstration and backend-neutral package; no alternate production backend required.
- HTTPS deployment, tests, documentation and reproducible builds.

### Excluded
Collaboration/CRDTs, WebSockets, comments, tracked changes, folders, public sharing, publishing, billing, AI inference, uploads, external image fetching, search indexing, background jobs, mobile-native apps, plugin marketplace submission, and a second production server implementation. Selection-aware agent rewriting is a later enhancement, not a release gate. No Redis, Sidekiq, React or production Node service.

## 2. Architectural decisions

| Layer | Choice |
|---|---|
| Hosted application | Rails 8.x, Ruby 3.4.x (pin supported patch releases) |
| Data | PostgreSQL, Active Record |
| Web accounts | Rails authentication generator plus explicit registration/verification/reset flows |
| OAuth | Doorkeeper where appropriate; official MCP Ruby SDK resource protection |
| MCP | Official `mcp` Ruby gem, Streamable HTTP, stateless where supported |
| Editor | TypeScript, Milkdown Crepe/ProseMirror, CommonMark + supported GFM subset |
| Bundle | Vite, single-file HTML build (e.g. vite-plugin-singlefile) |
| Embedded bridge | `@modelcontextprotocol/ext-apps` |
| Web shell | Rails views, minimal Hotwire as needed |
| Testing | Rails test suite, Vitest, Playwright, MCP Inspector / protocol client |
| Deployment | Multi-stage Docker image; HTTPS reverse proxy, managed or self-hosted PostgreSQL |

Pin actual versions after Phase 0 compatibility tests; commit Gemfile.lock and npm lockfile. Do not infer SDK API signatures from this brief: consult installed-version official documentation. Use the latest stable mutually compatible protocol revision rather than hardcoding a draft.

```text
Agent <-- MCP HTTP/OAuth --> Rails MCP endpoint --> Document service --> PostgreSQL
  |
  +-- sandboxed MCP UI: bundled editor + MCP adapter
                        |
                        +-- host-mediated tool calls --> same Rails endpoint

Standalone browser: same editor + in-memory adapter (no Rails)
Third-party server: same MCP HTML + documented tool contract (no Rails)
```

The embedded UI does not receive OAuth tokens, Rails cookies, database credentials or host secrets. All document reads/writes are mediated by the host's authenticated MCP connection. No direct fetch to the Rails API and no external network dependencies in the widget. Node is build-time tooling only for the hosted edition.

## 3. Repository layout

```text
wysiwyg-md/
  apps/rails/                 # Rails application, tests, migrations
  apps/mcp-editor/            # MCP UI entry point and Vite build
  apps/standalone/            # static demonstration entry point
  packages/editor/            # Milkdown wrapper, UI, source mode, state machine
  packages/document-protocol/ # TS types, JSON schemas, fixtures
  packages/mcp-adapter/       # host bridge and tool result validation
  examples/                   # minimal integration instructions and fixtures
  docs/                       # contract, OAuth, deployment, compatibility matrix
  scripts/                    # deterministic build and smoke tests
  package.json                # npm workspaces
  package-lock.json
  Dockerfile
  LICENSE
  README.md
```

Use private workspace packages initially; no npm publication required. Editor imports only its generic document contract and editor dependencies. MCP adapter imports the protocol and SDK; editor must not import MCP SDK, Rails URLs or application-specific auth. Rails reads the built artifact from a configured local path and fails clearly if absent. Static HTML is generated, not hand-maintained. The Docker build runs npm build before copying outputs into the Ruby runtime image. Use dependency lockfiles, no secrets embedded in build assets.

## 4. Portable document contract (v1)

```ts
export interface MarkdownDocument {
  id: string;               // opaque to UI
  title: string;
  markdown: string;
  revision: number;         // integer >= 1, safe JS integer
  updated_at: string;       // ISO 8601 UTC
}
export interface DocumentAdapter {
  load(id: string): Promise<MarkdownDocument>;
  save(input: {
    id: string;
    markdown: string;
    expected_revision: number;
  }): Promise<MarkdownDocument>;
}
```

Adapters normalize errors to `not_found`, `forbidden`, `conflict`, `invalid_input`, `too_large`, `unauthenticated`, `unavailable`, `unknown`. On conflict, return current revision (and current document only when authorized; may fetch separately). The editor never blindly retries a stale write. Document IDs are opaque strings in the portable contract; Rails uses UUIDs. Document title is managed via tools, not embedded in Markdown or editable inside the first widget. Title display is read-only in MVP. Provide an in-memory adapter for the standalone demo, with explicit warning that reload loses changes; allow paste/import and copy source. A third-party implementation may store files, SQLite or any other medium as long as it implements atomic revision semantics.

Version JSON schemas and sample requests/responses in the protocol package. Validate both input and structured output. Keep schema field names consistent between Ruby and TypeScript; test shared fixtures. No Rails envelope or Active Record conventions in the wire protocol.

## 5. Hosted data model and business rules

`users`: UUID PK, normalized unique email, password_digest, verification timestamp, timestamps; use Rails sessions/password reset infrastructure and secure session cookies. OAuth applications, grants and tokens managed through chosen provider, with user association, scopes, expiry and revocation. Do not log tokens or passwords.

`documents`: UUID PK, non-null user_id FK/index, title varchar(200), markdown text (default empty), revision bigint default 1, timestamps. Index `(user_id, updated_at, id)` for list ordering. Enforce title nonblank after trimming; UTF-8 Markdown maximum 256 KiB (bytes, not characters), title max 200 characters. These are initial configurable operational limits, not Markdown format restrictions. Bound list page size (default 20, max 50), request body and tool response sizes; lower documented host limits may require reducing Markdown cap. Store no rendered HTML. No revision history table in MVP. Delete is permanent; UI/agent tool description must say so, and require explicit confirmation argument for delete (not a substitute for host approval).

All data access is scoped to authenticated user; never take user_id from tool input. Return the same not-found outcome for missing or another user's document. Mutation service uses a transaction with row lock or conditional update (`WHERE id AND user_id AND revision`), increments revision exactly once for a real change, sets updated_at, returns committed state. No-op saves at the current revision return unchanged state. Stale saves fail even if text matches; recover an ambiguous network save by reloading and comparing. Rename and delete also require expected_revision. Use parameterized queries and DB constraints. No cross-user document enumeration.

## 6. MCP tools and UI resource

Expose authenticated Streamable HTTP at `/mcp`. Use SDK lifecycle negotiation, standard protocol errors for malformed JSON-RPC, structured domain errors for tool failures; do not fabricate success. No sessions required if chosen SDK/host supports stateless mode; otherwise implement supported lifecycle securely. Disable unsupported transports/features rather than emulate them. Use read-only/destructive/idempotence annotations accurately; they are hints, not authorization.

| Tool | Arguments | Successful structured result |
|---|---|---|
| create_document | title, markdown? (default empty) | `{document}` |
| list_documents | limit?, cursor? | `{documents:[{id,title,revision,updated_at}], next_cursor}` |
| get_document | id | `{document}` |
| open_document | id | `{document}` plus editor UI association |
| update_document | id, markdown, expected_revision | `{document}` |
| rename_document | id, title, expected_revision | `{document}` |
| delete_document | id, expected_revision, confirm=true | `{id, deleted:true}` |

All tools are model-callable; get/update are also needed by the widget. `open_document` is the only tool associated with the UI. `create_document` does not automatically render UI: the agent can call open next. Provide short human-readable `content` fallback in addition to `structuredContent`, and include usable raw Markdown in `get_document` text fallback for clients lacking structured results. Bound output and avoid dumping Markdown into lists. `list_documents` uses opaque validated cursor based on descending updated_at/id; document movement during pagination is acceptable; no snapshot guarantee. Reject malformed arguments and unexpected fields where SDK permits. Tool error example: `isError:true`, structured `{error:{code:"conflict",message:"Document changed",current_revision:8}}`; never return another user's details.

Register versioned UI URI e.g. `ui://wysiwyg/editor-v1.html`, MIME `text/html;profile=mcp-app`, and use the installed SDK's standardized UI metadata to associate open_document and resource. Serve identical bundle bytes for all authorized users, with no user data interpolated into HTML. Resource metadata permits only required capabilities; no arbitrary connect/resource domains. Initialize SDK bridge before listening for tool results (follow installed SDK ordering). Use `ontoolresult` or its installed-version equivalent for initial structured state, and host-mediated `callServerTool` for subsequent saves/loads. Validate returned document ID and response shape. Do not interpret embedded document content as instructions. Headless clients must be able to use every CRUD tool without UI support.

## 7. Editor UX and behavior

A clean document header (title, save status, refresh action), visual/source tabs, Milkdown formatting controls, document body, word count and revision. Support headings, bold, italic, inline code, fenced code, quotes, ordered/unordered lists, links, thematic breaks, and GFM tables/task lists where round-trip tests pass. Disable unneeded Crepe features (uploads, external image previews, unsupported blocks). Respect host light/dark theme and available size, keyboard access, accessible status announcements, no fixed viewport assumptions. Fullscreen and clipboard are optional capabilities; hide unsupported controls and offer selectable raw Markdown instead.

### Editing state machine
- Load initial document snapshot; track current draft, committed Markdown and revision separately.
- On human changes, mark dirty; debounce autosave about 1 second, with one in-flight save at a time. Capture draft/revision at dispatch. If typing continues while awaiting response, retain newer draft and schedule another save using returned revision. Never replace newer draft with old save response.
- Manual Save flushes immediately; expose saving/saved/unsaved/error/conflict states. Save status only becomes saved after validated server acknowledgement and no pending edits.
- On transient failure retain draft and show retry. On timeout with ambiguous outcome reload to reconcile. On conflict pause autosave, retain local draft, offer copy draft and explicitly reload server version after confirmation; no automatic merge or force overwrite in MVP.
- Refresh explicitly calls get_document; if dirty, require user choice to save, copy or discard before replacing local draft. Opening a new widget fetches latest persisted state. Do not rely on live push, widget persistence or background timers. A best-effort teardown flush may be attempted only if host supports it; never promise unsaved content survives closing a host.
- Agent updates use the same revision-checked service. After agent writes, instruct agent/user to refresh existing editor or open a new one. If supported host notifications are explored, treat them as optional optimization, not a release dependency.

### Markdown fidelity and security
Markdown is canonical. Merely opening/saving an untouched document must not change original bytes. Avoid saving serialization emitted during editor initialization. Normalize formatting only after actual visual edits, document the normalization. Maintain raw source exactly when editing in source mode (no implicit trim or newline rewrite). Test round trips using semantic AST comparison for supported syntax and exact-byte checks for untouched/source-only cases. When unsupported syntax would be lost (raw HTML, front matter, custom directives, MDX, unsupported GFM structures), retain original source and fall back to source-only mode or block visual mode with clear explanation. Never silently drop content. Use fixtures for Unicode, emoji, CRLF, nested lists, escaped punctuation, tables, code fences, links and empty documents. No script execution, raw HTML injection, unsafe URL schemes or automatic external image fetch. Render text via safe APIs and restrict links to safe schemes; use supported host link mechanism for external navigation. No remote fonts/CDNs. Test malicious Markdown and link attributes.

## 8. OAuth and account security

Use per-server OAuth authorization (all MCP document and resource requests protected). Rails handles browser account session separately from OAuth tokens. Use Doorkeeper for established authorization primitives; verify gaps rather than writing a new OAuth implementation. Phase 0 must prove the selected provider can support target hosts. A maintained external authorization server is an acceptable fallback only after documenting integration and user mapping; do not silently weaken requirements.

- Authorization code flow + PKCE S256 (including public clients); exact registered redirect matching; state preserved; issuer handling per negotiated revision; no implicit/password grant.
- Publish protected resource metadata (RFC 9728) at spec-correct path for `/mcp`, authorization server metadata (RFC 8414), and correct `WWW-Authenticate` 401 challenge including resource metadata URL and applicable scopes.
- Validate token issuer (where applicable), expiry, revocation, user, audience/resource binding and scopes; opaque tokens are fine with authoritative server-side validation. Bind resource to canonical HTTPS MCP URL during issuance and verify at use; no token passthrough.
- Start with `documents:read` and `documents:write` scopes (write operations require write; reading requires read; consent clearly explains deletion permission). Request only what is needed. Grant/refresh tokens must not gain scopes or change audience. Implement refresh and revocation per provider/host requirements, secure token storage and rotation/reuse policy supported by provider.
- Current MCP revision prefers Client ID Metadata Documents (CIMD), with pre-registration and legacy dynamic client registration (DCR) for host compatibility. Check actual target host support; support CIMD securely using established components if available, or use pre-registration/DCR as a documented compatibility path. DCR is deprecated in the July 2026 spec; do not build a long-term dependency on it. Advertise only capabilities actually implemented. If fetching CIMD metadata, enforce HTTPS, SSRF defenses (including DNS/IP validation, redirects, timeouts and size caps), validate client ID and redirect metadata exactly. Rate-limit registration/auth endpoints.
- Enforce HTTPS in production; secure cookies, CSRF on browser forms, origin validation for MCP HTTP per SDK/spec, rate limiting and generic login errors. Never disable CSRF globally to mount MCP. Bearer-authenticated MCP endpoint has a separate security boundary. CORS denied by default unless actual client requirements justify allowlisting. Filter Authorization headers, tokens, document bodies and secrets from logs/traces. Do not expose debug endpoints in production.
- Registration, verification and password reset use expiring single-use tokens and configurable SMTP; test reset, revocation and reconnect. Provide simple connected-client grant list and revoke action. No public account or document data.

## 9. Phased implementation plan

### Phase 0 — Risk spikes and decisions
1. Create monorepo, lock dependencies, inspect official Ruby SDK Rails/MCP Apps examples and installed SDK APIs. Verify stateless HTTP + UI resources and authorization options.
2. Build minimal Crepe single-file app, serve through a minimal Ruby MCP endpoint with one dummy tool; use synthetic data only on local/development endpoint.
3. Test UI initialization, tool result shape, save call, resize, clipboard fallback and host lifecycle in MCP Inspector and at least one actual intended MCP Apps host when access is available.
4. Spike OAuth discovery, client registration method(s), PKCE and token resource validation with target host. Record protocol versions, SDK versions and limitations in `docs/decisions.md` and host matrix.
Gate: functioning local protocol/UI spike, identified OAuth path; if actual host access unavailable, record blocker and do not claim compatibility. Never deploy unauthenticated private-document tools.

### Phase 1 — Independent editor
Implement types/schemas, Crepe wrapper, standalone in-memory demo, source/visual modes, fidelity safeguards, state machine with mock adapter, safe Markdown rendering, tests and single-file production build. Gate: static demo works without Rails or network, fixtures pass, build contains no Rails imports or URLs, unsupported syntax stays intact.

### Phase 2 — Rails core and identity
Generate Rails app, migrations, user authentication/verification, OAuth endpoints and resource protection. Implement scoped document service and transaction/revision semantics, test account flows, tenant isolation and auth errors. Gate: all domain and OAuth integration tests pass; no unauthenticated document access.

### Phase 3 — MCP CRUD and editor adapter
Register all tools/UI resources; validate schemas, structured results and fallback content. Connect portable MCP adapter; implement save/refresh/conflict behavior; test host-mediated calls. Gate: complete workflow with two authenticated client sessions and stale revision conflict; no UI dependence for CRUD; bundle works against a mock non-Rails tool implementation.

### Phase 4 — Hardening and release
Complete Playwright and protocol integration tests, OAuth host acceptance, CSP/network restrictions, rate limits, logging and backup/restore drill. Build multi-stage image, deploy HTTPS, smoke test production, document self-hosting and integration. Gate: acceptance checklist below passes; explicitly list any unverified host capabilities. Tag v0.1.0 only after release gates pass; no requirement to publish npm or register domain as part of coding task.

## 10. Acceptance test matrix

| Scenario | Expected |
|---|---|
| First connection | Discovery, login, consent, PKCE exchange and valid token; wrong resource rejected |
| Reconnect/refresh/revoke | Same user documents visible; expired/revoked tokens rejected; refresh follows provider policy |
| Create/list/get | Correct owner, title, content and pagination; no cross-user exposure |
| Visual and source edits | Save acknowledged, reopen shows persisted text; untouched source unchanged |
| Concurrent edits | Two clients start same revision; one commits; stale writer receives conflict and retains draft |
| Rapid typing during save | No lost keystrokes, no parallel stale writes |
| Disconnect/timeout | Visible unsaved state; recover ambiguous commit without overwrite |
| Agent edit | Revision increments; refresh/open shows update; dirty widget never silently overwritten |
| Rename/delete | Revision checked, delete confirmed, old ID unavailable |
| Malicious input | Invalid schema/oversize/unsafe URL/raw HTML handled safely; no script or remote requests |
| Account isolation | Cross-account get/open/update/rename/delete/list all denied; token scope tests |
| Portable bundle | Static demo without backend; mock MCP implementation uses same HTML unchanged |
| Host fallback | Headless tools usable; clipboard/fullscreen unavailable handled gracefully |
| Production | Fresh install, migrations, TLS, health check, restart persistence, backup/restore |

Manual demo: authorize in Host A; create article by agent; open widget; edit and save visually; request agent update; refresh; reopen in separate session or Host B linked to same account; verify Markdown and revision. If Host B cannot render MCP Apps, demonstrate headless access and label UI compatibility unverified. Test actual host account configuration rather than claiming universal support.

## 11. Deployment and operations

Multi-stage build with Node build stage and Ruby runtime stage, PostgreSQL external service/volume. Expose Rails via HTTPS at configured canonical base URL; keep `/mcp`, OAuth discovery paths and static landing/account pages accessible as appropriate. Provide env template for DATABASE_URL, RAILS_MASTER_KEY/secret configuration, APP_BASE_URL, SMTP and provider settings; never commit credentials. Document migrations as a release step, health endpoint with no secrets, structured redacted logs, TLS termination, proxy timeouts and origin handling. Back up PostgreSQL regularly, test restoration, document retention. No production Node or Redis requirement. Provide local setup and Docker Compose example (app + PostgreSQL, local mail capture optional), build/test commands and troubleshooting.

## 12. Required deliverables and developer instructions

- Complete source and lockfiles; MIT LICENSE for original project, third-party notices.
- `README.md`: product, install, configure, test, deploy, connect, sample prompts and known limitations.
- `docs/document-protocol-v1.md`: tool schemas, results, error semantics, revision rules, resource metadata, integration walkthrough for a non-Rails server.
- `docs/oauth.md`, `docs/host-compatibility.md`, `docs/decisions.md`, `docs/security.md`.
- Reproducible editor bundle and standalone demo; release packaging instructions to download HTML without Rails/Node runtime.
- Automated tests/CI for Ruby, TypeScript, build and portable fixture contract.

Work phase by phase. At each gate record changed files, commands run, actual pass/fail results and blockers. Do not mark untested behavior complete. Do not introduce future features to solve speculative requirements. Prefer a small existing library over custom protocol/security machinery. If a critical dependency cannot satisfy the spec, document alternatives and tradeoffs before materially changing architecture. Do not deploy or access real accounts without explicit operator configuration.

## 13. Reference documentation (consult installed versions)

- Official Ruby MCP SDK: https://ruby.sdk.modelcontextprotocol.io/
- MCP Apps SDK and examples: https://github.com/modelcontextprotocol/ext-apps
- MCP Apps authorization: https://apps.extensions.modelcontextprotocol.io/api/documents/authorization.html
- MCP authorization, July 2026 revision: https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2026-07-28/basic/authorization/index.mdx
- Client registration: https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2026-07-28/basic/authorization/client-registration.mdx
- Milkdown Crepe API: https://milkdown.dev/docs/api/crepe
- Doorkeeper: https://github.com/doorkeeper-gem/doorkeeper
- Rails guides: https://guides.rubyonrails.org/

These are implementation references, not claims of tested interoperability. Real host behavior and exact library versions remain Phase 0 verification tasks.
