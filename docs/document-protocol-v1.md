# Portable Document Protocol v1 (`wysiwyg.md`)

Version: `1.0.0` · Status: Stable MVP Contract

## 1. Overview

`wysiwyg.md` separates its visual Markdown editor (`@wysiwyg-md/editor`) and MCP Apps host adapter (`@wysiwyg-md/mcp-adapter`) from any specific backend implementation. The compiled single-file HTML artifact (`apps/mcp-editor/dist/editor-v1.html`) can be served unchanged by **any** MCP server (Ruby, Python, Go, Node, Rust) without installing Ruby or Node at runtime.

Canonical persistence format: **UTF-8 Markdown**. Rendered HTML is never persisted.

---

## 2. Core Data Types

### `MarkdownDocument`

```ts
export interface MarkdownDocument {
  id: string;         // Opaque non-empty identifier (max 255 chars; UUID in Rails reference app)
  title: string;      // Non-blank after trimming, max 200 Unicode characters
  markdown: string;   // Canonical UTF-8 Markdown, default operational cap 262,144 UTF-8 bytes (256 KiB)
  revision: number;   // Safe integer >= 1 (1 .. 9007199254740991)
  updated_at: string; // ISO 8601 UTC timestamp, e.g. "2026-12-07T14:00:00Z"
}
```

### `DocumentSummary` (used in `list_documents`)

```ts
export interface DocumentSummary {
  id: string;
  title: string;
  revision: number;
  updated_at: string;
}
```

### `DocumentAdapter` (TypeScript client contract)

```ts
export interface DocumentAdapter {
  load(id: string): Promise<MarkdownDocument>;
  save(input: {
    id: string;
    markdown: string;
    expected_revision: number;
  }): Promise<MarkdownDocument>;
}
```

Canonical JSON Schemas (`Draft 2020-12`) and shared language-neutral test fixtures live in:
- `packages/document-protocol/schemas/document-v1.schema.json`
- `packages/document-protocol/schemas/tools-v1.schema.json`
- `packages/document-protocol/fixtures/v1-fixtures.json`

---

## 3. MCP UI Resource Registration

Register the compiled single-file HTML bundle (`editor-v1.html`) as an MCP Apps resource (`SEP-1865`):

- **Extension ID:** `io.modelcontextprotocol/ui`
- **Resource URI:** `ui://wysiwyg/editor-v1.html`
- **MIME Type:** `text/html;profile=mcp-app`
- **Resource `_meta`:**
  ```json
  {
    "ui": {
      "csp": {},
      "prefersBorder": true
    }
  }
  ```
- **Security Invariant:** Serve identical bundle bytes to every authorized caller. Never interpolate user tokens, cookies, document text, or server secrets into the HTML bytes. Declare no arbitrary `connectDomains` or `resourceDomains`: all document reads and writes travel through host-mediated `tools/call`.

---

## 4. MCP Tool Contract (v1)

All seven tools are callable by the model/agent (and headless MCP clients). `get_document` and `update_document` are also invoked by the embedded editor widget via `app.callServerTool` (`_meta.ui.visibility: ["model", "app"]`). `open_document` is the **only** tool linked to `ui://wysiwyg/editor-v1.html`.

| Tool | Required OAuth Scope | Arguments | Successful `structuredContent` | Annotations (`readOnly` / `destructive` / `idempotent`) |
|---|---|---|---|---|
| `create_document` | `documents:write` | `title: string`, `markdown?: string` (default `""`) | `{ "document": MarkdownDocument }` | `false` / `false` / `false` |
| `list_documents` | `documents:read` | `limit?: integer (1..50, default 20)`, `cursor?: string` | `{ "documents": DocumentSummary[], "next_cursor": string \| null }` | `true` / `false` / `true` |
| `get_document` | `documents:read` | `id: string` | `{ "document": MarkdownDocument }` | `true` / `false` / `true` |
| `open_document` | `documents:read` | `id: string` | `{ "document": MarkdownDocument }` + UI `_meta` | `true` / `false` / `true` |
| `update_document` | `documents:write` | `id: string`, `markdown: string`, `expected_revision: integer >= 1` | `{ "document": MarkdownDocument }` | `false` / `false` / `false` |
| `rename_document` | `documents:write` | `id: string`, `title: string`, `expected_revision: integer >= 1` | `{ "document": MarkdownDocument }` | `false` / `false` / `false` |
| `delete_document` | `documents:write` | `id: string`, `expected_revision: integer >= 1`, `confirm: true` | `{ "id": string, "deleted": true }` | `false` / `true` / `false` |

### `open_document` Tool `_meta`

```json
{
  "ui": {
    "resourceUri": "ui://wysiwyg/editor-v1.html"
  },
  "ui/resourceUri": "ui://wysiwyg/editor-v1.html"
}
```

### Text Fallback Requirement (`content`)

Every tool result MUST include a short human-readable `content: [{ "type": "text", "text": "..." }]` block in addition to `structuredContent`:
- `get_document` and `open_document` MUST include the document's raw Markdown in their text fallback so headless clients without structured-content or MCP Apps UI support can read and edit documents.
- `list_documents` MUST NOT dump Markdown bodies into list items.

---

## 5. Optimistic Concurrency & Revision Rules

1. **Initial Revision:** A newly created document starts at `revision: 1`.
2. **Atomic Conditional Check:** `update_document`, `rename_document`, and `delete_document` require `expected_revision`. The storage engine MUST check `(id, owner, revision == expected_revision)` atomically (e.g. row lock or `UPDATE ... WHERE id = ? AND user_id = ? AND revision = ?`).
3. **Stale Revision Fails Unconditionally:** If `expected_revision != current_revision`, the mutation MUST fail with `code: "conflict"` and `current_revision`, **even if the submitted text or title matches the current value**.
4. **Single Increment on Real Change:** When `expected_revision == current_revision` and the content/title actually changed, increment `revision` by `+1` and update `updated_at`.
5. **No-Op Save at Current Revision:** When `expected_revision == current_revision` and `markdown` (or trimmed/exact `title` on rename) is identical to the stored value, return the committed document unchanged without incrementing `revision`.
6. **Permanent Deletion:** `delete_document` requires `confirm: true` in addition to `expected_revision`. Deletion is permanent.

---

## 6. Normalized Error Semantics

Domain failures return `isError: true` with structured payload:

```json
{
  "error": {
    "code": "conflict",
    "message": "Document has been modified since revision 7.",
    "current_revision": 8
  }
}
```

Normalized error codes:
- `not_found`: Document does not exist **or** belongs to another user (never disclose cross-tenant existence).
- `forbidden`: Token lacks required scope (e.g. `documents:write`) or operation is not permitted.
- `conflict`: `expected_revision` does not match stored `revision`. Include `current_revision` for authorized owners only.
- `invalid_input`: Blank title, title > 200 chars, invalid cursor, missing `confirm: true`, malformed ID, or unexpected fields.
- `too_large`: UTF-8 byte length of `markdown` exceeds configured limit (default `262,144` bytes).
- `unauthenticated`: Missing, expired, or revoked credentials.
- `unavailable`: Temporary backend or transport unavailability / timeout.
- `unknown`: Unclassified failure.

---

## 7. Non-Rails Server Integration Walkthrough

To host `wysiwyg.md` from a Python, Go, or Node MCP server without Ruby or Node build tools at runtime:

1. **Obtain the Compiled Single-File Bundle:**
   Download `editor-v1.html` from a release artifact (or build once in CI via `npm ci && npm run build:mcp` producing `apps/mcp-editor/dist/editor-v1.html`).
2. **Advertise MCP Apps Capability:**
   Include `"extensions": { "io.modelcontextprotocol/ui": { "mimeTypes": ["text/html;profile=mcp-app"] } }` in server capabilities, alongside `tools` and `resources`.
3. **Serve `ui://wysiwyg/editor-v1.html`:**
   Register `ui://wysiwyg/editor-v1.html` with `mimeType: "text/html;profile=mcp-app"` and return the exact UTF-8 contents of `editor-v1.html` on `resources/read`.
4. **Implement Atomic Storage:**
   Implement at minimum `open_document`, `get_document`, and `update_document` (plus `create_document`, `list_documents`, `rename_document`, `delete_document` for full agent CRUD) backed by SQLite, PostgreSQL, or atomic file locks enforcing the §5 revision rules and §6 structured errors.
5. **Associate `open_document` with the UI Resource:**
   Attach `_meta: { "ui": { "resourceUri": "ui://wysiwyg/editor-v1.html" }, "ui/resourceUri": "ui://wysiwyg/editor-v1.html" }` to `open_document`, and `_meta: { "ui": { "visibility": ["model", "app"] } }` to `get_document` and `update_document`.

See `examples/non-rails-integration/` for a runnable backend-neutral mock server and verification script, and see [`docs/downstream-integration.md`](./downstream-integration.md) for configuring `@wysiwyg-md/mcp-adapter` for custom downstream MCP tool schemas, running `@wysiwyg-md/document-protocol/conformance`, and developing against an adjacent local source checkout.
