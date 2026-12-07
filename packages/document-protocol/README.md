# `@wysiwyg-md/document-protocol`

Portable v1 document types, Draft 2020-12 JSON Schemas, zero-`eval` runtime validators, shared cross-language fixtures, and the reusable `DocumentAdapter` conformance test suite for `wysiwyg.md`.

Zero runtime dependencies. Zero Rails or MCP SDK coupling.

## Exports

- `@wysiwyg-md/document-protocol` — `MarkdownDocument`, `DocumentAdapter`, `DocumentProtocolError`, `validateMarkdownDocument`, `validateSingleDocumentResult`, `parseStructuredToolError`, constants (`MAX_MARKDOWN_BYTES`, `MAX_TITLE_CHARS`, `UI_RESOURCE_URI`).
- `@wysiwyg-md/document-protocol/conformance` — `runDocumentAdapterConformanceSuite`, `registerDocumentAdapterConformanceTests`, `getDocumentAdapterConformanceCases`.
- `@wysiwyg-md/document-protocol/schemas/*` — `document-v1.schema.json`, `tools-v1.schema.json`.
- `@wysiwyg-md/document-protocol/fixtures/*` — `v1-fixtures.json`.

See [`docs/document-protocol-v1.md`](../../docs/document-protocol-v1.md) and [`docs/downstream-integration.md`](../../docs/downstream-integration.md).
