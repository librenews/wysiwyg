import type { MarkdownDocument } from "@wysiwyg-md/document-protocol";
import {
  InMemoryDocumentAdapter,
  WysiwygMarkdownEditor
} from "@wysiwyg-md/editor";

const DEMO_DOCUMENTS: MarkdownDocument[] = [
  {
    id: "demo-welcome",
    title: "wysiwyg.md Portable Editor Demo",
    markdown: `# Welcome to wysiwyg.md

An open-source, **backend-independent** visual Markdown editor built for MCP Apps.

## Supported Formatting

- Headings, **bold**, *italic*, ~~strikethrough~~, and \`inline code\`
- Ordered, unordered, and GFM task lists:
  - [x] Canonical Markdown storage
  - [x] Exact untouched byte fidelity
  - [ ] Connect your MCP agent
- Safe external links such as [Model Context Protocol](https://modelcontextprotocol.io)

> Merely opening a document never rewrites its original Markdown bytes.

| Layer | Responsibility |
| --- | --- |
| \`@wysiwyg-md/editor\` | Visual + raw Markdown editor & state machine |
| \`@wysiwyg-md/mcp-adapter\` | Sandboxed MCP Apps bridge |
| Rails 8 reference app | OAuth 2.1 + PostgreSQL storage |

\`\`\`ts
export interface DocumentAdapter {
  load(id: string): Promise<MarkdownDocument>;
  save(input: { id: string; markdown: string; expected_revision: number }): Promise<MarkdownDocument>;
}
\`\`\`
`,
    revision: 1,
    updated_at: "2026-12-07T12:00:00Z"
  },
  {
    id: "demo-setext",
    title: "Setext & Reference Link Fidelity",
    markdown: `Preserved Heading
=================

Check [reference links][spec] without losing untouched syntax.

[spec]: https://modelcontextprotocol.io
`,
    revision: 1,
    updated_at: "2026-12-07T12:05:00Z"
  },
  {
    id: "demo-frontmatter",
    title: "Front Matter & Raw HTML Safeguard",
    markdown: `---
title: Front Matter Example
owner: docs-team
---

# Source-Only Safeguard

<div class="notice">Raw HTML and YAML front matter stay intact in Source Mode.</div>
`,
    revision: 1,
    updated_at: "2026-12-07T12:10:00Z"
  }
];

const shellCss = `
  body {
    margin: 0;
    padding: 0;
    font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    background: light-dark(#f0f3f6, #0d1015);
    color: light-dark(#1a1d24, #eceff4);
  }
  .demo-container {
    max-inline-size: 980px;
    margin: 0 auto;
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .demo-warning {
    padding: 10px 14px;
    border-radius: 8px;
    border: 1px solid light-dark(#d99b00, #b38600);
    background: light-dark(#fff8db, #2d2408);
    font-size: 0.86rem;
    line-height: 1.4;
  }
  .demo-controls {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px 12px;
    padding: 10px 12px;
    border-radius: 8px;
    border: 1px solid light-dark(#d0d7de, #343b48);
    background: light-dark(#ffffff, #16181d);
  }
  .demo-control-group {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .demo-controls label {
    font-size: 0.82rem;
    font-weight: 600;
  }
  .demo-controls select,
  .demo-controls button {
    min-block-size: 30px;
    padding: 4px 10px;
    font: inherit;
    font-size: 0.82rem;
    border-radius: 6px;
    border: 1px solid light-dark(#d0d7de, #343b48);
    background: light-dark(#f6f8fa, #1f232b);
    color: inherit;
    cursor: pointer;
  }
  dialog.demo-import-dialog:modal {
    overscroll-behavior: contain;
    inline-size: min(560px, calc(100vw - 32px));
    padding: 18px 20px;
    border-radius: 10px;
    border: 1px solid light-dark(#d0d7de, #343b48);
    background: light-dark(#ffffff, #16181d);
    color: inherit;
  }
  dialog.demo-import-dialog::backdrop {
    overflow: hidden;
    overscroll-behavior: contain;
    background: rgb(0 0 0 / 0.45);
  }
  .demo-import-dialog h1 {
    margin: 0 0 8px;
    font-size: 1.05rem;
  }
  .demo-import-dialog label {
    display: block;
    font-size: 0.84rem;
    font-weight: 600;
    margin-block: 10px 4px;
  }
  .demo-import-dialog input,
  .demo-import-dialog textarea {
    inline-size: 100%;
    box-sizing: border-box;
    padding: 8px;
    font: inherit;
    font-size: 0.88rem;
    border-radius: 6px;
    border: 1px solid light-dark(#d0d7de, #343b48);
    background: light-dark(#ffffff, #1f232b);
    color: inherit;
  }
  .demo-import-dialog textarea {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    min-block-size: 160px;
  }
  .demo-import-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-block-start: 12px;
  }
`;

const styleEl = document.createElement("style");
styleEl.textContent = shellCss;
document.head.append(styleEl);

const root = document.getElementById("demo-app")!;
const wrapper = document.createElement("div");
wrapper.className = "demo-container";

// Ephemeral in-memory warning required by §4
const warningBanner = document.createElement("div");
warningBanner.className = "demo-warning";
warningBanner.dataset.testid = "standalone-ephemeral-warning";
warningBanner.textContent =
  "Standalone in-memory demo: all edits stay in browser memory only. Reloading or closing this page permanently loses unsaved/in-memory changes. Use Copy Markdown to export your work.";

const controls = document.createElement("div");
controls.className = "demo-controls";

const leftGroup = document.createElement("div");
leftGroup.className = "demo-control-group";

const docSelectLabel = document.createElement("label");
docSelectLabel.htmlFor = "demo-doc-select";
docSelectLabel.textContent = "Sample document:";

const docSelect = document.createElement("select");
docSelect.id = "demo-doc-select";
docSelect.dataset.testid = "standalone-doc-select";
for (const doc of DEMO_DOCUMENTS) {
  const opt = document.createElement("option");
  opt.value = doc.id;
  opt.textContent = doc.title;
  docSelect.append(opt);
}

const importBtn = document.createElement("button");
importBtn.type = "button";
importBtn.dataset.testid = "standalone-import-btn";
importBtn.textContent = "Paste / Import Markdown";

const simulateAgentBtn = document.createElement("button");
simulateAgentBtn.type = "button";
simulateAgentBtn.dataset.testid = "standalone-simulate-agent-btn";
simulateAgentBtn.textContent = "Simulate External Agent Update";

leftGroup.append(docSelectLabel, docSelect, importBtn, simulateAgentBtn);

const rightGroup = document.createElement("div");
rightGroup.className = "demo-control-group";

const themeLabel = document.createElement("label");
themeLabel.htmlFor = "demo-theme-select";
themeLabel.textContent = "Theme:";

const themeSelect = document.createElement("select");
themeSelect.id = "demo-theme-select";
themeSelect.dataset.testid = "standalone-theme-select";
for (const [val, label] of [
  ["auto", "System"],
  ["light", "Light"],
  ["dark", "Dark"]
] as const) {
  const opt = document.createElement("option");
  opt.value = val;
  opt.textContent = label;
  themeSelect.append(opt);
}

themeSelect.addEventListener("change", () => {
  if (themeSelect.value === "auto") {
    document.documentElement.removeAttribute("data-theme");
  } else {
    document.documentElement.setAttribute("data-theme", themeSelect.value);
  }
});

rightGroup.append(themeLabel, themeSelect);
controls.append(leftGroup, rightGroup);

const editorHost = document.createElement("div");
editorHost.dataset.testid = "standalone-editor-host";

// Import modal dialog
const importDialog = document.createElement("dialog");
importDialog.className = "demo-import-dialog";
importDialog.dataset.testid = "standalone-import-dialog";
importDialog.setAttribute("aria-labelledby", "demo-import-title");

const importTitle = document.createElement("h1");
importTitle.id = "demo-import-title";
importTitle.textContent = "Paste or Import Markdown";

const importForm = document.createElement("form");
importForm.method = "dialog";

const nameLabel = document.createElement("label");
nameLabel.htmlFor = "demo-import-doc-title";
nameLabel.textContent = "Document title";
const nameInput = document.createElement("input");
nameInput.id = "demo-import-doc-title";
nameInput.dataset.testid = "standalone-import-title";
nameInput.type = "text";
nameInput.maxLength = 200;
nameInput.value = "Imported Markdown";

const mdLabel = document.createElement("label");
mdLabel.htmlFor = "demo-import-markdown";
mdLabel.textContent = "Markdown source";
const mdInput = document.createElement("textarea");
mdInput.id = "demo-import-markdown";
mdInput.dataset.testid = "standalone-import-textarea";
mdInput.placeholder = "# Paste Markdown here…";

const dialogActions = document.createElement("div");
dialogActions.className = "demo-import-actions";

const cancelImportBtn = document.createElement("button");
cancelImportBtn.type = "submit";
cancelImportBtn.value = "cancel";
cancelImportBtn.textContent = "Cancel";

const confirmImportBtn = document.createElement("button");
confirmImportBtn.type = "submit";
confirmImportBtn.value = "import";
confirmImportBtn.dataset.testid = "standalone-import-confirm";
confirmImportBtn.textContent = "Load into Editor";

dialogActions.append(cancelImportBtn, confirmImportBtn);
importForm.append(nameLabel, nameInput, mdLabel, mdInput, dialogActions);
importDialog.append(importTitle, importForm);

wrapper.append(warningBanner, controls, editorHost, importDialog);
root.append(wrapper);

const adapter = new InMemoryDocumentAdapter({
  initialDocuments: DEMO_DOCUMENTS
});

let activeDocId = DEMO_DOCUMENTS[0]!.id;

const editor = new WysiwygMarkdownEditor({
  container: editorHost,
  adapter,
  initialDocument: DEMO_DOCUMENTS[0]!,
  autosaveDelayMs: 600,
  hostCapabilities: {
    canFullscreen: false,
    onOpenExternalLink: (url) => {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  }
});

docSelect.addEventListener("change", async () => {
  activeDocId = docSelect.value;
  await editor.loadDocumentById(activeDocId);
});

importBtn.addEventListener("click", () => {
  nameInput.value = "Imported Markdown";
  mdInput.value = "";
  importDialog.returnValue = "";
  importDialog.showModal();
  mdInput.focus();
});

importDialog.addEventListener("close", async () => {
  const choice = importDialog.returnValue;
  importDialog.returnValue = "";
  if (choice !== "import") return;

  const customId = `imported-${Date.now()}`;
  const title = nameInput.value.trim() || "Imported Markdown";
  const created = adapter.upsertDocument({
    id: customId,
    title,
    markdown: mdInput.value,
    revision: 1,
    updated_at: new Date().toISOString()
  });

  const opt = document.createElement("option");
  opt.value = created.id;
  opt.textContent = created.title;
  docSelect.append(opt);
  docSelect.value = created.id;
  activeDocId = created.id;
  await editor.setDocument(created);
});

simulateAgentBtn.addEventListener("click", async () => {
  const currentInStore = await adapter.load(activeDocId);
  adapter.simulateExternalUpdate(
    activeDocId,
    `${currentInStore.markdown.trimEnd()}\n\n> Updated externally by simulated agent at revision ${currentInStore.revision + 1}.\n`
  );
});
