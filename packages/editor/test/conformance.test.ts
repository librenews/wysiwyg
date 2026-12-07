import { describe, it } from "vitest";
import { registerDocumentAdapterConformanceTests } from "@wysiwyg-md/document-protocol/conformance";
import { InMemoryDocumentAdapter } from "../src/in-memory-adapter.js";

describe("InMemoryDocumentAdapter conformance with Document Protocol v1", () => {
  registerDocumentAdapterConformanceTests(it, {
    createFixture: async (seed) => {
      const adapter = new InMemoryDocumentAdapter();
      const seeded = adapter.upsertDocument({
        id: seed.id ?? "in-memory-doc-1",
        title: seed.title,
        markdown: seed.markdown,
        revision: 1,
        updated_at: new Date().toISOString()
      });
      return {
        adapter,
        seeded,
        missingId: "missing-in-memory-doc",
        advanceExternally: async (id, nextMarkdown) => adapter.simulateExternalUpdate(id, nextMarkdown)
      };
    }
  });
});
