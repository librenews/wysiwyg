import { describe, expect, it, vi } from "vitest";
import {
  DocumentProtocolError,
  type DocumentAdapter,
  type MarkdownDocument,
  type SaveDocumentInput
} from "@wysiwyg-md/document-protocol";
import { EditorStateMachine, InMemoryDocumentAdapter } from "../src/index.js";

const BASE_DOC: MarkdownDocument = {
  id: "doc-1",
  title: "Architecture Spec",
  markdown: "# Initial\n",
  revision: 1,
  updated_at: "2026-12-07T12:00:00Z"
};

describe("EditorStateMachine concurrency, debounce, conflict, and timeout reconciliation", () => {
  it("stays saved when untouched and reverts to saved if edit returns to committed text", () => {
    vi.useFakeTimers();
    try {
      const saveSpy = vi.fn();
      const adapter: DocumentAdapter = {
        load: async () => BASE_DOC,
        save: saveSpy
      };
      const machine = new EditorStateMachine({
        adapter,
        initialDocument: BASE_DOC,
        autosaveDelayMs: 1000
      });

      expect(machine.getSnapshot().status).toBe("saved");
      expect(machine.getSnapshot().isDirty).toBe(false);

      machine.updateDraft("# Changed\n");
      expect(machine.getSnapshot().status).toBe("unsaved");
      expect(machine.getSnapshot().isDirty).toBe(true);

      // Revert before debounce fires
      machine.updateDraft("# Initial\n");
      expect(machine.getSnapshot().status).toBe("saved");
      expect(machine.getSnapshot().isDirty).toBe(false);

      vi.advanceTimersByTime(2000);
      expect(saveSpy).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("debounces autosave and allows only one in-flight save while queuing rapid edits", async () => {
    let resolveFirstSave!: (doc: MarkdownDocument) => void;
    const calls: SaveDocumentInput[] = [];

    const adapter: DocumentAdapter = {
      load: async () => BASE_DOC,
      save: (input) => {
        calls.push(input);
        if (calls.length === 1) {
          return new Promise<MarkdownDocument>((resolve) => {
            resolveFirstSave = resolve;
          });
        }
        return Promise.resolve({
          ...BASE_DOC,
          markdown: input.markdown,
          revision: input.expected_revision + 1,
          updated_at: "2026-12-07T12:00:02Z"
        });
      }
    };

    const machine = new EditorStateMachine({
      adapter,
      initialDocument: BASE_DOC,
      autosaveDelayMs: 30
    });

    machine.updateDraft("# Step 1\n");
    const firstSavePromise = machine.saveNow();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({ id: "doc-1", markdown: "# Step 1\n", expected_revision: 1 });
    expect(machine.getSnapshot().status).toBe("saving");

    // User continues typing rapidly while first save is in flight
    machine.updateDraft("# Step 1 + Step 2\n");
    machine.updateDraft("# Step 1 + Step 2 + Step 3\n");
    expect(calls).toHaveLength(1); // still only 1 in-flight save!

    // First save resolves at revision 2
    resolveFirstSave({
      ...BASE_DOC,
      markdown: "# Step 1\n",
      revision: 2,
      updated_at: "2026-12-07T12:00:01Z"
    });
    await firstSavePromise;

    // Must NOT overwrite newer draft with older save response, and must NOT falsely claim "saved"!
    expect(machine.getSnapshot().draftMarkdown).toBe("# Step 1 + Step 2 + Step 3\n");
    expect(machine.getSnapshot().committedMarkdown).toBe("# Step 1\n");
    expect(machine.getSnapshot().revision).toBe(2);
    expect(machine.getSnapshot().status).toBe("unsaved");

    // Wait for follow-up scheduled autosave using new revision 2
    await new Promise((r) => setTimeout(r, 60));
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual({
      id: "doc-1",
      markdown: "# Step 1 + Step 2 + Step 3\n",
      expected_revision: 2
    });
    expect(machine.getSnapshot().status).toBe("saved");
    expect(machine.getSnapshot().revision).toBe(3);
  });

  it("pauses autosave on conflict, retains local draft, and reloads only on explicit confirmation", async () => {
    const adapter = new InMemoryDocumentAdapter({ initialDocuments: [BASE_DOC] });
    const machine = new EditorStateMachine({
      adapter,
      initialDocument: BASE_DOC,
      autosaveDelayMs: 50
    });

    // External agent updates server to revision 2
    adapter.simulateExternalUpdate("doc-1", "# Agent Version\n");

    machine.updateDraft("# Human Conflicting Draft\n");
    const ok = await machine.saveNow();
    expect(ok).toBe(false);
    expect(machine.getSnapshot().status).toBe("conflict");
    expect(machine.getSnapshot().conflictRevision).toBe(2);
    expect(machine.getSnapshot().draftMarkdown).toBe("# Human Conflicting Draft\n");

    // Further typing in conflict state retains draft and never blindly retries stale write
    machine.updateDraft("# Human Conflicting Draft Edited\n");
    await new Promise((r) => setTimeout(r, 80));
    expect(machine.getSnapshot().status).toBe("conflict");
    expect(await machine.saveNow()).toBe(false);

    // Unconfirmed refresh refuses to overwrite dirty draft
    const guard = await machine.refresh();
    expect(guard).toEqual({ refreshed: false, requiresConfirmation: true });
    expect(machine.getSnapshot().draftMarkdown).toBe("# Human Conflicting Draft Edited\n");

    // Confirmed refresh reloads server version (rev 2)
    const confirmed = await machine.refresh({ discardLocalChanges: true });
    expect(confirmed).toEqual({ refreshed: true, requiresConfirmation: false });
    expect(machine.getSnapshot().status).toBe("saved");
    expect(machine.getSnapshot().revision).toBe(2);
    expect(machine.getSnapshot().draftMarkdown).toBe("# Agent Version\n");
  });

  it("reconciles ambiguous timeout when save actually committed on server", async () => {
    let committedOnServer: MarkdownDocument = { ...BASE_DOC };
    const adapter: DocumentAdapter = {
      load: async () => ({ ...committedOnServer }),
      save: async (input) => {
        // Server commits the change, then network drops before response arrives!
        committedOnServer = {
          ...committedOnServer,
          markdown: input.markdown,
          revision: input.expected_revision + 1,
          updated_at: "2026-12-07T12:05:00Z"
        };
        throw new Error("Request timed out");
      }
    };

    const machine = new EditorStateMachine({
      adapter,
      initialDocument: BASE_DOC,
      autosaveDelayMs: 0
    });

    machine.updateDraft("# Saved Despite Timeout\n");
    const ok = await machine.saveNow();
    expect(ok).toBe(true);
    expect(machine.getSnapshot().status).toBe("saved");
    expect(machine.getSnapshot().revision).toBe(2);
    expect(machine.getSnapshot().committedMarkdown).toBe("# Saved Despite Timeout\n");
  });

  it("retains unsaved draft with error state when timeout did not commit on server", async () => {
    const adapter: DocumentAdapter = {
      load: async () => ({ ...BASE_DOC }),
      save: async () => {
        throw new DocumentProtocolError({
          code: "unavailable",
          message: "Network disconnected",
          ambiguousOutcome: true
        });
      }
    };

    const machine = new EditorStateMachine({
      adapter,
      initialDocument: BASE_DOC,
      autosaveDelayMs: 0
    });

    machine.updateDraft("# Unsaved Offline Draft\n");
    const ok = await machine.saveNow();
    expect(ok).toBe(false);
    expect(machine.getSnapshot().status).toBe("error");
    expect(machine.getSnapshot().errorCode).toBe("unavailable");
    expect(machine.getSnapshot().draftMarkdown).toBe("# Unsaved Offline Draft\n");
    expect(machine.getSnapshot().revision).toBe(1);
  });
});
