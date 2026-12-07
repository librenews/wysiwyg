import {
  DocumentProtocolError,
  MAX_MARKDOWN_BYTES,
  validateDocumentId,
  validateMarkdownDocument,
  validateSaveDocumentInput,
  type DocumentAdapter,
  type MarkdownDocument,
  type SaveDocumentInput
} from "@wysiwyg-md/document-protocol";

export interface InMemoryAdapterOptions {
  initialDocuments?: MarkdownDocument[];
  latencyMs?: number;
  maxMarkdownBytes?: number;
}

export class InMemoryDocumentAdapter implements DocumentAdapter {
  private readonly docs = new Map<string, MarkdownDocument>();
  private readonly maxMarkdownBytes: number;
  private latencyMs: number;

  constructor(options?: InMemoryAdapterOptions) {
    this.maxMarkdownBytes = options?.maxMarkdownBytes ?? MAX_MARKDOWN_BYTES;
    this.latencyMs = options?.latencyMs ?? 0;
    for (const doc of options?.initialDocuments ?? []) {
      const validated = validateMarkdownDocument(doc, { maxMarkdownBytes: this.maxMarkdownBytes });
      this.docs.set(validated.id, { ...validated });
    }
  }

  setLatencyMs(ms: number): void {
    this.latencyMs = Math.max(0, ms);
  }

  upsertDocument(doc: MarkdownDocument): MarkdownDocument {
    const validated = validateMarkdownDocument(doc, { maxMarkdownBytes: this.maxMarkdownBytes });
    const copy = { ...validated };
    this.docs.set(copy.id, copy);
    return { ...copy };
  }

  /**
   * Helper for standalone demo / tests to simulate an external agent edit that increments revision.
   */
  simulateExternalUpdate(id: string, nextMarkdown: string): MarkdownDocument {
    const existing = this.docs.get(id);
    if (!existing) {
      throw new DocumentProtocolError({ code: "not_found", message: "Document not found" });
    }
    const updated: MarkdownDocument = validateMarkdownDocument(
      {
        ...existing,
        markdown: nextMarkdown,
        revision: existing.markdown === nextMarkdown ? existing.revision : existing.revision + 1,
        updated_at: new Date().toISOString()
      },
      { maxMarkdownBytes: this.maxMarkdownBytes }
    );
    this.docs.set(id, updated);
    return { ...updated };
  }

  async load(id: string): Promise<MarkdownDocument> {
    await this.delay();
    const validId = validateDocumentId(id);
    const existing = this.docs.get(validId);
    if (!existing) {
      throw new DocumentProtocolError({
        code: "not_found",
        message: "Document not found"
      });
    }
    return { ...existing };
  }

  async save(rawInput: SaveDocumentInput): Promise<MarkdownDocument> {
    await this.delay();
    const input = validateSaveDocumentInput(rawInput, { maxMarkdownBytes: this.maxMarkdownBytes });
    const existing = this.docs.get(input.id);
    if (!existing) {
      throw new DocumentProtocolError({
        code: "not_found",
        message: "Document not found"
      });
    }
    if (input.expected_revision !== existing.revision) {
      throw new DocumentProtocolError({
        code: "conflict",
        message: "Document changed since it was loaded",
        currentRevision: existing.revision
      });
    }

    // No-op save at current revision returns unchanged state per §5
    if (input.markdown === existing.markdown) {
      return { ...existing };
    }

    const committed: MarkdownDocument = {
      ...existing,
      markdown: input.markdown,
      revision: existing.revision + 1,
      updated_at: new Date().toISOString()
    };
    this.docs.set(committed.id, committed);
    return { ...committed };
  }

  private async delay(): Promise<void> {
    if (this.latencyMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.latencyMs));
    }
  }
}
