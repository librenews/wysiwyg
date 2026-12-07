# `@wysiwyg-md/editor`

Backend-neutral visual (`@milkdown/crepe` with `preserveSource: true`) and raw Markdown editor component with optimistic revision state machine, AST preflight fidelity guard, accessible formatting toolbar, and native `<dialog>` confirmations.

Zero dependencies on MCP SDKs, `@wysiwyg-md/mcp-adapter`, Rails, or authentication primitives.

## Quick Usage

```ts
import { WysiwygMarkdownEditor, InMemoryDocumentAdapter } from "@wysiwyg-md/editor";

const adapter = new InMemoryDocumentAdapter({
  initialDocuments: [
    {
      id: "doc-1",
      title: "Getting Started",
      markdown: "# Hello Markdown\n\nEdit visually or in raw Source Mode.\n",
      revision: 1,
      updated_at: new Date().toISOString()
    }
  ]
});

const editor = new WysiwygMarkdownEditor({
  container: document.getElementById("editor")!,
  adapter,
  initialDocument: await adapter.load("doc-1")
});
```

See [`docs/downstream-integration.md`](../../docs/downstream-integration.md) for custom `DocumentAdapter` implementations.
