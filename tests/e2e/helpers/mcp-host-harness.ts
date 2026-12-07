import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
import type { CallToolResult } from "@modelcontextprotocol/client";

interface HostBridgeInit {
  iframe: HTMLIFrameElement;
  rpcProxyUrl: string;
  initialResult: CallToolResult & {
    structuredContent?: { document?: { id: string } };
  };
}

declare global {
  interface Window {
    __createMcpHostBridge: (opts: HostBridgeInit) => Promise<void>;
    __deliverInitialToolResult: () => Promise<void>;
    __setArtificialSaveDelayMs: (ms: number) => void;
    __mcpHostBridge: AppBridge;
    __mcpHostEvents: {
      initialized: boolean;
      displayMode: "inline" | "fullscreen";
      openedLinks: string[];
      toolCalls: Array<{ name: string; args: Record<string, unknown> }>;
      sizes: Array<{ width?: number; height?: number }>;
    };
  }
}

let artificialSaveDelayMs = 0;
window.__setArtificialSaveDelayMs = (ms: number) => {
  artificialSaveDelayMs = ms;
};

window.__createMcpHostBridge = async ({ iframe, rpcProxyUrl, initialResult }) => {
  const events: Window["__mcpHostEvents"] = {
    initialized: false,
    displayMode: "inline",
    openedLinks: [],
    toolCalls: [],
    sizes: []
  };

  const callServerTool = async (name: string, args: Record<string, unknown>): Promise<CallToolResult> => {
    if (name === "update_document" && artificialSaveDelayMs > 0) {
      await new Promise((r) => setTimeout(r, artificialSaveDelayMs));
    }
    const resp = await fetch(rpcProxyUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: Date.now(),
        method: "tools/call",
        params: { name, arguments: args }
      })
    });
    const payload = (await resp.json()) as { result?: CallToolResult; error?: { message?: string } };
    if (payload.error || !payload.result) {
      throw new Error(payload.error?.message ?? `HTTP ${resp.status} JSON-RPC failure`);
    }
    return payload.result;
  };

  const bridge = new AppBridge(
    null,
    { name: "WysiwygPlaywrightHost", version: "1.0.0" },
    { serverTools: {}, openLinks: {} },
    {
      hostContext: {
        theme: "light",
        platform: "web",
        displayMode: "inline",
        availableDisplayModes: ["inline", "fullscreen"]
      }
    }
  );

  bridge.oncalltool = async (params) => {
    const args = (params.arguments as Record<string, unknown>) ?? {};
    events.toolCalls.push({ name: params.name, args });
    return await callServerTool(params.name, args);
  };

  bridge.onrequestdisplaymode = async (params) => {
    const mode = params.mode === "fullscreen" ? "fullscreen" : "inline";
    events.displayMode = mode;
    return { mode };
  };

  bridge.onopenlink = async (params) => {
    events.openedLinks.push(params.url);
    return {};
  };

  bridge.addEventListener("sizechange", (size) => {
    events.sizes.push(size);
  });

  let resolveInit!: () => void;
  const initPromise = new Promise<void>((r) => {
    resolveInit = r;
  });

  bridge.addEventListener("initialized", () => {
    events.initialized = true;
    resolveInit();
  });

  const transport = new PostMessageTransport(iframe.contentWindow!, iframe.contentWindow!);
  await bridge.connect(transport);

  window.__mcpHostBridge = bridge;
  window.__mcpHostEvents = events;
  window.__deliverInitialToolResult = async () => {
    await initPromise;
    await bridge.sendToolInput({
      arguments: { id: initialResult.structuredContent?.document?.id ?? "" }
    });
    await bridge.sendToolResult(initialResult);
  };
};
