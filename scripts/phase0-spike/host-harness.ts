import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
import type { CallToolResult } from "@modelcontextprotocol/client";

interface SpikeBridgeInit {
  iframe: HTMLIFrameElement;
  mcpUrl: string;
  accessToken: string;
  initialResult: CallToolResult & {
    structuredContent?: { document?: { id: string } };
  };
}

declare global {
  interface Window {
    __createSpikeHostBridge: (opts: SpikeBridgeInit) => Promise<void>;
    __deliverInitialResult: () => Promise<void>;
    __spikeBridge: AppBridge;
    __spikeEvents: {
      initialized: boolean;
      sizes: Array<{ width?: number; height?: number }>;
      toolCalls: string[];
    };
  }
}

window.__createSpikeHostBridge = async ({ iframe, mcpUrl, accessToken, initialResult }) => {
  const events: Window["__spikeEvents"] = {
    initialized: false,
    sizes: [],
    toolCalls: []
  };

  const callMcpTool = async (name: string, args: Record<string, unknown>): Promise<CallToolResult> => {
    const resp = await fetch(mcpUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: Date.now(),
        method: "tools/call",
        params: { name, arguments: args }
      })
    });
    const payload = (await resp.json()) as { result?: CallToolResult; error?: { message?: string } };
    if (payload.error || !payload.result) {
      throw new Error(payload.error?.message ?? "JSON-RPC error");
    }
    return payload.result;
  };

  const bridge = new AppBridge(
    null,
    { name: "PlaywrightMcpAppsHost", version: "1.0.0" },
    { serverTools: {}, openLinks: {} },
    {
      hostContext: {
        theme: "light",
        platform: "web",
        displayMode: "inline",
        availableDisplayModes: ["inline"]
      }
    }
  );

  bridge.oncalltool = async (params) => {
    events.toolCalls.push(params.name);
    return await callMcpTool(params.name, (params.arguments as Record<string, unknown>) ?? {});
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

  window.__spikeBridge = bridge;
  window.__spikeEvents = events;
  window.__deliverInitialResult = async () => {
    await initPromise;
    await bridge.sendToolInput({
      arguments: { id: initialResult.structuredContent?.document?.id ?? "" }
    });
    await bridge.sendToolResult(initialResult);
  };
};
