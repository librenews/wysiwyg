import {
  DocumentProtocolError,
  MAX_MARKDOWN_BYTES,
  normalizeUnknownError,
  utf8ByteLength,
  validateMarkdownDocument,
  type DocumentAdapter,
  type DocumentErrorCode,
  type MarkdownDocument
} from "@wysiwyg-md/document-protocol";

export type EditorSaveStatus =
  | "loading"
  | "saved"
  | "unsaved"
  | "saving"
  | "error"
  | "conflict";

export interface EditorMachineSnapshot {
  id: string;
  title: string;
  committedMarkdown: string;
  draftMarkdown: string;
  revision: number;
  updatedAt: string;
  status: EditorSaveStatus;
  isDirty: boolean;
  errorCode: DocumentErrorCode | null;
  errorMessage: string | null;
  conflictRevision: number | null;
}

export interface EditorStateMachineOptions {
  adapter: DocumentAdapter;
  initialDocument?: MarkdownDocument;
  autosaveDelayMs?: number;
  maxMarkdownBytes?: number;
}

type StateListener = (snapshot: EditorMachineSnapshot) => void;

export class EditorStateMachine {
  private readonly adapter: DocumentAdapter;
  private readonly autosaveDelayMs: number;
  private readonly maxMarkdownBytes: number;
  private readonly listeners = new Set<StateListener>();

  private id = "";
  private title = "";
  private committedMarkdown = "";
  private draftMarkdown = "";
  private revision = 1;
  private updatedAt = "";
  private status: EditorSaveStatus = "loading";
  private errorCode: DocumentErrorCode | null = null;
  private errorMessage: string | null = null;
  private conflictRevision: number | null = null;

  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private inFlightPromise: Promise<boolean> | null = null;
  private pendingSaveAfterInFlight = false;
  private destroyed = false;

  constructor(options: EditorStateMachineOptions) {
    this.adapter = options.adapter;
    this.autosaveDelayMs = options.autosaveDelayMs ?? 1000;
    this.maxMarkdownBytes = options.maxMarkdownBytes ?? MAX_MARKDOWN_BYTES;

    if (options.initialDocument) {
      this.applyServerDocument(options.initialDocument);
    }
  }

  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  getSnapshot(): EditorMachineSnapshot {
    return {
      id: this.id,
      title: this.title,
      committedMarkdown: this.committedMarkdown,
      draftMarkdown: this.draftMarkdown,
      revision: this.revision,
      updatedAt: this.updatedAt,
      status: this.status,
      isDirty: this.draftMarkdown !== this.committedMarkdown,
      errorCode: this.errorCode,
      errorMessage: this.errorMessage,
      conflictRevision: this.conflictRevision
    };
  }

  loadInitial(docInput: MarkdownDocument): void {
    const doc = validateMarkdownDocument(docInput, { maxMarkdownBytes: this.maxMarkdownBytes });
    this.clearDebounce();
    this.pendingSaveAfterInFlight = false;
    this.applyServerDocument(doc);
    this.emit();
  }

  async loadById(id: string): Promise<boolean> {
    this.clearDebounce();
    this.status = "loading";
    this.errorCode = null;
    this.errorMessage = null;
    this.emit();

    try {
      const loaded = await this.adapter.load(id);
      const doc = validateMarkdownDocument(loaded, { maxMarkdownBytes: this.maxMarkdownBytes });
      if (doc.id !== id) {
        throw new DocumentProtocolError({
          code: "invalid_input",
          message: `Adapter returned mismatched document ID (expected ${id}, got ${doc.id})`
        });
      }
      this.applyServerDocument(doc);
      this.emit();
      return true;
    } catch (err) {
      const normalized = normalizeUnknownError(err);
      this.status = "error";
      this.errorCode = normalized.code;
      this.errorMessage = normalized.message;
      this.emit();
      return false;
    }
  }

  /**
   * Records a human edit to the draft. Never call this for programmatic editor mounting.
   */
  updateDraft(nextMarkdown: string): void {
    if (this.destroyed) return;
    if (nextMarkdown === this.draftMarkdown) return;

    this.draftMarkdown = nextMarkdown;

    const bytes = utf8ByteLength(nextMarkdown);
    if (bytes > this.maxMarkdownBytes) {
      this.clearDebounce();
      this.status = "error";
      this.errorCode = "too_large";
      this.errorMessage = `Document exceeds maximum size of ${this.maxMarkdownBytes} UTF-8 bytes (${bytes} bytes).`;
      this.emit();
      return;
    }

    // While in conflict state, pause autosave and retain local draft until user resolves explicitly.
    if (this.status === "conflict") {
      this.clearDebounce();
      this.emit();
      return;
    }

    if (this.errorCode === "too_large") {
      this.errorCode = null;
      this.errorMessage = null;
    }

    if (this.inFlightPromise) {
      this.pendingSaveAfterInFlight = this.draftMarkdown !== this.committedMarkdown;
      this.emit();
      return;
    }

    if (this.draftMarkdown === this.committedMarkdown) {
      this.clearDebounce();
      this.status = "saved";
      this.errorCode = null;
      this.errorMessage = null;
      this.emit();
      return;
    }

    this.status = "unsaved";
    this.errorCode = null;
    this.errorMessage = null;
    this.scheduleAutosave();
    this.emit();
  }

  async saveNow(): Promise<boolean> {
    if (this.destroyed || !this.id) return false;
    this.clearDebounce();

    // Never blindly retry a stale write while in conflict
    if (this.status === "conflict") {
      return false;
    }

    const bytes = utf8ByteLength(this.draftMarkdown);
    if (bytes > this.maxMarkdownBytes) {
      this.status = "error";
      this.errorCode = "too_large";
      this.errorMessage = `Document exceeds maximum size of ${this.maxMarkdownBytes} UTF-8 bytes (${bytes} bytes).`;
      this.emit();
      return false;
    }

    if (this.inFlightPromise) {
      this.pendingSaveAfterInFlight = this.draftMarkdown !== this.committedMarkdown;
      const firstResult = await this.inFlightPromise;
      if (this.inFlightPromise) {
        return await this.inFlightPromise;
      }
      return firstResult;
    }

    if (this.draftMarkdown === this.committedMarkdown && this.status === "saved") {
      return true;
    }

    return await this.dispatchSave();
  }

  /**
   * Explicit refresh from server (`get_document`).
   * If dirty and `discardLocalChanges` is not true, refuses to overwrite silently.
   */
  async refresh(options?: {
    discardLocalChanges?: boolean;
  }): Promise<{ refreshed: boolean; requiresConfirmation: boolean }> {
    if (!this.id) {
      return { refreshed: false, requiresConfirmation: false };
    }
    const isDirty = this.draftMarkdown !== this.committedMarkdown;
    if (isDirty && !options?.discardLocalChanges) {
      return { refreshed: false, requiresConfirmation: true };
    }

    this.clearDebounce();
    this.pendingSaveAfterInFlight = false;

    if (this.inFlightPromise) {
      await this.inFlightPromise;
    }

    const prevStatus = this.status;
    this.status = "loading";
    this.emit();

    try {
      const loaded = await this.adapter.load(this.id);
      const doc = validateMarkdownDocument(loaded, { maxMarkdownBytes: this.maxMarkdownBytes });
      if (doc.id !== this.id) {
        throw new DocumentProtocolError({
          code: "invalid_input",
          message: `Refresh returned mismatched document ID (expected ${this.id}, got ${doc.id})`
        });
      }
      this.applyServerDocument(doc);
      this.emit();
      return { refreshed: true, requiresConfirmation: false };
    } catch (err) {
      const normalized = normalizeUnknownError(err);
      this.status = prevStatus === "conflict" ? "conflict" : "error";
      this.errorCode = normalized.code;
      this.errorMessage = normalized.message;
      this.emit();
      return { refreshed: false, requiresConfirmation: false };
    }
  }

  async flushForTeardown(): Promise<void> {
    this.clearDebounce();
    if (this.status === "conflict") return;
    if (this.draftMarkdown !== this.committedMarkdown) {
      await this.saveNow();
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.clearDebounce();
    this.listeners.clear();
  }

  private applyServerDocument(doc: MarkdownDocument): void {
    this.id = doc.id;
    this.title = doc.title;
    this.committedMarkdown = doc.markdown;
    this.draftMarkdown = doc.markdown;
    this.revision = doc.revision;
    this.updatedAt = doc.updated_at;
    this.status = "saved";
    this.errorCode = null;
    this.errorMessage = null;
    this.conflictRevision = null;
  }

  private scheduleAutosave(): void {
    this.clearDebounce();
    if (this.autosaveDelayMs <= 0) return;
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      if (!this.destroyed && this.status !== "conflict" && this.draftMarkdown !== this.committedMarkdown) {
        void this.saveNow();
      }
    }, this.autosaveDelayMs);
  }

  private clearDebounce(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  private dispatchSave(): Promise<boolean> {
    const dispatchedId = this.id;
    const dispatchedMarkdown = this.draftMarkdown;
    const dispatchedRevision = this.revision;

    this.pendingSaveAfterInFlight = false;
    this.status = "saving";
    this.errorCode = null;
    this.errorMessage = null;
    this.emit();

    const run = async (): Promise<boolean> => {
      try {
        const rawSaved = await this.adapter.save({
          id: dispatchedId,
          markdown: dispatchedMarkdown,
          expected_revision: dispatchedRevision
        });
        const saved = validateMarkdownDocument(rawSaved, { maxMarkdownBytes: this.maxMarkdownBytes });
        if (saved.id !== dispatchedId) {
          throw new DocumentProtocolError({
            code: "invalid_input",
            message: `Save returned mismatched document ID (expected ${dispatchedId}, got ${saved.id})`
          });
        }

        this.title = saved.title;
        this.committedMarkdown = saved.markdown;
        this.revision = saved.revision;
        this.updatedAt = saved.updated_at;
        this.conflictRevision = null;

        // Only mark saved if the user did NOT type newer draft content while save was in flight!
        const hasNewerEdits = this.draftMarkdown !== dispatchedMarkdown;
        if (!hasNewerEdits) {
          this.draftMarkdown = saved.markdown;
          this.status = "saved";
          this.errorCode = null;
          this.errorMessage = null;
        } else if (this.draftMarkdown === this.committedMarkdown) {
          this.status = "saved";
          this.errorCode = null;
          this.errorMessage = null;
        } else {
          this.status = "unsaved";
        }
        return true;
      } catch (err) {
        const normalized = normalizeUnknownError(err);

        if (normalized.code === "conflict") {
          this.pendingSaveAfterInFlight = false;
          this.clearDebounce();
          this.status = "conflict";
          this.errorCode = "conflict";
          this.errorMessage = normalized.message;
          this.conflictRevision = normalized.currentRevision ?? null;
          return false;
        }

        if (normalized.ambiguousOutcome) {
          return await this.reconcileAmbiguousSave(
            dispatchedId,
            dispatchedMarkdown,
            dispatchedRevision,
            normalized
          );
        }

        this.pendingSaveAfterInFlight = false;
        this.clearDebounce();
        this.status = "error";
        this.errorCode = normalized.code;
        this.errorMessage = normalized.message;
        return false;
      } finally {
        this.inFlightPromise = null;
        if (
          !this.destroyed &&
          this.status === "unsaved" &&
          (this.pendingSaveAfterInFlight || this.draftMarkdown !== this.committedMarkdown)
        ) {
          this.pendingSaveAfterInFlight = false;
          this.scheduleAutosave();
        }
        this.emit();
      }
    };

    this.inFlightPromise = run();
    return this.inFlightPromise;
  }

  /**
   * Reconciles a network timeout / disconnect where the save outcome was ambiguous.
   * Reloads from server and compares committed state against dispatched snapshot without
   * overwriting any newer keystrokes typed locally.
   */
  private async reconcileAmbiguousSave(
    dispatchedId: string,
    dispatchedMarkdown: string,
    dispatchedRevision: number,
    originalError: DocumentProtocolError
  ): Promise<boolean> {
    try {
      const loadedRaw = await this.adapter.load(dispatchedId);
      const loaded = validateMarkdownDocument(loadedRaw, { maxMarkdownBytes: this.maxMarkdownBytes });
      if (loaded.id !== dispatchedId) {
        throw new DocumentProtocolError({
          code: "invalid_input",
          message: "Reconciliation returned mismatched document ID"
        });
      }

      // Case 1: Server has our exact dispatched text at >= revision -> our save succeeded!
      if (loaded.markdown === dispatchedMarkdown && loaded.revision >= dispatchedRevision) {
        this.title = loaded.title;
        this.committedMarkdown = loaded.markdown;
        this.revision = loaded.revision;
        this.updatedAt = loaded.updated_at;
        this.conflictRevision = null;

        if (this.draftMarkdown === dispatchedMarkdown) {
          this.status = "saved";
          this.errorCode = null;
          this.errorMessage = null;
        } else {
          this.status = "unsaved";
        }
        return true;
      }

      // Case 2: Server is still at the revision we started from -> our save did not commit.
      if (loaded.revision === dispatchedRevision) {
        this.pendingSaveAfterInFlight = false;
        this.clearDebounce();
        this.status = "error";
        this.errorCode = originalError.code;
        this.errorMessage = originalError.message;
        return false;
      }

      // Case 3: Server advanced to a different revision with different content -> conflict!
      this.pendingSaveAfterInFlight = false;
      this.clearDebounce();
      this.status = "conflict";
      this.errorCode = "conflict";
      this.errorMessage = "Document changed on server during disconnected save.";
      this.conflictRevision = loaded.revision;
      return false;
    } catch {
      this.pendingSaveAfterInFlight = false;
      this.clearDebounce();
      this.status = "error";
      this.errorCode = originalError.code;
      this.errorMessage = originalError.message;
      return false;
    }
  }

  private emit(): void {
    if (this.destroyed) return;
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }
}
