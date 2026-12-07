#!/usr/bin/env node
/**
 * Runnable non-Rails downstream integration example + conformance test.
 *
 * Demonstrates an independent application with its own MCP tool names and payload
 * shapes (`custom_fetch_article` / `custom_save_article`) configuring
 * `@wysiwyg-md/mcp-adapter` and verifying 100% contract compliance using
 * `@wysiwyg-md/document-protocol/conformance` — with zero Ruby or Rails dependency.
 *
 * Run with:
 *   npm run build
 *   node --test examples/non-rails-integration/custom-adapter-example.mjs
 */
import { after, before, describe, it } from "node:test";
import net from "node:net";
import { DocumentProtocolError } from "@wysiwyg-md/document-protocol";
import { registerDocumentAdapterConformanceTests } from "@wysiwyg-md/document-protocol/conformance";
import { McpDocumentAdapter } from "@wysiwyg-md/mcp-adapter";
import { createMockNonRailsMcpServer } from "./mock-mcp-server.mjs";

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (addr && typeof addr === "object") {
        const port = addr.port;
        srv.close(() => resolve(port));
      } else {
        reject(new Error("Unable to allocate loopback port"));
      }
    });
    srv.on("error", reject);
  });
}

describe("Downstream non-Rails MCP server + configured McpDocumentAdapter conformance", () => {
  let server;
  let seedDocument;
  let mcpUrl = "";

  before(async () => {
    const port = await getFreePort();
    const mock = createMockNonRailsMcpServer();
    server = mock.httpServer;
    seedDocument = mock.seedDocument;
    mcpUrl = `http://127.0.0.1:${port}/mcp`;
    await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  function createHttpToolCaller() {
    return {
      async callServerTool({ name, arguments: args }) {
        const resp = await fetch(mcpUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: Date.now(),
            method: "tools/call",
            params: { name, arguments: args ?? {} }
          })
        });
        const payload = await resp.json();
        if (payload.error || !payload.result) {
          throw new Error(payload.error?.message ?? `HTTP ${resp.status}`);
        }
        return payload.result;
      }
    };
  }

  registerDocumentAdapterConformanceTests(it, {
    createFixture: async (seed) => {
      const seeded = seedDocument({
        id: seed.id,
        title: seed.title,
        markdown: seed.markdown
      });
      const client = createHttpToolCaller();

      // Configure McpDocumentAdapter for a downstream server's custom tool names & schema
      const adapter = new McpDocumentAdapter({
        client,
        getToolName: "custom_fetch_article",
        updateToolName: "custom_save_article",
        idArgumentName: "article_id",
        markdownArgumentName: "body_markdown",
        expectedRevisionArgumentName: "expected_lock_version",
        extractDocument: (result) => {
          const article = result.structuredContent?.article;
          return {
            id: article?.article_id,
            title: article?.headline,
            markdown: article?.body_markdown,
            revision: article?.lock_version,
            updated_at: article?.edited_at
          };
        },
        extractError: (result) => {
          const err = result.structuredContent?.service_error;
          if (!err) return null;
          return new DocumentProtocolError({
            code: err.status ?? "unknown",
            message: err.detail ?? "Downstream service error",
            currentRevision: err.current_lock_version
          });
        }
      });

      return {
        adapter,
        seeded,
        missingId: "missing-downstream-article-id",
        advanceExternally: async (id, nextMarkdown) => {
          const current = await adapter.load(id);
          return adapter.save({
            id,
            markdown: nextMarkdown,
            expected_revision: current.revision
          });
        }
      };
    }
  });
});
