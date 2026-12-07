import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
  type McpUiHostContext
} from "@modelcontextprotocol/ext-apps";
import type { CallToolResult } from "@modelcontextprotocol/client";
import {
  DocumentProtocolError,
  MAX_MARKDOWN_BYTES,
  normalizeUnknownError,
  parseStructuredToolError,
  validateDocumentId,
  validateMarkdownDocument,
  validateSaveDocumentInput,
  validateSingleDocumentResult,
  type DocumentAdapter,
  type MarkdownDocument,
  type SaveDocumentInput
} from "@wysiwyg-md/document-protocol";

export interface McpToolCaller {
  callServerTool(params: {
    name: string;
    arguments?: Record<string, unknown>;
  }): Promise<CallToolResult>;
}

export type ToolResultLike = Pick<CallToolResult, "isError" | "structuredContent" | "content">;

export interface McpAdapterToolMappingOptions {
  /**
   * Server tool name invoked by `load(id)` / Refresh. Defaults to `"get_document"`.
   */
  getToolName?: string;
  /**
   * Server tool name invoked by `save(...)`. Defaults to `"update_document"`.
   */
  updateToolName?: string;
  /**
   * Argument key carrying the document identifier in default load/save requests
   * and initial `toolinput` extraction. Defaults to `"id"`.
   */
  idArgumentName?: string;
  /**
   * Argument key carrying the UTF-8 Markdown string in default save requests.
   * Defaults to `"markdown"`.
   */
  markdownArgumentName?: string;
  /**
   * Argument key carrying the optimistic revision integer in default save requests.
   * Defaults to `"expected_revision"`.
   */
  expectedRevisionArgumentName?: string;
  /**
   * Optional fixed arguments merged into default load/save tool invocations.
   */
  staticArguments?: Readonly<Record<string, unknown>>;
  /**
   * Maximum allowed UTF-8 Markdown byte length. Defaults to 262,144 (256 KiB).
   */
  maxMarkdownBytes?: number;
  /**
   * Custom builder for `load(id)` tool arguments. Overrides `idArgumentName` / `staticArguments` when set.
   */
  buildLoadArguments?: (
    id: string,
    context?: Readonly<Record<string, unknown>>
  ) => Record<string, unknown>;
  /**
   * Custom builder for `save(input)` tool arguments. Overrides `*ArgumentName` / `staticArguments` when set.
   */
  buildSaveArguments?: (
    input: SaveDocumentInput,
    context?: Readonly<Record<string, unknown>>
  ) => Record<string, unknown>;
  /**
   * Custom extractor mapping a downstream MCP tool response into a `MarkdownDocument`.
   * Returned objects are always validated via `validateMarkdownDocument` and checked against `expectedId`.
   */
  extractDocument?: (result: ToolResultLike, expectedId?: string) => unknown;
  /**
   * Custom error mapper invoked when `result.isError` is true before falling back to
   * standard `{ error: { code, message, current_revision } }` parsing.
   */
  extractError?: (result: ToolResultLike) => DocumentProtocolError | null;
}

export interface McpDocumentAdapterOptions extends McpAdapterToolMappingOptions {
  client: McpToolCaller;
  initialContext?: Readonly<Record<string, unknown>>;
}

export class McpDocumentAdapter implements DocumentAdapter {
  private readonly client: McpToolCaller;
  private readonly getToolName: string;
  private readonly updateToolName: string;
  private readonly idArgumentName: string;
  private readonly markdownArgumentName: string;
  private readonly expectedRevisionArgumentName: string;
  private readonly staticArguments: Readonly<Record<string, unknown>> | undefined;
  private readonly maxMarkdownBytes: number;
  private readonly customBuildLoadArguments: McpAdapterToolMappingOptions["buildLoadArguments"];
  private readonly customBuildSaveArguments: McpAdapterToolMappingOptions["buildSaveArguments"];
  private readonly customExtractDocument: McpAdapterToolMappingOptions["extractDocument"];
  private readonly customExtractError: McpAdapterToolMappingOptions["extractError"];
  private requestContext: Readonly<Record<string, unknown>> | undefined;

  constructor(options: McpDocumentAdapterOptions) {
    this.client = options.client;
    this.getToolName = options.getToolName ?? "get_document";
    this.updateToolName = options.updateToolName ?? "update_document";
    this.idArgumentName = options.idArgumentName ?? "id";
    this.markdownArgumentName = options.markdownArgumentName ?? "markdown";
    this.expectedRevisionArgumentName = options.expectedRevisionArgumentName ?? "expected_revision";
    this.staticArguments = options.staticArguments ? { ...options.staticArguments } : undefined;
    this.maxMarkdownBytes = options.maxMarkdownBytes ?? MAX_MARKDOWN_BYTES;
    this.customBuildLoadArguments = options.buildLoadArguments;
    this.customBuildSaveArguments = options.buildSaveArguments;
    this.customExtractDocument = options.extractDocument;
    this.customExtractError = options.extractError;
    this.requestContext = options.initialContext ? { ...options.initialContext } : undefined;
  }

  setRequestContext(context: Readonly<Record<string, unknown>> | undefined): void {
    this.requestContext = context ? { ...context } : undefined;
  }

  getRequestContext(): Readonly<Record<string, unknown>> | undefined {
    return this.requestContext;
  }

  parseToolResult(result: ToolResultLike, expectedId?: string): MarkdownDocument {
    return extractValidatedDocumentFromToolResult(result, expectedId, {
      maxMarkdownBytes: this.maxMarkdownBytes,
      extractDocument: this.customExtractDocument,
      extractError: this.customExtractError
    });
  }

  async load(rawId: string): Promise<MarkdownDocument> {
    const id = validateDocumentId(rawId);
    const args = this.customBuildLoadArguments
      ? this.customBuildLoadArguments(id, this.requestContext)
      : {
          ...(this.staticArguments ?? {}),
          ...(this.requestContext ?? {}),
          [this.idArgumentName]: id
        };

    let result: CallToolResult;
    try {
      result = await this.client.callServerTool({
        name: this.getToolName,
        arguments: args
      });
    } catch (err) {
      throw normalizeUnknownError(err);
    }
    return this.parseToolResult(result, id);
  }

  async save(rawInput: SaveDocumentInput): Promise<MarkdownDocument> {
    const input = validateSaveDocumentInput(rawInput, {
      maxMarkdownBytes: this.maxMarkdownBytes
    });
    const args = this.customBuildSaveArguments
      ? this.customBuildSaveArguments(input, this.requestContext)
      : {
          ...(this.staticArguments ?? {}),
          ...(this.requestContext ?? {}),
          [this.idArgumentName]: input.id,
          [this.markdownArgumentName]: input.markdown,
          [this.expectedRevisionArgumentName]: input.expected_revision
        };

    let result: CallToolResult;
    try {
      result = await this.client.callServerTool({
        name: this.updateToolName,
        arguments: args
      });
    } catch (err) {
      throw normalizeUnknownError(err);
    }
    return this.parseToolResult(result, input.id);
  }
}

export function extractValidatedDocumentFromToolResult(
  result: ToolResultLike,
  expectedId?: string,
  options?: Pick<McpAdapterToolMappingOptions, "maxMarkdownBytes" | "extractDocument" | "extractError">
): MarkdownDocument {
  if (result.isError) {
    const customErr = options?.extractError?.(result);
    if (customErr) {
      throw customErr;
    }
    const structuredErr = parseStructuredToolError(result.structuredContent);
    if (structuredErr) {
      throw structuredErr;
    }
    const textMessage = extractFallbackText(result.content) ?? "MCP tool execution failed";
    throw mapFallbackTextToError(textMessage);
  }

  if (options?.extractDocument) {
    const candidate = options.extractDocument(result, expectedId);
    const validated = validateMarkdownDocument(candidate, {
      maxMarkdownBytes: options.maxMarkdownBytes ?? MAX_MARKDOWN_BYTES
    });
    if (expectedId !== undefined && validated.id !== expectedId) {
      throw new DocumentProtocolError({
        code: "invalid_input",
        message: `Mismatched document ID in tool result (expected ${expectedId}, got ${validated.id})`
      });
    }
    return validated;
  }

  if (!result.structuredContent) {
    throw new DocumentProtocolError({
      code: "invalid_input",
      message: "MCP tool response did not include structuredContent"
    });
  }

  if (
    options?.maxMarkdownBytes !== undefined &&
    options.maxMarkdownBytes !== MAX_MARKDOWN_BYTES
  ) {
    const sc = result.structuredContent as Record<string, unknown>;
    if (typeof sc !== "object" || sc === null || Object.keys(sc).length !== 1 || !("document" in sc)) {
      throw new DocumentProtocolError({
        code: "invalid_input",
        message: "Expected structured result { document }"
      });
    }
    const doc = validateMarkdownDocument(sc.document, {
      maxMarkdownBytes: options.maxMarkdownBytes
    });
    if (expectedId !== undefined && doc.id !== expectedId) {
      throw new DocumentProtocolError({
        code: "invalid_input",
        message: `Mismatched document ID in tool result (expected ${expectedId}, got ${doc.id})`
      });
    }
    return doc;
  }

  const validated = validateSingleDocumentResult(result.structuredContent, expectedId);
  return validated.document;
}

function extractFallbackText(content: unknown): string | null {
  if (!Array.isArray(content)) return null;
  for (const block of content) {
    if (
      typeof block === "object" &&
      block !== null &&
      (block as { type?: unknown }).type === "text" &&
      typeof (block as { text?: unknown }).text === "string"
    ) {
      return (block as { text: string }).text;
    }
  }
  return null;
}

function mapFallbackTextToError(message: string): DocumentProtocolError {
  const lower = message.toLowerCase();
  if (lower.includes("not found")) {
    return new DocumentProtocolError({ code: "not_found", message });
  }
  if (lower.includes("conflict")) {
    return new DocumentProtocolError({ code: "conflict", message });
  }
  if (lower.includes("insufficient") || lower.includes("forbidden") || lower.includes("scope")) {
    return new DocumentProtocolError({ code: "forbidden", message });
  }
  if (lower.includes("unauthenticated") || lower.includes("unauthorized")) {
    return new DocumentProtocolError({ code: "unauthenticated", message });
  }
  if (lower.includes("large") || lower.includes("262144") || lower.includes("256")) {
    return new DocumentProtocolError({ code: "too_large", message });
  }
  if (lower.includes("invalid") || lower.includes("missing required")) {
    return new DocumentProtocolError({ code: "invalid_input", message });
  }
  return new DocumentProtocolError({ code: "unknown", message });
}

export interface InitialToolInputExtraction {
  id: string | null;
  context?: Record<string, unknown>;
}

export interface McpEditorBridgeOptions extends McpAdapterToolMappingOptions {
  /**
   * App metadata advertised during `ui/initialize`. Defaults to `{ name: "wysiwyg.md", version: "0.1.0" }`.
   */
  appInfo?: {
    name: string;
    version: string;
  };
  /**
   * Automatic iframe height reporting to host. Defaults to `true`.
   */
  autoResize?: boolean;
  /**
   * Custom extractor for the initial UI-opening tool's input arguments (e.g. `open_document` or a
   * downstream `open_post` tool). May also return `context` keys forwarded to subsequent `load`/`save` calls.
   */
  extractInitialRequest?: (
    toolInputArguments: Record<string, unknown> | undefined
  ) => InitialToolInputExtraction;
}

export interface McpEditorBridgeCallbacks {
  onLoadingDocument?: (requestedId: string | null) => void;
  onInitialDocument: (doc: MarkdownDocument) => void | Promise<void>;
  onInitialError: (error: DocumentProtocolError) => void;
  onHostCapabilitiesChange?: (caps: {
    canFullscreen: boolean;
    isFullscreen: boolean;
    canOpenLinks: boolean;
  }) => void;
  onTeardown?: () => Promise<void> | void;
}

export interface ConnectedMcpEditorBridge {
  app: App;
  adapter: McpDocumentAdapter;
  toggleFullscreen: () => Promise<boolean>;
  openExternalLink: (url: string) => Promise<boolean>;
}

function applyHostStyling(ctx: Partial<McpUiHostContext> | undefined): void {
  if (!ctx) return;
  if (ctx.theme === "light" || ctx.theme === "dark") {
    applyDocumentTheme(ctx.theme);
    document.documentElement.style.colorScheme = ctx.theme;
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
}

export async function connectMcpEditorBridge(
  callbacks: McpEditorBridgeCallbacks,
  options?: McpEditorBridgeOptions
): Promise<ConnectedMcpEditorBridge> {
  const appInfo = options?.appInfo ?? { name: "wysiwyg.md", version: "0.1.0" };
  const idArgKey = options?.idArgumentName ?? "id";

  const app = new App(
    appInfo,
    {},
    { autoResize: options?.autoResize ?? true }
  );
  const adapter = new McpDocumentAdapter({
    ...options,
    client: app
  });

  let requestedDocumentId: string | null = null;

  const notifyHostCaps = () => {
    const ctx = app.getHostContext();
    const hostCaps = app.getHostCapabilities();
    const canFullscreen = Boolean(ctx?.availableDisplayModes?.includes("fullscreen"));
    const isFullscreen = ctx?.displayMode === "fullscreen";
    const canOpenLinks = Boolean(hostCaps?.openLinks);
    callbacks.onHostCapabilitiesChange?.({ canFullscreen, isFullscreen, canOpenLinks });
  };

  // Register one-shot & lifecycle handlers BEFORE connect() per installed SDK rules
  app.addEventListener("toolinput", (params) => {
    const rawArgs = params.arguments as Record<string, unknown> | undefined;
    if (options?.extractInitialRequest) {
      const extracted = options.extractInitialRequest(rawArgs);
      requestedDocumentId = extracted.id;
      adapter.setRequestContext(extracted.context);
    } else {
      const rawId = rawArgs?.[idArgKey];
      requestedDocumentId = typeof rawId === "string" && rawId.length > 0 ? rawId : null;
    }
    callbacks.onLoadingDocument?.(requestedDocumentId);
  });

  app.addEventListener("toolresult", (params) => {
    void (async () => {
      try {
        if (!params.isError && !params.structuredContent && requestedDocumentId) {
          const loaded = await adapter.load(requestedDocumentId);
          await callbacks.onInitialDocument(loaded);
          return;
        }
        const doc = adapter.parseToolResult(
          params,
          requestedDocumentId ?? undefined
        );
        await callbacks.onInitialDocument(doc);
      } catch (err) {
        callbacks.onInitialError(normalizeUnknownError(err));
      }
    })();
  });

  app.addEventListener("toolcancelled", (params) => {
    callbacks.onInitialError(
      new DocumentProtocolError({
        code: "unavailable",
        message: params.reason ? `Operation cancelled: ${params.reason}` : "Operation cancelled by host"
      })
    );
  });

  app.addEventListener("hostcontextchanged", (ctx) => {
    applyHostStyling(ctx);
    notifyHostCaps();
  });

  app.onteardown = async () => {
    try {
      await callbacks.onTeardown?.();
    } catch {
      // Best-effort flush only; never block host teardown on a failing save
    }
    return {};
  };

  await app.connect();
  applyHostStyling(app.getHostContext());
  notifyHostCaps();

  return {
    app,
    adapter,
    toggleFullscreen: async () => {
      const ctx = app.getHostContext();
      if (!ctx?.availableDisplayModes?.includes("fullscreen")) {
        return false;
      }
      const target = ctx.displayMode === "fullscreen" ? "inline" : "fullscreen";
      const res = await app.requestDisplayMode({ mode: target });
      return res.mode === "fullscreen";
    },
    openExternalLink: async (rawUrl: string) => {
      if (!app.getHostCapabilities()?.openLinks) {
        return false;
      }
      let parsed: URL;
      try {
        parsed = new URL(rawUrl);
      } catch {
        return false;
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return false;
      }
      const res = await app.openLink({ url: parsed.toString() });
      return !res.isError;
    }
  };
}
