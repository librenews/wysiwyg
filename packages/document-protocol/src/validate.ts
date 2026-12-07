import { DocumentProtocolError, isDocumentErrorCode } from "./errors.js";
import {
  MAX_LIST_LIMIT,
  MAX_MARKDOWN_BYTES,
  MAX_TITLE_CHARS,
  type DeleteDocumentToolResult,
  type DocumentSummary,
  type ListDocumentsToolResult,
  type MarkdownDocument,
  type SaveDocumentInput,
  type SingleDocumentToolResult,
  type StructuredToolErrorPayload
} from "./types.js";

const ISO_8601_UTC_REGEX =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

const utf8Encoder = new TextEncoder();

export function utf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).byteLength;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(obj: Record<string, unknown>, allowed: readonly string[]): boolean {
  const keys = Object.keys(obj);
  return keys.every((k) => allowed.includes(k));
}

export function isValidIsoTimestamp(value: unknown): value is string {
  if (typeof value !== "string" || !ISO_8601_UTC_REGEX.test(value)) {
    return false;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed);
}

export function isValidSafeRevision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

export function validateTitle(title: unknown): string {
  if (typeof title !== "string") {
    throw new DocumentProtocolError({
      code: "invalid_input",
      message: "Title must be a string"
    });
  }
  if (title.trim().length === 0) {
    throw new DocumentProtocolError({
      code: "invalid_input",
      message: "Title must not be blank"
    });
  }
  // Measure Unicode code points / UTF-16 length consistently with schema maxLength (code points)
  if ([...title].length > MAX_TITLE_CHARS || title.length > MAX_TITLE_CHARS) {
    throw new DocumentProtocolError({
      code: "invalid_input",
      message: `Title must be at most ${MAX_TITLE_CHARS} characters`
    });
  }
  return title;
}

export function validateMarkdownSize(markdown: unknown, maxBytes = MAX_MARKDOWN_BYTES): string {
  if (typeof markdown !== "string") {
    throw new DocumentProtocolError({
      code: "invalid_input",
      message: "Markdown must be a string"
    });
  }
  const bytes = utf8ByteLength(markdown);
  if (bytes > maxBytes) {
    throw new DocumentProtocolError({
      code: "too_large",
      message: `Markdown size (${bytes} bytes) exceeds maximum of ${maxBytes} UTF-8 bytes`
    });
  }
  return markdown;
}

export function validateDocumentId(id: unknown): string {
  if (typeof id !== "string" || id.length < 1 || id.length > 255) {
    throw new DocumentProtocolError({
      code: "invalid_input",
      message: "Document id must be a non-empty string up to 255 characters"
    });
  }
  return id;
}

export function validateMarkdownDocument(
  value: unknown,
  options?: { maxMarkdownBytes?: number }
): MarkdownDocument {
  if (!isPlainObject(value)) {
    throw new DocumentProtocolError({
      code: "invalid_input",
      message: "Document must be a JSON object"
    });
  }
  const allowed = ["id", "title", "markdown", "revision", "updated_at"] as const;
  if (!hasOnlyKeys(value, allowed)) {
    throw new DocumentProtocolError({
      code: "invalid_input",
      message: "Document contains unexpected properties"
    });
  }

  const id = validateDocumentId(value.id);
  const title = validateTitle(value.title);
  const markdown = validateMarkdownSize(value.markdown, options?.maxMarkdownBytes ?? MAX_MARKDOWN_BYTES);

  if (!isValidSafeRevision(value.revision)) {
    throw new DocumentProtocolError({
      code: "invalid_input",
      message: "Document revision must be a safe integer >= 1"
    });
  }
  if (!isValidIsoTimestamp(value.updated_at)) {
    throw new DocumentProtocolError({
      code: "invalid_input",
      message: "Document updated_at must be a valid ISO 8601 timestamp"
    });
  }

  return {
    id,
    title,
    markdown,
    revision: value.revision,
    updated_at: value.updated_at
  };
}

export function validateDocumentSummary(value: unknown): DocumentSummary {
  if (!isPlainObject(value)) {
    throw new DocumentProtocolError({
      code: "invalid_input",
      message: "Document summary must be a JSON object"
    });
  }
  const allowed = ["id", "title", "revision", "updated_at"] as const;
  if (!hasOnlyKeys(value, allowed)) {
    throw new DocumentProtocolError({
      code: "invalid_input",
      message: "Document summary contains unexpected properties"
    });
  }
  const id = validateDocumentId(value.id);
  const title = validateTitle(value.title);
  if (!isValidSafeRevision(value.revision)) {
    throw new DocumentProtocolError({
      code: "invalid_input",
      message: "Document summary revision must be a safe integer >= 1"
    });
  }
  if (!isValidIsoTimestamp(value.updated_at)) {
    throw new DocumentProtocolError({
      code: "invalid_input",
      message: "Document summary updated_at must be a valid ISO 8601 timestamp"
    });
  }
  return {
    id,
    title,
    revision: value.revision,
    updated_at: value.updated_at
  };
}

export function validateSaveDocumentInput(
  value: unknown,
  options?: { maxMarkdownBytes?: number }
): SaveDocumentInput {
  if (!isPlainObject(value)) {
    throw new DocumentProtocolError({
      code: "invalid_input",
      message: "Save input must be a JSON object"
    });
  }
  if (!hasOnlyKeys(value, ["id", "markdown", "expected_revision"])) {
    throw new DocumentProtocolError({
      code: "invalid_input",
      message: "Save input contains unexpected properties"
    });
  }
  const id = validateDocumentId(value.id);
  const markdown = validateMarkdownSize(value.markdown, options?.maxMarkdownBytes ?? MAX_MARKDOWN_BYTES);
  if (!isValidSafeRevision(value.expected_revision)) {
    throw new DocumentProtocolError({
      code: "invalid_input",
      message: "expected_revision must be a safe integer >= 1"
    });
  }
  return {
    id,
    markdown,
    expected_revision: value.expected_revision
  };
}

export function validateSingleDocumentResult(
  value: unknown,
  expectedId?: string
): SingleDocumentToolResult {
  if (!isPlainObject(value) || !hasOnlyKeys(value, ["document"])) {
    throw new DocumentProtocolError({
      code: "invalid_input",
      message: "Expected structured result { document }"
    });
  }
  const doc = validateMarkdownDocument(value.document);
  if (expectedId !== undefined && doc.id !== expectedId) {
    throw new DocumentProtocolError({
      code: "invalid_input",
      message: `Mismatched document ID in tool result (expected ${expectedId}, got ${doc.id})`
    });
  }
  return { document: doc };
}

export function validateListDocumentsResult(value: unknown): ListDocumentsToolResult {
  if (!isPlainObject(value) || !hasOnlyKeys(value, ["documents", "next_cursor"])) {
    throw new DocumentProtocolError({
      code: "invalid_input",
      message: "Expected structured result { documents, next_cursor }"
    });
  }
  if (!Array.isArray(value.documents) || value.documents.length > MAX_LIST_LIMIT) {
    throw new DocumentProtocolError({
      code: "invalid_input",
      message: "Invalid documents list in structured result"
    });
  }
  if (value.next_cursor !== null && typeof value.next_cursor !== "string") {
    throw new DocumentProtocolError({
      code: "invalid_input",
      message: "next_cursor must be string or null"
    });
  }
  return {
    documents: value.documents.map((item) => validateDocumentSummary(item)),
    next_cursor: value.next_cursor
  };
}

export function validateDeleteDocumentResult(
  value: unknown,
  expectedId?: string
): DeleteDocumentToolResult {
  if (!isPlainObject(value) || !hasOnlyKeys(value, ["id", "deleted"])) {
    throw new DocumentProtocolError({
      code: "invalid_input",
      message: "Expected structured result { id, deleted: true }"
    });
  }
  const id = validateDocumentId(value.id);
  if (value.deleted !== true) {
    throw new DocumentProtocolError({
      code: "invalid_input",
      message: "deleted flag must be true"
    });
  }
  if (expectedId !== undefined && id !== expectedId) {
    throw new DocumentProtocolError({
      code: "invalid_input",
      message: `Mismatched deleted document ID (expected ${expectedId}, got ${id})`
    });
  }
  return { id, deleted: true };
}

export function parseStructuredToolError(value: unknown): DocumentProtocolError | null {
  if (!isPlainObject(value) || !isPlainObject(value.error)) {
    return null;
  }
  const errObj = value.error as StructuredToolErrorPayload["error"];
  const code = isDocumentErrorCode(errObj.code) ? errObj.code : "unknown";
  const message =
    typeof errObj.message === "string" && errObj.message.length > 0
      ? errObj.message
      : `Tool failed with ${code}`;
  const currentRevision = isValidSafeRevision(errObj.current_revision)
    ? errObj.current_revision
    : undefined;
  return new DocumentProtocolError({
    code,
    message,
    currentRevision
  });
}
