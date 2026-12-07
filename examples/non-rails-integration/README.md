# Non-Rails Downstream Integration Example

This directory demonstrates consuming `wysiwyg.md` from an independent backend or repository with **no Ruby, Rails, Doorkeeper, or PostgreSQL dependency**.

## Contents

- `mock-mcp-server.mjs`: Zero-dependency Node `http` JSON-RPC MCP server that:
  1. Serves the compiled single-file `apps/mcp-editor/dist/editor-v1.html` unchanged as `ui://wysiwyg/editor-v1.html` (`text/html;profile=mcp-app`).
  2. Implements the standard v1 document tools (`create_document`, `list_documents`, `get_document`, `open_document`, `update_document`, `rename_document`, `delete_document`).
  3. Also exposes custom downstream-shaped tools (`custom_fetch_article` and `custom_save_article` using `{ article_id, body_markdown, expected_lock_version }`) to demonstrate configuring `@wysiwyg-md/mcp-adapter` for an existing application's tool naming and schema conventions.
- `custom-adapter-example.mjs`: Runnable Node `node:test` script configuring `McpDocumentAdapter` against `custom_fetch_article` / `custom_save_article` and verifying all 8 contract invariants via `@wysiwyg-md/document-protocol/conformance`.

## Running Locally

```bash
# 1. Build packages and single-file MCP bundle
npm run build

# 2. Run the custom downstream adapter conformance suite over live HTTP JSON-RPC
node --test examples/non-rails-integration/custom-adapter-example.mjs

# 3. Or run the standalone mock MCP server continuously on localhost:45679
node examples/non-rails-integration/mock-mcp-server.mjs
```

See [`docs/downstream-integration.md`](../../docs/downstream-integration.md) for adjacent source-checkout workflows, storage adapter obligations, and custom MCP bridge options.
