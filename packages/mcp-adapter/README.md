# `@wysiwyg-md/mcp-adapter`

Configurable MCP Apps (`SEP-1865`, `@modelcontextprotocol/ext-apps`) host bridge and `McpDocumentAdapter` mapping any compatible MCP tool suite to the `@wysiwyg-md/document-protocol` `DocumentAdapter` interface.

Zero Rails or backend-framework dependencies.

## Quick Usage (Custom Downstream MCP Tools)

```ts
import { WysiwygMarkdownEditor } from "@wysiwyg-md/editor";
import { connectMcpEditorBridge } from "@wysiwyg-md/mcp-adapter";

const bridge = await connectMcpEditorBridge(
  {
    onInitialDocument: (doc) => {
      new WysiwygMarkdownEditor({
        container: document.getElementById("root")!,
        adapter: bridge.adapter,
        initialDocument: doc
      });
    },
    onInitialError: (err) => console.error(err.code, err.message)
  },
  {
    getToolName: "custom_get_document",
    updateToolName: "custom_update_document",
    idArgumentName: "document_id"
  }
);
```

See [`docs/downstream-integration.md`](../../docs/downstream-integration.md) for full adapter configuration options.
