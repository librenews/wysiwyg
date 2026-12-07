import { WysiwygMarkdownEditor } from "@wysiwyg-md/editor";
import { connectMcpEditorBridge, type McpEditorBridgeOptions } from "@wysiwyg-md/mcp-adapter";

export interface RuntimeMcpEditorConfig {
  appName?: string;
  appVersion?: string;
  getToolName?: string;
  updateToolName?: string;
  idArgumentName?: string;
  markdownArgumentName?: string;
  expectedRevisionArgumentName?: string;
  staticArguments?: Record<string, unknown>;
  autosaveDelayMs?: number;
  maxMarkdownBytes?: number;
}

declare global {
  interface Window {
    __WYSIWYG_MD_MCP_CONFIG__?: RuntimeMcpEditorConfig;
  }
}

const runtimeConfig: RuntimeMcpEditorConfig = window.__WYSIWYG_MD_MCP_CONFIG__ ?? {};

const pageStyle = document.createElement("style");
pageStyle.textContent = `
  html, body {
    margin: 0;
    padding: 0;
    background: var(--color-background-primary, Canvas);
    color: var(--color-text-primary, CanvasText);
    font-family: var(--font-sans, system-ui, -apple-system, sans-serif);
  }
  #mcp-editor-root {
    padding: 6px;
  }
  .mcp-status-card {
    padding: 16px;
    border-radius: 8px;
    border: 1px solid var(--color-border-primary, #8884);
    font-size: 0.9rem;
    line-height: 1.45;
  }
  .mcp-status-card[data-error="true"] {
    border-color: var(--color-border-danger, #b3261e);
    color: var(--color-text-danger, #b3261e);
  }
`;
document.head.append(pageStyle);

const root = document.getElementById("mcp-editor-root")!;
const statusCard = document.createElement("div");
statusCard.className = "mcp-status-card";
statusCard.dataset.testid = "mcp-initial-status";
statusCard.setAttribute("role", "status");
statusCard.textContent = "Connecting to MCP Apps host…";
root.append(statusCard);

let editor: WysiwygMarkdownEditor | null = null;
let latestHostCaps = {
  canFullscreen: false,
  isFullscreen: false,
  canOpenLinks: false
};

const bridgeOptions: McpEditorBridgeOptions = {
  appInfo: {
    name: runtimeConfig.appName ?? "wysiwyg.md",
    version: runtimeConfig.appVersion ?? "0.1.0"
  },
  getToolName: runtimeConfig.getToolName,
  updateToolName: runtimeConfig.updateToolName,
  idArgumentName: runtimeConfig.idArgumentName,
  markdownArgumentName: runtimeConfig.markdownArgumentName,
  expectedRevisionArgumentName: runtimeConfig.expectedRevisionArgumentName,
  staticArguments: runtimeConfig.staticArguments,
  maxMarkdownBytes: runtimeConfig.maxMarkdownBytes
};

void (async () => {
  try {
    const bridge = await connectMcpEditorBridge(
      {
        onLoadingDocument: () => {
          if (!editor) {
            statusCard.textContent = "Loading document…";
          }
        },
        onInitialDocument: async (doc) => {
          if (!editor) {
            statusCard.remove();
            editor = new WysiwygMarkdownEditor({
              container: root,
              adapter: bridge.adapter,
              initialDocument: doc,
              autosaveDelayMs: runtimeConfig.autosaveDelayMs ?? 1000,
              maxMarkdownBytes: runtimeConfig.maxMarkdownBytes,
              hostCapabilities: {
                canFullscreen: latestHostCaps.canFullscreen,
                isFullscreen: latestHostCaps.isFullscreen,
                onToggleFullscreen: () => bridge.toggleFullscreen(),
                onOpenExternalLink: async (url) => {
                  await bridge.openExternalLink(url);
                }
              }
            });
          } else {
            await editor.setDocument(doc);
          }
        },
        onInitialError: (err) => {
          if (!editor) {
            statusCard.dataset.error = "true";
            statusCard.setAttribute("role", "alert");
            statusCard.textContent = `Unable to open document (${err.code}): ${err.message}`;
          }
        },
        onHostCapabilitiesChange: (caps) => {
          latestHostCaps = caps;
          editor?.updateHostCapabilities({
            canFullscreen: caps.canFullscreen,
            isFullscreen: caps.isFullscreen
          });
        },
        onTeardown: async () => {
          if (editor) {
            await editor.flushForTeardown();
            await editor.destroy();
            editor = null;
          }
        }
      },
      bridgeOptions
    );

    if (!editor && statusCard.isConnected && statusCard.dataset.error !== "true") {
      statusCard.textContent = "Waiting for document from MCP host…";
    }
  } catch (err) {
    statusCard.dataset.error = "true";
    statusCard.setAttribute("role", "alert");
    statusCard.textContent =
      err instanceof Error ? `Host connection failed: ${err.message}` : "Host connection failed";
  }
})();
