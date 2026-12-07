#!/usr/bin/env node
/**
 * Backend-neutral reference mock MCP server (pure Node stdlib — zero Rails/Ruby).
 * Serves the exact compiled `apps/mcp-editor/dist/editor-v1.html` unchanged and
 * implements the portable v1 wysiwyg.md tool contract (`create_document`,
 * `list_documents`, `get_document`, `open_document`, `update_document`,
 * `rename_document`, `delete_document`) with atomic optimistic revision checks.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_BUNDLE_PATH = path.resolve(__dirname, "../../apps/mcp-editor/dist/editor-v1.html");
const UI_URI = "ui://wysiwyg/editor-v1.html";
const UI_MIME = "text/html;profile=mcp-app";
const MAX_MARKDOWN_BYTES = 256 * 1024;
const MAX_TITLE_CHARS = 200;

export function createMockNonRailsMcpServer({ bundlePath = DEFAULT_BUNDLE_PATH } = {}) {
  if (!fs.existsSync(bundlePath)) {
    throw new Error(`Compiled MCP editor bundle not found at ${bundlePath}. Run npm run build:mcp first.`);
  }

  const docs = new Map();

  function seedDocument({ id = crypto.randomUUID(), title, markdown = "" }) {
    const doc = {
      id,
      title,
      markdown,
      revision: 1,
      updated_at: new Date().toISOString()
    };
    docs.set(id, doc);
    return { ...doc };
  }

  function domainError(code, message, currentRevision) {
    const error = { code, message };
    if (currentRevision !== undefined) {
      error.current_revision = currentRevision;
    }
    return {
      isError: true,
      content: [{ type: "text", text: `${code}: ${message}` }],
      structuredContent: { error }
    };
  }

  function validateTitle(title) {
    if (typeof title !== "string" || title.trim().length === 0) {
      return "Title must not be blank";
    }
    if ([...title].length > MAX_TITLE_CHARS || title.length > MAX_TITLE_CHARS) {
      return `Title exceeds ${MAX_TITLE_CHARS} characters`;
    }
    return null;
  }

  function validateMarkdown(markdown) {
    if (typeof markdown !== "string") {
      return { code: "invalid_input", message: "Markdown must be a string" };
    }
    const bytes = Buffer.byteLength(markdown, "utf8");
    if (bytes > MAX_MARKDOWN_BYTES) {
      return { code: "too_large", message: `Markdown exceeds ${MAX_MARKDOWN_BYTES} UTF-8 bytes` };
    }
    return null;
  }

  function handleToolCall(name, args = {}) {
    switch (name) {
      case "create_document": {
        const titleErr = validateTitle(args.title);
        if (titleErr) return domainError("invalid_input", titleErr);
        const markdown = args.markdown ?? "";
        const mdErr = validateMarkdown(markdown);
        if (mdErr) return domainError(mdErr.code, mdErr.message);

        const doc = seedDocument({ title: args.title.trim(), markdown });
        return {
          content: [{ type: "text", text: `Created "${doc.title}" (${doc.id}) at revision 1.` }],
          structuredContent: { document: doc }
        };
      }
      case "list_documents": {
        const limit = args.limit ?? 20;
        if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
          return domainError("invalid_input", "limit must be between 1 and 50");
        }
        const sorted = [...docs.values()]
          .sort((a, b) => b.updated_at.localeCompare(a.updated_at) || b.id.localeCompare(a.id))
          .slice(0, limit)
          .map(({ id, title, revision, updated_at }) => ({ id, title, revision, updated_at }));
        return {
          content: [{ type: "text", text: `Listed ${sorted.length} document(s).` }],
          structuredContent: { documents: sorted, next_cursor: null }
        };
      }
      case "get_document":
      case "open_document": {
        const doc = docs.get(String(args.id ?? ""));
        if (!doc) return domainError("not_found", "Document not found");
        return {
          content: [
            {
              type: "text",
              text: `# ${doc.title} (revision ${doc.revision})\n\n${doc.markdown}`
            }
          ],
          structuredContent: { document: { ...doc } }
        };
      }
      case "update_document": {
        const doc = docs.get(String(args.id ?? ""));
        if (!doc) return domainError("not_found", "Document not found");
        if (!Number.isSafeInteger(args.expected_revision) || args.expected_revision < 1) {
          return domainError("invalid_input", "expected_revision must be an integer >= 1");
        }
        const mdErr = validateMarkdown(args.markdown);
        if (mdErr) return domainError(mdErr.code, mdErr.message);

        if (args.expected_revision !== doc.revision) {
          return domainError("conflict", "Document changed", doc.revision);
        }
        if (args.markdown === doc.markdown) {
          return {
            content: [{ type: "text", text: `No changes for "${doc.title}" (revision ${doc.revision}).` }],
            structuredContent: { document: { ...doc } }
          };
        }
        const updated = {
          ...doc,
          markdown: args.markdown,
          revision: doc.revision + 1,
          updated_at: new Date().toISOString()
        };
        docs.set(updated.id, updated);
        return {
          content: [{ type: "text", text: `Updated "${updated.title}" to revision ${updated.revision}.` }],
          structuredContent: { document: { ...updated } }
        };
      }
      case "rename_document": {
        const doc = docs.get(String(args.id ?? ""));
        if (!doc) return domainError("not_found", "Document not found");
        const titleErr = validateTitle(args.title);
        if (titleErr) return domainError("invalid_input", titleErr);
        if (args.expected_revision !== doc.revision) {
          return domainError("conflict", "Document changed", doc.revision);
        }
        const trimmed = args.title.trim();
        const updated =
          trimmed === doc.title
            ? { ...doc }
            : {
                ...doc,
                title: trimmed,
                revision: doc.revision + 1,
                updated_at: new Date().toISOString()
              };
        docs.set(updated.id, updated);
        return {
          content: [{ type: "text", text: `Renamed to "${updated.title}" (revision ${updated.revision}).` }],
          structuredContent: { document: { ...updated } }
        };
      }
      case "delete_document": {
        if (args.confirm !== true) {
          return domainError("invalid_input", "Permanent deletion requires confirm: true");
        }
        const doc = docs.get(String(args.id ?? ""));
        if (!doc) return domainError("not_found", "Document not found");
        if (args.expected_revision !== doc.revision) {
          return domainError("conflict", "Document changed", doc.revision);
        }
        docs.delete(doc.id);
        return {
          content: [{ type: "text", text: `Permanently deleted document ${doc.id}.` }],
          structuredContent: { id: doc.id, deleted: true }
        };
      }
      // Downstream custom-schema example tools demonstrating @wysiwyg-md/mcp-adapter configurability
      case "custom_fetch_article": {
        const doc = docs.get(String(args.article_id ?? ""));
        if (!doc) {
          return {
            isError: true,
            content: [{ type: "text", text: "not_found: Article not found" }],
            structuredContent: {
              service_error: { status: "not_found", detail: "Article not found" }
            }
          };
        }
        return {
          content: [{ type: "text", text: doc.markdown }],
          structuredContent: {
            article: {
              article_id: doc.id,
              headline: doc.title,
              body_markdown: doc.markdown,
              lock_version: doc.revision,
              edited_at: doc.updated_at
            }
          }
        };
      }
      case "custom_save_article": {
        const doc = docs.get(String(args.article_id ?? ""));
        if (!doc) {
          return {
            isError: true,
            content: [{ type: "text", text: "not_found: Article not found" }],
            structuredContent: {
              service_error: { status: "not_found", detail: "Article not found" }
            }
          };
        }
        if (!Number.isSafeInteger(args.expected_lock_version) || args.expected_lock_version < 1) {
          return {
            isError: true,
            content: [{ type: "text", text: "invalid_input: expected_lock_version must be >= 1" }],
            structuredContent: {
              service_error: { status: "invalid_input", detail: "expected_lock_version must be >= 1" }
            }
          };
        }
        const mdErr = validateMarkdown(args.body_markdown);
        if (mdErr) {
          return {
            isError: true,
            content: [{ type: "text", text: `${mdErr.code}: ${mdErr.message}` }],
            structuredContent: {
              service_error: { status: mdErr.code, detail: mdErr.message }
            }
          };
        }
        if (args.expected_lock_version !== doc.revision) {
          return {
            isError: true,
            content: [{ type: "text", text: "conflict: Article lock_version changed" }],
            structuredContent: {
              service_error: {
                status: "conflict",
                detail: "Article lock_version changed",
                current_lock_version: doc.revision
              }
            }
          };
        }
        const updated =
          args.body_markdown === doc.markdown
            ? { ...doc }
            : {
                ...doc,
                markdown: args.body_markdown,
                revision: doc.revision + 1,
                updated_at: new Date().toISOString()
              };
        docs.set(updated.id, updated);
        return {
          content: [{ type: "text", text: `Saved "${updated.title}" at lock_version ${updated.revision}.` }],
          structuredContent: {
            article: {
              article_id: updated.id,
              headline: updated.title,
              body_markdown: updated.markdown,
              lock_version: updated.revision,
              edited_at: updated.updated_at
            }
          }
        };
      }
      default:
        throw Object.assign(new Error(`Unknown tool: ${name}`), { code: -32602 });
    }
  }

  const httpServer = http.createServer((req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Accept, Authorization");

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method !== "POST" || req.url !== "/mcp") {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "not_found" }));
      return;
    }

    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      let rpc;
      try {
        rpc = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }));
        return;
      }

      try {
        let result;
        if (rpc.method === "resources/read") {
          if (rpc.params?.uri !== UI_URI) {
            throw Object.assign(new Error("Resource not found"), { code: -32602 });
          }
          result = {
            contents: [
              {
                uri: UI_URI,
                mimeType: UI_MIME,
                text: fs.readFileSync(bundlePath, "utf8"),
                _meta: { ui: { csp: {}, prefersBorder: true } }
              }
            ]
          };
        } else if (rpc.method === "tools/call") {
          result = handleToolCall(rpc.params?.name, rpc.params?.arguments ?? {});
        } else if (rpc.method === "ping") {
          result = {};
        } else {
          throw Object.assign(new Error(`Method not found: ${rpc.method}`), { code: -32601 });
        }

        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result }));
      } catch (err) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: rpc.id,
            error: {
              code: err.code ?? -32603,
              message: err.message ?? "Internal error"
            }
          })
        );
      }
    });
  });

  return { httpServer, seedDocument, docs };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.MOCK_MCP_PORT ?? "45679");
  const { httpServer, seedDocument } = createMockNonRailsMcpServer();
  const seeded = seedDocument({
    id: "non-rails-doc-1",
    title: "Non-Rails Portable Bundle Verification",
    markdown: "# Served Without Ruby or Rails\n\nThis document uses the exact same `editor-v1.html` bundle.\n"
  });
  httpServer.listen(port, "127.0.0.1", () => {
    console.log(`MOCK_MCP_READY http://127.0.0.1:${port}/mcp doc=${seeded.id}`);
  });
}
