# Downstream Integration Guide (`wysiwyg.md`)

`wysiwyg.md` is architected so independent applications (such as an existing Rails, Python, Go, or Node application with its own authentication, persistence, and MCP server) can consume its visual Markdown editor, document protocol, and MCP Apps adapter without taking any dependency on `apps/rails`.

---

## 1. Versioned Consumable Packages

All three reusable TypeScript packages are versioned in lockstep (`0.1.0`) and publish compiled ES2023 ESM JavaScript (`dist/*.js`), TypeScript declarations (`dist/*.d.ts`), declaration maps (`dist/*.d.ts.map`), and source maps (`dist/*.js.map`):

| Package | Exports | Purpose |
|---|---|---|
| `@wysiwyg-md/document-protocol` | `.` · `./conformance` · `./schemas/*` · `./fixtures/*` | `MarkdownDocument`, `DocumentAdapter`, `DocumentProtocolError`, zero-`eval` runtime validators, JSON Schemas, cross-language fixtures, and the reusable adapter conformance test suite. Zero runtime dependencies. |
| `@wysiwyg-md/editor` | `.` · `./headless` | Visual (`@milkdown/crepe` with `preserveSource: true`) + raw Markdown Source editor (`WysiwygMarkdownEditor`), plus DOM/CSS-free `./headless` exports (`EditorStateMachine`, `InMemoryDocumentAdapter`, `inspectMarkdownCompatibility`) runnable directly in Node ESM. Zero MCP or Rails dependencies. |
| `@wysiwyg-md/mcp-adapter` | `.` | Configurable `@modelcontextprotocol/ext-apps` (`SEP-1865`) bridge (`connectMcpEditorBridge`) and `McpDocumentAdapter` mapping downstream MCP tools to `DocumentAdapter`. Zero Rails dependencies. |

In addition, `apps/mcp-editor` compiles a self-contained single-file MCP Apps HTML artifact (`apps/mcp-editor/dist/editor-v1.html`) that any MCP server in any language can serve directly as a `text/html;profile=mcp-app` resource.

---

## 2. Three Downstream Integration Modes

### Mode A: Direct Web Application Embedding (No MCP Required)

Mount `WysiwygMarkdownEditor` directly inside any web application (e.g. a Rails 8, Next.js, or Vite frontend) by implementing the two-method `DocumentAdapter` interface over your own HTTP/JSON or GraphQL API:

```ts
import {
  DocumentProtocolError,
  validateMarkdownDocument,
  type DocumentAdapter
} from "@wysiwyg-md/document-protocol";
import { WysiwygMarkdownEditor } from "@wysiwyg-md/editor";

const httpAdapter: DocumentAdapter = {
  async load(id) {
    const resp = await fetch(`/api/documents/${encodeURIComponent(id)}`, {
      credentials: "same-origin",
      headers: { Accept: "application/json" }
    });
    if (!resp.ok) {
      const body = await resp.json().catch(() => ({}));
      throw new DocumentProtocolError({
        code: body.error?.code ?? (resp.status === 404 ? "not_found" : "unknown"),
        message: body.error?.message ?? `HTTP ${resp.status}`
      });
    }
    const { document } = await resp.json();
    return validateMarkdownDocument(document);
  },

  async save({ id, markdown, expected_revision }) {
    const resp = await fetch(`/api/documents/${encodeURIComponent(id)}`, {
      method: "PATCH",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "X-CSRF-Token": document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? ""
      },
      body: JSON.stringify({ markdown, expected_revision })
    });
    if (!resp.ok) {
      const body = await resp.json().catch(() => ({}));
      throw new DocumentProtocolError({
        code: body.error?.code ?? (resp.status === 409 ? "conflict" : "unknown"),
        message: body.error?.message ?? `HTTP ${resp.status}`,
        currentRevision: body.error?.current_revision
      });
    }
    const { document: saved } = await resp.json();
    return validateMarkdownDocument(saved);
  }
};

const initialDocument = await httpAdapter.load("doc-42");
const editor = new WysiwygMarkdownEditor({
  container: document.getElementById("editor-root")!,
  adapter: httpAdapter,
  initialDocument
});
```

### Mode B: Custom MCP Apps Bundle with Downstream Tool Schemas

If your application exposes its own MCP tools with existing tool names, parameter keys, or response envelopes (for example, `fetch_article` / `save_article` taking `article_id` and `lock_version`), configure `connectMcpEditorBridge` or `McpDocumentAdapter`:

```ts
import { DocumentProtocolError } from "@wysiwyg-md/document-protocol";
import { WysiwygMarkdownEditor } from "@wysiwyg-md/editor";
import { connectMcpEditorBridge } from "@wysiwyg-md/mcp-adapter";

const root = document.getElementById("mcp-editor-root")!;

const bridge = await connectMcpEditorBridge(
  {
    onInitialDocument: (doc) => {
      new WysiwygMarkdownEditor({
        container: root,
        adapter: bridge.adapter,
        initialDocument: doc
      });
    },
    onInitialError: (err) => {
      root.textContent = `Unable to open (${err.code}): ${err.message}`;
    }
  },
  {
    appInfo: { name: "my-app-markdown-editor", version: "1.0.0" },
    getToolName: "articles_get",
    updateToolName: "articles_update",
    idArgumentName: "article_id",
    markdownArgumentName: "body_markdown",
    expectedRevisionArgumentName: "expected_lock_version",
    // Forward extra context from the initial UI-opening tool call (e.g. workspace_id)
    extractInitialRequest: (args) => ({
      id: typeof args?.article_id === "string" ? args.article_id : null,
      context: args?.workspace_id ? { workspace_id: args.workspace_id } : undefined
    }),
    // Map custom structuredContent into the canonical MarkdownDocument fields
    extractDocument: (result) => {
      const a = (result.structuredContent as { article?: Record<string, unknown> })?.article;
      return {
        id: a?.article_id,
        title: a?.headline,
        markdown: a?.body_markdown,
        revision: a?.lock_version,
        updated_at: a?.edited_at
      };
    },
    // Map custom structured error envelopes into DocumentProtocolError
    extractError: (result) => {
      const err = (
        result.structuredContent as {
          service_error?: { status?: string; detail?: string; current_lock_version?: number };
        }
      )?.service_error;
      if (!err) return null;
      return new DocumentProtocolError({
        code: (err.status as DocumentProtocolError["code"]) ?? "unknown",
        message: err.detail ?? "Operation failed",
        currentRevision: err.current_lock_version
      });
    }
  }
);
```

> **Safety Invariant:** Even when `extractDocument` is customized, `@wysiwyg-md/mcp-adapter` runs `validateMarkdownDocument` and verifies `doc.id === expectedId` on every response so malformed or cross-document payloads can never enter the editor state machine.

### Mode C: Serving Prebuilt `editor-v1.html` Directly from Any Backend

If your downstream MCP server implements `{ document: { id, title, markdown, revision, updated_at } }` and `{ error: { code, message, current_revision? } }`, you can serve `apps/mcp-editor/dist/editor-v1.html` directly from Ruby, Python, Go, or Rust with zero frontend build step.

If your tools use the standard `{ document }` / `{ error }` envelope but different tool or argument names, you can also configure `window.__WYSIWYG_MD_MCP_CONFIG__` (`getToolName`, `updateToolName`, `idArgumentName`, `markdownArgumentName`, `expectedRevisionArgumentName`, `staticArguments`) without recompiling `@wysiwyg-md/editor`.

---

## 3. Storage Adapter Contract, Revision Semantics & Error Handling

Any downstream storage engine or `DocumentAdapter` implementation MUST uphold these invariants:

### Canonical Data Rules
- **Canonical Format:** Store raw UTF-8 Markdown (`markdown: string`). Never persist rendered HTML or rewrite untouched bytes on load/no-op save.
- **Opaque Identifiers:** `id` is a non-empty string (`1..255` chars). UUIDs, ULIDs, database slugs, or prefixed IDs (`doc_...`) are all valid.
- **Title & Size Bounds:** `title` must be non-blank after trimming and `<= 200` Unicode characters. Default `markdown` byte limit is `262,144` UTF-8 bytes (`256 KiB`; configurable via `maxMarkdownBytes`).
- **No Leaked Fields:** Returned `MarkdownDocument` objects must contain **only** `{ id, title, markdown, revision, updated_at }` (`updated_at` in ISO 8601 UTC format). Strip internal `user_id`, foreign keys, or ACL attributes before returning.

### Optimistic Revision Concurrency Rules
1. **Initial Revision:** Documents start at `revision >= 1` (safe integer `1 .. 9007199254740991`; e.g. ActiveRecord `lock_version + 1` if your table starts `lock_version` at `0`).
2. **Atomic Conditional Save:** Check `expected_revision` atomically against the stored revision under a database row lock (`SELECT ... FOR UPDATE`) or conditional `UPDATE ... WHERE id = ? AND revision = ?`.
3. **Unconditional Stale Conflict:** If `expected_revision !== current_revision`, reject the write with `DocumentProtocolError` (`code: "conflict"`, `currentRevision: storedRevision`) — **even when the submitted `markdown` is identical to the currently stored text**.
4. **Idempotent No-Op Save:** If `expected_revision === current_revision` and `markdown === storedMarkdown`, return the stored `MarkdownDocument` unchanged **without** incrementing `revision`.
5. **Single Increment on Change:** If `expected_revision === current_revision` and `markdown !== storedMarkdown`, persist the new Markdown, increment `revision` by exactly `+1`, and update `updated_at`.

### Normalized Error Codes (`DocumentProtocolError`)

| Code | Downstream Mapping Responsibility |
|---|---|
| `not_found` | Missing document ID **or** document owned by an unauthorized user/tenant. **Never** include `currentRevision` on `not_found`. |
| `forbidden` | Authenticated caller lacks write permission or required OAuth scope (e.g. read-only viewer attempting `save`). |
| `conflict` | `expected_revision` does not match current revision for an authorized caller. Must include `currentRevision` when known so the conflict banner can report the server revision. |
| `invalid_input` | Empty/overlong `id`, blank/overlong `title`, invalid UTF-8, `expected_revision < 1`, or malformed arguments. |
| `too_large` | UTF-8 byte length of `markdown` exceeds `maxMarkdownBytes` (`262,144` default). |
| `unauthenticated` | Missing, expired, or revoked authentication credentials. |
| `unavailable` | Transient database/network timeout or disconnect. Set `ambiguousOutcome: true` when a write may or may not have committed before a transport timeout. |
| `unknown` | Any unexpected internal failure (sanitize internal stack traces/SQL before returning). |

---

## 4. Downstream Authorization & Security Responsibilities

`@wysiwyg-md/editor` and `@wysiwyg-md/mcp-adapter` are unprivileged client components. Downstream applications own all server-side security enforcement:

1. **Server-Side Authentication & Authorization:** Authenticate every MCP request or HTTP endpoint on the server. Never trust client-supplied user IDs, tenant IDs, or role flags.
2. **Non-Enumerating Tenant Isolation:** Scope lookups to the authenticated principal's accessible records. When a user requests or mutates another user's private document, return the exact same `not_found` error shape and message as a nonexistent ID, with `currentRevision` omitted.
3. **Zero Secrets in UI HTML Resources:** If serving an MCP Apps `ui://` HTML bundle, serve static identical HTML bytes to all authorized callers. Never interpolate OAuth tokens, session cookies, CSRF tokens, or user data into the `ui://` HTML payload.
4. **Separate Browser Cookie Auth from `/mcp`:** If your Rails/web app uses cookie sessions for browser routes, do **not** accept ambient session cookies on `/mcp`; authenticate `/mcp` via scoped `Authorization: Bearer` tokens (OAuth 2.1 + PKCE `S256` + RFC 8707 `resource` binding) and keep CSRF protection enabled on all browser cookie endpoints.
5. **Strict Sandbox CSP:** Declare empty `csp: {}` (no external `connectDomains` or `resourceDomains`) on the `ui://` resource metadata so the host renders the editor inside `<iframe sandbox="allow-scripts">` with `default-src 'none'`.

---

## 5. Running the Reusable Adapter Conformance Test Suite

Every downstream consumer implementing a custom `DocumentAdapter` or configured `McpDocumentAdapter` should run `@wysiwyg-md/document-protocol/conformance` in CI:

```ts
import { describe, it } from "vitest"; // or `import { describe, it } from "node:test"`
import { registerDocumentAdapterConformanceTests } from "@wysiwyg-md/document-protocol/conformance";

describe("MyDownstreamAdapter Document Protocol v1 conformance", () => {
  registerDocumentAdapterConformanceTests(it, {
    createFixture: async ({ id, title, markdown }) => {
      const seeded = await myTestBackend.seedDocument({ id, title, markdown });
      const adapter = createMyDownstreamAdapter(myTestBackend);
      return {
        adapter,
        seeded,
        missingId: "unauthorized-other-tenant-doc-id",
        advanceExternally: (docId, nextMd) => myTestBackend.externalUpdate(docId, nextMd),
        cleanup: () => myTestBackend.reset()
      };
    }
  });
});
```

For non-TypeScript backend unit tests (e.g. Rails Minitest/RSpec), load the shared cross-language fixtures directly from `packages/document-protocol/fixtures/v1-fixtures.json` (or `@wysiwyg-md/document-protocol/fixtures/v1-fixtures.json`) as demonstrated in [`apps/rails/test/services/document_service_test.rb`](../apps/rails/test/services/document_service_test.rb).

See [`examples/non-rails-integration/custom-adapter-example.mjs`](../examples/non-rails-integration/custom-adapter-example.mjs) for a complete runnable example (`node --test examples/non-rails-integration/custom-adapter-example.mjs`).

---

## 6. Local Downstream Development Against an Adjacent Source Checkout

When developing a downstream application (e.g. `../my-rails-app`) alongside a local `../wysiwyg` checkout:

```text
parent-dir/
├── wysiwyg/          # upstream wysiwyg.md checkout
└── my-rails-app/     # independent downstream repository
```

1. **Build & Watch Upstream Packages:**
   ```bash
   cd ../wysiwyg
   npm ci
   npm run build
   # Optional live rebuild while editing packages/*/src:
   npm run build:packages:watch
   ```

2. **Point Downstream `package.json` at the Adjacent Packages:**
   In `../my-rails-app/package.json` (using `file:` references or npm/pnpm/yarn `overrides`):
   ```json
   {
     "dependencies": {
       "@wysiwyg-md/document-protocol": "file:../wysiwyg/packages/document-protocol",
       "@wysiwyg-md/editor": "file:../wysiwyg/packages/editor",
       "@wysiwyg-md/mcp-adapter": "file:../wysiwyg/packages/mcp-adapter"
     },
     "overrides": {
       "@wysiwyg-md/document-protocol": "file:../wysiwyg/packages/document-protocol"
     }
   }
   ```
   Because `tsconfig.base.json` emits `declarationMap: true` and `sourceMap: true`, TypeScript Go-to-Definition and browser DevTools stack traces in your downstream project resolve directly to `../wysiwyg/packages/*/src/*.ts`.

3. **Or Reference the Prebuilt Single-File `editor-v1.html`:**
   Point your downstream MCP server's UI bundle env var during local development to:
   ```bash
   MCP_EDITOR_BUNDLE_PATH=../wysiwyg/apps/mcp-editor/dist/editor-v1.html
   ```
   Run `npm run build:mcp` in `../wysiwyg` whenever testing upstream editor changes.

4. **Verify Adjacent Consumption Anytime:**
   Run `npm run verify:downstream` in `wysiwyg` to simulate an isolated external consumer repository typechecking (`moduleResolution: "NodeNext"`), executing Node ESM conformance tests, and bundling the UI with Vite.

---

## 7. Versioning, Release Procedure & Upstream Bug Fixes

### Dependency Versioning Policy
- `@wysiwyg-md/document-protocol`, `@wysiwyg-md/editor`, `@wysiwyg-md/mcp-adapter`, and the compiled `editor-v1.html` release artifact are versioned in **lockstep Semantic Versioning** (`0.x.y` during initial 0.x series; `1.x.y` upon v1 lock):
  - **Patch (`0.1.x`):** Bug fixes, security patches, Markdown round-trip fixes, and non-breaking compatibility improvements.
  - **Minor (`0.x.0`):** Backward-compatible adapter options or protocol extensions; breaking wire changes require a new versioned schema & resource URI (`editor-v2.html`).
- Downstream consumers should pin compatible minor/patch ranges (`~0.1.0` or exact `0.1.0` with committed lockfiles) and upgrade all `@wysiwyg-md/*` packages together.

### Release Procedure
1. Update lockstep `"version"` in `package.json`, `packages/document-protocol/package.json`, `packages/editor/package.json`, `packages/mcp-adapter/package.json`, `apps/mcp-editor/package.json`, and `apps/standalone/package.json`, then sync `package-lock.json` (`npm install --package-lock-only --ignore-scripts`).
2. Document all changes in [`CHANGELOG.md`](../CHANGELOG.md).
3. Execute the full release verification gate:
   ```bash
   ./scripts/build-release.sh
   npm test
   npm run verify:downstream
   node --test examples/non-rails-integration/custom-adapter-example.mjs
   ruby apps/rails/bin/rails test
   bundle exec --gemfile=apps/rails/Gemfile bundler-audit check apps/rails
   ./scripts/backup-restore-drill.sh
   ./scripts/smoke-test.sh
   npx playwright test
   ```
4. Commit on a clean working tree and create an annotated Git tag (`git tag -a vX.Y.Z -m "wysiwyg.md vX.Y.Z"`).
5. Publish packages (`npm publish --workspaces=false` per package in `packages/{document-protocol,editor,mcp-adapter}` or attach `npm pack` tarballs + `apps/mcp-editor/dist/editor-v1.html` and `apps/standalone/dist/index.html` to the GitHub Release).
