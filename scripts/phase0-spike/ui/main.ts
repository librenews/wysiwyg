import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";
import { CrepeBuilder } from "@milkdown/crepe/builder";
import { cursor } from "@milkdown/crepe/feature/cursor";
import { listItem } from "@milkdown/crepe/feature/list-item";
import { linkTooltip } from "@milkdown/crepe/feature/link-tooltip";
import { placeholder } from "@milkdown/crepe/feature/placeholder";
import { toolbar } from "@milkdown/crepe/feature/toolbar";
import { codeMirror } from "@milkdown/crepe/feature/code-mirror";
import { table } from "@milkdown/crepe/feature/table";
import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables
} from "@modelcontextprotocol/ext-apps";

const style = document.createElement("style");
style.textContent = `
  :root {
    color-scheme: light dark;
    font-family: var(--font-sans, system-ui, -apple-system, sans-serif);
  }
  body {
    margin: 0;
    padding: 12px;
    background: var(--color-background-primary, Canvas);
    color: var(--color-text-primary, CanvasText);
  }
  .header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    border-block-end: 1px solid var(--color-border-primary, #8884);
    padding-block-end: 8px;
    margin-block-end: 12px;
  }
  .header h1 {
    font-size: 1.1rem;
    margin: 0;
  }
  .controls {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  button {
    min-inline-size: 24px;
    min-block-size: 28px;
    padding: 4px 10px;
    cursor: pointer;
  }
  #fallback-textarea {
    inline-size: 100%;
    box-sizing: border-box;
    font-family: ui-monospace, monospace;
    margin-block-start: 4px;
  }
`;
document.head.append(style);

interface SyntheticDoc {
  id: string;
  title: string;
  markdown: string;
  revision: number;
  updated_at: string;
}

const titleEl = document.getElementById("doc-title")!;
const revEl = document.getElementById("rev-badge")!;
const statusEl = document.getElementById("save-status")!;
const saveBtn = document.getElementById("save-btn") as HTMLButtonElement;
const copyBtn = document.getElementById("copy-btn") as HTMLButtonElement;
const editorRoot = document.getElementById("editor-root")!;
const copyFallback = document.getElementById("copy-fallback")!;
const fallbackTextarea = document.getElementById("fallback-textarea") as HTMLTextAreaElement;

let currentDoc: SyntheticDoc | null = null;
let crepe: CrepeBuilder | null = null;

async function mountEditor(doc: SyntheticDoc) {
  currentDoc = doc;
  titleEl.textContent = doc.title;
  revEl.textContent = `rev ${doc.revision}`;
  statusEl.textContent = `Loaded (rev ${doc.revision})`;

  if (crepe) {
    await crepe.destroy();
    editorRoot.replaceChildren();
  }

  crepe = new CrepeBuilder({
    root: editorRoot,
    defaultValue: doc.markdown,
    preserveSource: true
  });
  crepe
    .addFeature(cursor)
    .addFeature(listItem)
    .addFeature(linkTooltip)
    .addFeature(placeholder, { text: "Write Markdown…" })
    .addFeature(toolbar)
    .addFeature(codeMirror)
    .addFeature(table);

  await crepe.create();
  (window as unknown as Record<string, unknown>).__spikeGetMarkdown = () => crepe?.getMarkdown() ?? "";
}

const app = new App(
  { name: "wysiwyg-md-phase0-spike", version: "0.1.0" },
  {},
  { autoResize: true }
);

app.addEventListener("toolresult", (result) => {
  const structured = result.structuredContent as { document?: SyntheticDoc } | undefined;
  if (structured?.document) {
    void mountEditor(structured.document);
  }
});

app.addEventListener("hostcontextchanged", (ctx) => {
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
    document.documentElement.style.colorScheme = ctx.theme;
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
});

app.onteardown = async () => {
  if (crepe) {
    await crepe.destroy();
    crepe = null;
  }
  return {};
};

saveBtn.addEventListener("click", async () => {
  if (!currentDoc || !crepe) return;
  statusEl.textContent = "Saving…";
  const markdown = crepe.getMarkdown();
  const res = await app.callServerTool({
    name: "save_synthetic_doc",
    arguments: {
      id: currentDoc.id,
      markdown,
      expected_revision: currentDoc.revision
    }
  });
  const structured = res.structuredContent as
    | { document?: SyntheticDoc; error?: { code: string; message: string; current_revision?: number } }
    | undefined;
  if (res.isError) {
    statusEl.textContent = `Error: ${structured?.error?.code ?? "unknown"}`;
    return;
  }
  if (structured?.document) {
    currentDoc = structured.document;
    revEl.textContent = `rev ${currentDoc.revision}`;
    statusEl.textContent = `Saved (rev ${currentDoc.revision})`;
  }
});

copyBtn.addEventListener("click", async () => {
  const markdown = crepe ? crepe.getMarkdown() : (currentDoc?.markdown ?? "");
  try {
    if (!navigator.clipboard?.writeText) {
      throw new Error("Clipboard unavailable");
    }
    await navigator.clipboard.writeText(markdown);
    statusEl.textContent = "Copied";
  } catch {
    copyFallback.hidden = false;
    fallbackTextarea.value = markdown;
    fallbackTextarea.focus();
    fallbackTextarea.select();
    statusEl.textContent = "Clipboard unavailable — source selected";
  }
});

void (async () => {
  await app.connect();
  const ctx = app.getHostContext();
  if (ctx?.theme) {
    applyDocumentTheme(ctx.theme);
    document.documentElement.style.colorScheme = ctx.theme;
  }
  if (ctx?.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
  statusEl.textContent = "Connected";
})();
