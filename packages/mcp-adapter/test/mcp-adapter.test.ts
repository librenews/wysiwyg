import { describe, expect, it } from "vitest";
import {
  DocumentProtocolError,
  MAX_MARKDOWN_BYTES,
  utf8ByteLength,
  type MarkdownDocument
} from "@wysiwyg-md/document-protocol";
import { registerDocumentAdapterConformanceTests } from "@wysiwyg-md/document-protocol/conformance";
import { McpDocumentAdapter, type McpToolCaller } from "../src/index.js";

const SAMPLE_DOC: MarkdownDocument = {
  id: "550e8400-e29b-41d4-a716-446655440000",
  title: "MCP Adapter Test",
  markdown: "# Hello MCP\n",
  revision: 3,
  updated_at: "2026-12-07T15:00:00Z"
};

describe("@wysiwyg-md/mcp-adapter", () => {
  it("loads and saves valid documents via default v1 server tools", async () => {
    const calls: Array<{ name: string; arguments?: Record<string, unknown> }> = [];
    const client: McpToolCaller = {
      callServerTool: async (params) => {
        calls.push(params);
        if (params.name === "get_document") {
          return {
            content: [{ type: "text", text: "Loaded" }],
            structuredContent: { document: SAMPLE_DOC }
          };
        }
        return {
          content: [{ type: "text", text: "Updated" }],
          structuredContent: {
            document: {
              ...SAMPLE_DOC,
              markdown: String(params.arguments?.markdown ?? ""),
              revision: 4
            }
          }
        };
      }
    };

    const adapter = new McpDocumentAdapter({ client });
    const loaded = await adapter.load(SAMPLE_DOC.id);
    expect(loaded).toEqual(SAMPLE_DOC);

    const saved = await adapter.save({
      id: SAMPLE_DOC.id,
      markdown: "# Updated\n",
      expected_revision: 3
    });
    expect(saved.revision).toBe(4);
    expect(saved.markdown).toBe("# Updated\n");
    expect(calls.map((c) => c.name)).toEqual(["get_document", "update_document"]);
  });

  it("supports custom downstream tool names, argument keys, request context, and response/error mappers", async () => {
    const calls: Array<{ name: string; arguments?: Record<string, unknown> }> = [];
    const client: McpToolCaller = {
      callServerTool: async (params) => {
        calls.push(params);
        if (params.name === "workspace.fetch_entry") {
          return {
            content: [{ type: "text", text: "Fetched" }],
            structuredContent: {
              entry: {
                slug: String(params.arguments?.entry_slug),
                heading: "Downstream Entry",
                body_md: "# Downstream Markdown\n",
                lock_version: 7,
                modified_at: "2026-12-07T18:00:00Z"
              }
            }
          };
        }
        if (params.name === "workspace.save_entry") {
          return {
            content: [{ type: "text", text: "Saved" }],
            structuredContent: {
              entry: {
                slug: String(params.arguments?.entry_slug),
                heading: "Downstream Entry",
                body_md: String(params.arguments?.body_md ?? ""),
                lock_version: 8,
                modified_at: "2026-12-07T18:01:00Z"
              }
            }
          };
        }
        throw new Error(`Unexpected tool ${params.name}`);
      }
    };

    const adapter = new McpDocumentAdapter({
      client,
      getToolName: "workspace.fetch_entry",
      updateToolName: "workspace.save_entry",
      idArgumentName: "entry_slug",
      markdownArgumentName: "body_md",
      expectedRevisionArgumentName: "lock_version",
      staticArguments: { format: "gfm" },
      initialContext: { namespace_id: "ns_42" },
      extractDocument: (result) => {
        const entry = (result.structuredContent as { entry: Record<string, unknown> }).entry;
        return {
          id: entry.slug,
          title: entry.heading,
          markdown: entry.body_md,
          revision: entry.lock_version,
          updated_at: entry.modified_at
        };
      }
    });

    const loaded = await adapter.load("architecture-notes");
    expect(loaded).toEqual({
      id: "architecture-notes",
      title: "Downstream Entry",
      markdown: "# Downstream Markdown\n",
      revision: 7,
      updated_at: "2026-12-07T18:00:00Z"
    });
    expect(calls[0]).toEqual({
      name: "workspace.fetch_entry",
      arguments: {
        format: "gfm",
        namespace_id: "ns_42",
        entry_slug: "architecture-notes"
      }
    });

    const saved = await adapter.save({
      id: "architecture-notes",
      markdown: "# Updated Downstream\n",
      expected_revision: 7
    });
    expect(saved.revision).toBe(8);
    expect(calls[1]).toEqual({
      name: "workspace.save_entry",
      arguments: {
        format: "gfm",
        namespace_id: "ns_42",
        entry_slug: "architecture-notes",
        body_md: "# Updated Downstream\n",
        lock_version: 7
      }
    });
  });

  it("maps structured conflict error including currentRevision", async () => {
    const client: McpToolCaller = {
      callServerTool: async () => ({
        isError: true,
        content: [{ type: "text", text: "Document changed" }],
        structuredContent: {
          error: {
            code: "conflict",
            message: "Document changed",
            current_revision: 9
          }
        }
      })
    };

    const adapter = new McpDocumentAdapter({ client });
    await expect(
      adapter.save({
        id: SAMPLE_DOC.id,
        markdown: "stale",
        expected_revision: 3
      })
    ).rejects.toMatchObject({
      code: "conflict",
      currentRevision: 9
    });
  });

  it("rejects mismatched document IDs even when custom extractDocument is supplied", async () => {
    const client: McpToolCaller = {
      callServerTool: async () => ({
        content: [{ type: "text", text: "Wrong doc" }],
        structuredContent: {
          custom: { ...SAMPLE_DOC, id: "other-doc-id" }
        }
      })
    };

    const adapter = new McpDocumentAdapter({
      client,
      extractDocument: (res) => (res.structuredContent as { custom: unknown }).custom
    });
    await expect(adapter.load(SAMPLE_DOC.id)).rejects.toThrow(/Mismatched document ID/);
  });

  it("normalizes transport timeouts to unavailable with ambiguousOutcome=true", async () => {
    const client: McpToolCaller = {
      callServerTool: async () => {
        throw new Error("Request timed out");
      }
    };

    const adapter = new McpDocumentAdapter({ client });
    try {
      await adapter.save({
        id: SAMPLE_DOC.id,
        markdown: "draft",
        expected_revision: 3
      });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(DocumentProtocolError);
      expect((err as DocumentProtocolError).code).toBe("unavailable");
      expect((err as DocumentProtocolError).ambiguousOutcome).toBe(true);
    }
  });

  describe("full DocumentAdapter conformance suite over configured downstream MCP tools", () => {
    registerDocumentAdapterConformanceTests(it, {
      createFixture: async (seed) => {
        const store = new Map<string, MarkdownDocument>();
        const initial: MarkdownDocument = {
          id: seed.id ?? "downstream-doc-1",
          title: seed.title,
          markdown: seed.markdown,
          revision: 1,
          updated_at: new Date().toISOString()
        };
        store.set(initial.id, initial);

        const client: McpToolCaller = {
          callServerTool: async ({ name, arguments: args = {} }) => {
            if (name === "custom_read_doc") {
              const doc = store.get(String(args.doc_key ?? ""));
              if (!doc) {
                return {
                  isError: true,
                  content: [{ type: "text", text: "not_found: Not found" }],
                  structuredContent: { failure: { kind: "not_found", detail: "Not found" } }
                };
              }
              return {
                content: [{ type: "text", text: doc.markdown }],
                structuredContent: { record: { ...doc } }
              };
            }

            if (name === "custom_write_doc") {
              const doc = store.get(String(args.doc_key ?? ""));
              if (!doc) {
                return {
                  isError: true,
                  content: [{ type: "text", text: "not_found: Not found" }],
                  structuredContent: { failure: { kind: "not_found", detail: "Not found" } }
                };
              }
              const nextMd = String(args.content_markdown ?? "");
              if (utf8ByteLength(nextMd) > MAX_MARKDOWN_BYTES) {
                return {
                  isError: true,
                  content: [{ type: "text", text: "too_large" }],
                  structuredContent: { failure: { kind: "too_large", detail: "Exceeds 256 KiB" } }
                };
              }
              if (args.base_rev !== doc.revision) {
                return {
                  isError: true,
                  content: [{ type: "text", text: "conflict" }],
                  structuredContent: {
                    failure: {
                      kind: "conflict",
                      detail: "Stale base_rev",
                      latest_rev: doc.revision
                    }
                  }
                };
              }
              if (nextMd === doc.markdown) {
                return {
                  content: [{ type: "text", text: "unchanged" }],
                  structuredContent: { record: { ...doc } }
                };
              }
              const updated: MarkdownDocument = {
                ...doc,
                markdown: nextMd,
                revision: doc.revision + 1,
                updated_at: new Date().toISOString()
              };
              store.set(updated.id, updated);
              return {
                content: [{ type: "text", text: "saved" }],
                structuredContent: { record: { ...updated } }
              };
            }

            throw new Error(`Unknown custom tool: ${name}`);
          }
        };

        const adapter = new McpDocumentAdapter({
          client,
          getToolName: "custom_read_doc",
          updateToolName: "custom_write_doc",
          idArgumentName: "doc_key",
          markdownArgumentName: "content_markdown",
          expectedRevisionArgumentName: "base_rev",
          extractDocument: (res) => (res.structuredContent as { record: unknown }).record,
          extractError: (res) => {
            const failure = (
              res.structuredContent as {
                failure?: { kind?: string; detail?: string; latest_rev?: number };
              } | undefined
            )?.failure;
            if (!failure) return null;
            return new DocumentProtocolError({
              code: (failure.kind as "not_found" | "conflict" | "too_large") ?? "unknown",
              message: failure.detail ?? "Downstream tool failed",
              currentRevision: failure.latest_rev
            });
          }
        });

        return {
          adapter,
          seeded: { ...initial },
          missingId: "unauthorized-or-missing-key",
          advanceExternally: async (id, nextMarkdown) => {
            const existing = store.get(id)!;
            const advanced: MarkdownDocument = {
              ...existing,
              markdown: nextMarkdown,
              revision: existing.revision + 1,
              updated_at: new Date().toISOString()
            };
            store.set(id, advanced);
            return advanced;
          }
        };
      }
    });
  });
});
